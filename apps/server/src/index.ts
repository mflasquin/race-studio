import { join } from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { CORE_VERSION, isFormatId } from '@race-studio/core';
import { detectEncoders, killRunningFfmpeg } from './ffmpeg.ts';
import { listRecent, openProject, saveProject, type OpenProject } from './project-store.ts';
import { ProxyQueue } from './proxies.ts';
import { registerOverlayFonts, renderCheckFrame } from './render.ts';
import { SoundStore } from './sound.ts';

// Petit serveur local : lit les fichiers du projet et lance ffmpeg.
const PORT = Number(process.env.PORT ?? 4300);

const app = Fastify({ logger: { level: 'info' } });
// Sert les copies d'aperçu (gère les requêtes partielles du lecteur vidéo).
await app.register(fastifyStatic, { root: process.cwd(), serve: false });

let current: OpenProject | undefined;
let proxies: ProxyQueue | undefined;
let sound: SoundStore | undefined;

function requireProject(): OpenProject {
  if (!current) throw Object.assign(new Error('Aucun projet ouvert.'), { statusCode: 409 });
  return current;
}

/** Ce que l'interface reçoit pour afficher le projet. */
function projectView(p: OpenProject) {
  const a = p.activity;
  return {
    folder: p.folder,
    project: p.project,
    clips: p.clips,
    warnings: p.warnings,
    audio: p.audio,
    activity: a && {
      sport: a.sport,
      startMs: a.startMs,
      endMs: a.endMs,
      totalDistanceM: a.totalDistanceM,
      pointCount: a.records.length,
    },
  };
}

app.get('/api/health', async () => ({ ok: true, core: CORE_VERSION, encoders: await detectEncoders() }));

app.get('/api/recent', async () => ({ folders: await listRecent() }));

async function open(folder: string): Promise<OpenProject> {
  const opened = await openProject(folder);
  // Même dossier rouvert : on garde la file en cours (sinon deux ffmpeg écriraient la même copie).
  if (!proxies || current?.folder !== opened.folder) {
    proxies?.stop();
    proxies = new ProxyQueue(opened.folder, (msg) => app.log.info(msg));
    sound = new SoundStore(opened.folder);
  }
  current = opened;
  await proxies.ensure(opened.clips);
  return opened;
}

app.post<{ Body: { folder?: string } }>('/api/project/open', async (req) => {
  const folder = req.body?.folder?.trim();
  if (!folder) throw Object.assign(new Error('Indique le dossier de la course.'), { statusCode: 400 });
  return projectView(await open(folder));
});

/** Projet ouvert, ou null : l'interface s'en sert au chargement. */
app.get('/api/project', async () => (current ? projectView(current) : null));

app.put<{ Body: unknown }>('/api/project', async (req) => {
  const p = requireProject();
  return { project: await saveProject(p, req.body) };
});

/** Les points du .fit, pour l'aperçu. */
app.get('/api/activity', async () => {
  const a = requireProject().activity;
  if (!a) throw Object.assign(new Error('Pas de .fit dans ce projet.'), { statusCode: 404 });
  return a;
});

app.get('/api/proxies', async () => {
  requireProject();
  return proxies?.status() ?? { states: {}, thumbs: {} };
});

/** Image de contrôle en pleine qualité : rush original + widgets dessinés par le serveur. */
app.get<{ Querystring: { clip?: string; t?: string; format?: string; size?: string } }>('/api/check-frame.png', async (req, reply) => {
  const p = requireProject();
  const { clip, t, format, size } = req.query;
  if (!clip || !isFormatId(format)) throw Object.assign(new Error('Paramètres manquants.'), { statusCode: 400 });
  const png = await renderCheckFrame(p, clip, Math.max(0, Number(t) || 0), format, Math.min(2160, Math.max(240, Number(size) || 1080)));
  return reply.type('image/png').header('cache-control', 'no-store').send(png);
});

app.get<{ Params: { id: string; n: string } }>('/media/thumb/:id/:n', async (req, reply) => {
  requireProject();
  const { id, n } = req.params;
  const index = Number(n);
  if (!proxies?.hasThumbs(id) || !Number.isInteger(index) || index < 1) return reply.code(404).send({ error: 'Vignette absente.' });
  return reply.header('cache-control', 'max-age=3600').sendFile(`${String(index).padStart(5, '0')}.jpg`, proxies.thumbDir(id));
});

/** Son du montage pour l'aperçu (même recette que l'export), fabriqué à la demande. */
app.post('/api/mix', async () => {
  const p = requireProject();
  if (!proxies || !sound) throw Object.assign(new Error('Aucun projet ouvert.'), { statusCode: 409 });
  return { mix: await sound.mix(p, proxies) };
});

app.get<{ Params: { file: string } }>('/media/mix/:file', async (req, reply) => {
  requireProject();
  const file = req.params.file;
  if (!sound || !/^mix-[0-9a-f]+\.m4a$/.test(file)) return reply.code(404).send({ error: 'Son introuvable.' });
  return reply.header('cache-control', 'max-age=3600').sendFile(file, sound.dir());
});

/** Formes d'onde : son d'un rush (depuis sa copie d'aperçu) ou d'une musique. */
app.get<{ Params: { id: string } }>('/api/peaks/clip/:id', async (req) => {
  requireProject();
  const id = req.params.id;
  if (!proxies?.isReady(id) || !sound) throw Object.assign(new Error("Copie d'aperçu pas encore prête."), { statusCode: 409 });
  return sound.peaks(join(proxies.dir(), proxies.fileName(id)), `clip:${id}`);
});

app.get<{ Querystring: { file?: string } }>('/api/peaks/music', async (req) => {
  const p = requireProject();
  const a = p.audio.find((x) => x.file === req.query.file);
  if (!a || !sound) throw Object.assign(new Error('Musique inconnue.'), { statusCode: 404 });
  return sound.peaks(join(p.folder, a.file), `music:${a.file}`);
});

app.get<{ Params: { id: string } }>('/media/proxy/:id', async (req, reply) => {
  requireProject();
  const id = req.params.id;
  if (!proxies?.isReady(id)) return reply.code(404).send({ error: "Copie d'aperçu pas encore prête." });
  return reply.sendFile(proxies.fileName(id), proxies.dir(), { cacheControl: false });
});

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const code = err.statusCode ?? 500;
  if (code >= 500) app.log.error(err);
  void reply.code(code).send({ error: err.message });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    killRunningFfmpeg();
    process.exit(0);
  });
}

registerOverlayFonts();

await app.listen({ port: PORT, host: '127.0.0.1' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});

// Au démarrage, on rouvre le dernier projet (et on reprend ses copies d'aperçu).
const [last] = await listRecent();
if (last) {
  open(last)
    .then((p) => app.log.info(`Projet rouvert : ${p.folder}`))
    .catch((e: Error) => app.log.warn(`Impossible de rouvrir ${last} : ${e.message}`));
}

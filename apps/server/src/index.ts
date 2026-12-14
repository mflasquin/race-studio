import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { CORE_VERSION } from '@race-studio/core';
import { detectEncoders, killRunningFfmpeg } from './ffmpeg.ts';
import { listRecent, openProject, saveProject, type OpenProject } from './project-store.ts';
import { ProxyQueue } from './proxies.ts';

// Petit serveur local : lit les fichiers du projet et lance ffmpeg.
const PORT = Number(process.env.PORT ?? 4300);

const app = Fastify({ logger: { level: 'info' } });
// Sert les copies d'aperçu (gère les requêtes partielles du lecteur vidéo).
await app.register(fastifyStatic, { root: process.cwd(), serve: false });

let current: OpenProject | undefined;
let proxies: ProxyQueue | undefined;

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
  return { states: proxies?.status() ?? {} };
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

import { join } from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { CORE_VERSION, isFormatId, resolveExportSettings } from '@race-studio/core';
import { detectEncoders, killRunningFfmpeg } from './ffmpeg.ts';
import { listRecent, openProject, saveProject, type OpenProject } from './project-store.ts';
import { ProxyQueue } from './proxies.ts';
import { registerOverlayFonts, renderCheckFrame } from './render.ts';
import { SoundStore } from './sound.ts';
import { ExportQueue, renderCover, renderStravaCard, stravaProject } from './export.ts';
import { execFile } from 'node:child_process';
import { browse } from './browse.ts';
import { Proposer } from './propose.ts';
import { gradeStats } from './grade.ts';
import { autoSync } from './autosync.ts';
import { musicBeats } from './beats.ts';
import { createVersion, deleteVersion, listVersions, renameVersion, restoreVersion } from './versions.ts';
import { rejectReason } from './guard.ts';

// Petit serveur local : lit les fichiers du projet et lance ffmpeg.
const PORT = Number(process.env.PORT ?? 4300);

const app = Fastify({ logger: { level: 'info' } });
// Sert les copies d'aperçu (gère les requêtes partielles du lecteur vidéo).
await app.register(fastifyStatic, { root: process.cwd(), serve: false });

// Seules l'interface et les scripts locaux peuvent appeler le serveur (voir guard.ts).
app.addHook('onRequest', async (req, reply) => {
  const why = rejectReason({ host: req.headers.host, origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'] });
  if (!why) return;
  app.log.warn(`Requête refusée (${why}) : ${req.method} ${req.url}`);
  await reply.code(403).send({ error: "Requête refusée : elle ne vient pas de l'interface de race-studio." });
  return reply;
});

let current: OpenProject | undefined;
let proxies: ProxyQueue | undefined;
let sound: SoundStore | undefined;
const exportsQueue = new ExportQueue(() => current, (msg) => app.log.info(msg));
const proposer = new Proposer(() => current, (msg) => app.log.info(msg));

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
    rev: p.rev,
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
  if (current?.folder !== opened.folder) proposer.reset();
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
  // Un onglet resté ouvert sur une ancienne version ne doit pas écraser le travail fait ailleurs.
  // Vérifié par saveProject à son tour, après les enregistrements déjà en cours.
  const rev = req.headers['x-project-rev'];
  return saveProject(p, req.body, rev === undefined ? undefined : Number(rev));
});

/** Mesures des rushs pour l'étalonnage automatique. */
app.post('/api/grade/analyze', async () => gradeStats(requireProject()));

// --- Calage automatique caméra / montre (orientation enregistrée par la caméra + cadence de la montre) ---
app.post('/api/sync/auto', async () => autoSync(requireProject()));

// --- Rythme des musiques (temps et débuts de mesure, pour caler les coupes) ---
app.get('/api/beats', async () => ({ beats: await musicBeats(requireProject()) }));

// --- Proposition d'extraits par Claude (Claude Code lancé sans fenêtre, avec l'abonnement) ---

app.get('/api/propose', async () => ({ job: proposer.status() }));

app.post<{ Body: { instruction?: string; model?: string } }>('/api/propose', async (req) => {
  requireProject();
  const model = ['opus', 'sonnet', 'haiku'].includes(String(req.body?.model)) ? String(req.body?.model) : 'opus';
  return { job: proposer.start(String(req.body?.instruction ?? '').slice(0, 500), model) };
});

app.post('/api/propose/cancel', async () => {
  proposer.cancel();
  return { ok: true };
});

/** Explorateur de dossiers pour choisir une course. */
app.get<{ Querystring: { path?: string } }>('/api/browse', async (req) => browse(req.query.path));

// --- Versions du montage ---

app.get('/api/versions', async () => ({ versions: await listVersions(requireProject().folder) }));

app.post<{ Body: { name?: string } }>('/api/versions', async (req) => {
  const p = requireProject();
  return { version: await createVersion(p, String(req.body?.name ?? '')) };
});

app.post<{ Params: { id: string } }>('/api/versions/:id/restore', async (req) => {
  const p = requireProject();
  await restoreVersion(p, req.params.id);
  return projectView(p);
});

app.put<{ Params: { id: string }; Body: { name?: string } }>('/api/versions/:id', async (req) => ({
  version: await renameVersion(requireProject().folder, req.params.id, String(req.body?.name ?? '')),
}));

app.delete<{ Params: { id: string } }>('/api/versions/:id', async (req) => {
  await deleteVersion(requireProject().folder, req.params.id);
  return { ok: true };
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

// --- Export ---
app.get('/api/exports', async () => ({ jobs: exportsQueue.list() }));

app.post<{ Body: { jobs?: { label?: string; settings?: unknown }[] } }>('/api/exports', async (req) => {
  const p = requireProject();
  const items = (req.body?.jobs ?? []).map((j) => ({ label: String(j.label ?? 'Export'), settings: resolveExportSettings(j.settings) }));
  if (items.length === 0) throw Object.assign(new Error('Choisis au moins un format.'), { statusCode: 400 });
  if (!(p.project.segments ?? []).length) throw Object.assign(new Error("Le montage est vide : garde d'abord des morceaux."), { statusCode: 400 });
  return { jobs: exportsQueue.add(p, items) };
});

app.post<{ Params: { id: string } }>('/api/exports/:id/cancel', async (req) => {
  exportsQueue.cancel(req.params.id);
  return { ok: true };
});

app.post('/api/exports/clear', async () => {
  exportsQueue.clearFinished();
  return { ok: true };
});

/** Montre le fichier exporté dans le Finder (ou l'Explorateur). */
app.post<{ Body: { file?: string } }>('/api/reveal', async (req) => {
  const p = requireProject();
  const file = req.body?.file;
  if (!file || file.includes('..')) throw Object.assign(new Error('Fichier inconnu.'), { statusCode: 400 });
  const path = join(p.folder, file);
  if (process.platform === 'darwin') execFile('open', ['-R', path]);
  else if (process.platform === 'win32') execFile('explorer', [`/select,${path}`]);
  else execFile('xdg-open', [join(path, '..')]);
  return { ok: true };
});

app.post<{ Body: { t?: number; format?: string } }>('/api/cover', async (req) => {
  const p = requireProject();
  const format = req.body?.format;
  if (!isFormatId(format)) throw Object.assign(new Error('Format inconnu.'), { statusCode: 400 });
  return { file: await renderCover(p, Number(req.body?.t) || 0, format) };
});

// --- Strava : fichiers à joindre soi-même à l'activité (aucune connexion au compte Strava) ---

app.post<{ Body: { t?: number } }>('/api/strava/image', async (req) => {
  const p = requireProject();
  return { file: await renderStravaCard(p, Number(req.body?.t) || 0) };
});

app.post<{ Body: { settings?: unknown } }>('/api/strava/video', async (req) => {
  const p = requireProject();
  const settings = resolveExportSettings(req.body?.settings);
  return { jobs: exportsQueue.add(p, [{ label: `Strava ${settings.format}`, settings, project: stravaProject(p.project) }]) };
});

/** Logo du projet (pour le titre d'ouverture dans l'aperçu). */
app.get('/media/logo', async (_req, reply) => {
  const p = requireProject();
  if (!p.project.logo) return reply.code(404).send({ error: 'Pas de logo.' });
  return reply.sendFile(p.project.logo, p.folder);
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
    proposer.cancel();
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

import { once } from 'node:events';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import {
  buildMixGraph,
  effectiveAdjusts,
  buildVideoGraph,
  drawOverlay,
  drawRecap,
  raceSummary,
  stravaHighlight,
  totalDuration as montageLength,
  drawTitle,
  imageFilters,
  coverWidth,
  rescaleStab,
  stabDetectFilters,
  STAB_DETECT_WIDTH,
  type ClipAdjust,
  segmentSpan,
  locateInMontage,
  metricsAt,
  montageUtc,
  outputFps,
  outputSize,
  OVERLAY_FPS,
  AUDIO_KBPS,
  resolveLayout,
  resolveMix,
  segmentFrame,
  titleAlpha,
  totalDuration,
  type Ctx2D,
  type ExportSettings,
  type FormatId,
  type Project,
} from '@race-studio/core';
import { decodeArgs, runFfmpeg, spawnFfmpeg, videoEncoderArgs, watchProgress } from './ffmpeg.ts';
import { registerOverlayFonts } from './render.ts';
import { workDir, type OpenProject } from './project-store.ts';

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface ExportJob {
  id: string;
  label: string;
  settings: ExportSettings;
  /** Chemin du fichier final, relatif au dossier du projet. */
  file: string;
  status: JobStatus;
  progress: number;
  startedAt?: number;
  finishedAt?: number;
  /** Secondes restantes estimées. */
  etaSec?: number;
  sizeMB?: number;
  error?: string;
  /** Étape en cours, si ce n'est pas l'encodage (ex. analyse pour la stabilisation). */
  phase?: string;
}

/** Dossier des vidéos exportées, dans le dossier de la course (jamais dans la repo). */
export const EXPORT_DIR = 'exports';

function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

async function loadLogo(p: OpenProject): Promise<{ img: Image; width: number; height: number } | undefined> {
  if (!p.project.logo) return undefined;
  try {
    const img = await loadImage(join(p.folder, p.project.logo));
    return { img, width: img.width, height: img.height };
  } catch {
    return undefined;
  }
}

/**
 * Une image d'un rush (PNG), filtres appliqués. Tout à la fin d'un rush, la piste vidéo peut s'arrêter
 * un peu avant le fichier et ffmpeg ne rend alors rien : on recule un peu et on réessaie.
 */
async function grabFrame(path: string, at: number, vf: string): Promise<Buffer> {
  for (const back of [0, 0.25, 1]) {
    const png = await runFfmpeg(
      ['-ss', Math.max(0, at - back).toFixed(3), '-i', path, '-frames:v', '1', '-vf', vf, '-f', 'image2pipe', '-c:v', 'png', '-'],
      { capture: true },
    );
    if (png.length > 0) return png;
  }
  throw new Error("Impossible de lire l'image à cet instant du rush.");
}

/** File des exports : une vidéo à la fois, dans l'ordre demandé. */
export class ExportQueue {
  private jobs: ExportJob[] = [];
  private snapshots = new Map<string, Project>();
  private proc?: ChildProcess;
  private busy = false;
  private counter = 0;

  constructor(
    private open: () => OpenProject | undefined,
    private log: (msg: string) => void,
  ) {}

  list(): ExportJob[] {
    return this.jobs;
  }

  /** `project` : montage à exporter à la place du montage actuel (ex. la version courte pour Strava). */
  add(p: OpenProject, items: { label: string; settings: ExportSettings; project?: Project }[]): ExportJob[] {
    const base = slug(p.project.name) || 'montage';
    const added = items.map((it) => {
      const suffix = [slug(it.label), it.settings.overlay ? '' : 'sans-widgets', it.settings.music ? '' : 'sans-musique'].filter(Boolean).join('_');
      const job: ExportJob = {
        id: `e${Date.now().toString(36)}${(this.counter++).toString(36)}`,
        label: it.label,
        settings: it.settings,
        file: join(EXPORT_DIR, `${base}_${suffix}.mp4`),
        status: 'queued',
        progress: 0,
      };
      // On exporte le montage tel qu'il est au moment du clic.
      this.snapshots.set(job.id, structuredClone(it.project ?? p.project));
      return job;
    });
    this.jobs.push(...added);
    void this.next();
    return added;
  }

  cancel(id: string): void {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) return;
    if (j.status === 'queued') j.status = 'cancelled';
    if (j.status === 'running') {
      j.status = 'cancelled';
      this.proc?.kill('SIGKILL');
    }
  }

  /** Retire de la liste les exports terminés. */
  clearFinished(): void {
    this.jobs = this.jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  }

  private async next(): Promise<void> {
    if (this.busy) return;
    const job = this.jobs.find((j) => j.status === 'queued');
    const p = this.open();
    if (!job || !p) return;
    this.busy = true;
    job.status = 'running';
    job.startedAt = Date.now();
    try {
      await this.run(p, { ...p, project: this.snapshots.get(job.id) ?? p.project }, job);
      if (job.status === 'running') {
        job.status = 'done';
        job.progress = 1;
        job.etaSec = 0;
        job.sizeMB = (await stat(join(p.folder, job.file))).size / 1e6;
        this.log(`Export terminé : ${job.file} en ${Math.round((Date.now() - job.startedAt) / 1000)} s`);
      }
    } catch (e) {
      if (job.status === 'running') {
        job.status = 'error';
        job.error = (e as Error).message;
        this.log(`Export en échec : ${job.error}`);
      }
    } finally {
      job.finishedAt = Date.now();
      this.snapshots.delete(job.id);
      this.proc = undefined;
      this.busy = false;
      void this.next();
    }
  }

  /**
   * Stabilisation : première passe d'analyse (vidstabdetect) sur chaque morceau dont le rush est
   * à stabiliser. Le résultat est gardé dans .race-studio/stab/ et resservira tant que le morceau ne change pas.
   */
  private async stabilize(current: OpenProject, p: OpenProject, job: ExportJob, width: number, height: number): Promise<Record<string, string>> {
    const todo = (p.project.segments ?? []).filter((s) => p.project.clips.find((c) => c.id === s.clip)?.adjust?.stabilize);
    const files: Record<string, string> = {};
    if (todo.length === 0) return files;
    const dir = join(workDir(p.folder), 'stab');
    await mkdir(dir, { recursive: true });
    const total = todo.reduce((a, s) => a + segmentSpan(s), 0);
    let doneSec = 0;
    job.phase = 'Analyse pour la stabilisation';
    for (const s of todo) {
      if (job.status !== 'running') break;
      const clip = current.clips.find((c) => c.id === s.clip);
      if (!clip) continue;
      const span = segmentSpan(s);
      const adjust: ClipAdjust | undefined = p.project.clips.find((c) => c.id === s.clip)?.adjust;
      const orient = `${adjust?.rotate ?? 0}${adjust?.flip ? 'm' : ''}`;
      const file = join(dir, `${s.clip}_${s.start.toFixed(3)}_${span.toFixed(3)}_${orient}.trf`);
      if (!existsSync(file)) {
        const tmp = `${file}.part`;
        try {
          await runFfmpeg(
            [
              '-y',
              ...(await decodeArgs()),
              '-ss', s.start.toFixed(3), '-t', (span + 0.5).toFixed(3), '-i', join(p.folder, clip.file),
              '-vf', [`trim=duration=${span.toFixed(3)}`, 'setpts=PTS-STARTPTS', ...stabDetectFilters(adjust, tmp)].join(','),
              '-f', 'null', '-',
            ],
            {
              onStart: (proc) => (this.proc = proc),
              onProgress: (sec) => (job.progress = Math.min(0.999, (doneSec + sec) / total)),
            },
          );
        } catch (e) {
          await rm(tmp, { force: true });
          if (job.status !== 'running') break; // annulé
          throw new Error(`stabilisation : ${(e as Error).message.replace(/^ffmpeg : /, '')}`);
        }
        if (job.status !== 'running') {
          await rm(tmp, { force: true });
          break;
        }
        await rename(tmp, file);
      }
      doneSec += span;
      // Mouvements agrandis à la taille de l'image de cette sortie.
      const w = coverWidth({ ...clip, adjust }, width, height);
      const scaled = file.replace(/\.trf$/, `_w${w}.trf`);
      if (!existsSync(scaled)) await writeFile(scaled, rescaleStab(await readFile(file, 'utf8'), w / STAB_DETECT_WIDTH));
      files[s.id] = scaled;
    }
    return files;
  }

  /** Fabrique une vidéo : image des rushs originaux + widgets/titre dessinés par le serveur + son. */
  private async run(current: OpenProject, p: OpenProject, job: ExportJob): Promise<void> {
    registerOverlayFonts();
    const s = job.settings;
    const pr = p.project;
    const segments = pr.segments ?? [];
    if (segments.length === 0) throw new Error("Aucun morceau dans le montage.");
    const { width, height } = outputSize(s.format, s.shortSide);
    const fps = outputFps(s.fps, current.clips[0]?.fps ?? '30/1');
    const duration = totalDuration(segments);

    const adjusts = effectiveAdjusts(pr.clips, pr.grade);
    const adjustOf = (id: string) => adjusts[id];
    const stabFiles = await this.stabilize(current, p, job, width, height);
    if (job.status !== 'running') return;
    job.phase = undefined;
    job.progress = 0;

    const video = buildVideoGraph({
      segments,
      clips: Object.fromEntries(current.clips.map((c) => [c.id, { path: join(p.folder, c.file), width: c.width, height: c.height, adjust: adjustOf(c.id) }])),
      stabFiles,
      width,
      height,
      fps,
      decodeArgs: await decodeArgs(),
    });
    if (!video) throw new Error('Aucun morceau lisible (rushs introuvables ?).');

    const withTitle = s.title && !!pr.title?.text.trim();
    const withOverlay = (s.overlay && !!p.track) || withTitle;
    const ovIndex = video.count;
    const audio = buildMixGraph({
      segments,
      clips: Object.fromEntries(current.clips.map((c) => [c.id, { path: join(p.folder, c.file), hasAudio: c.hasAudio }])),
      musics: s.music
        ? (pr.musics ?? []).flatMap((m) => {
            const a = current.audio.find((x) => x.file === m.file);
            return a ? [{ path: join(p.folder, a.file), duration: a.duration, volume: m.volume ?? 1 }] : [];
          })
        : [],
      // Sans musique : le son original seul, à plein volume.
      mix: s.music ? resolveMix(pr.mix) : { ...resolveMix(pr.mix), original: 1 },
      firstInput: video.count + (withOverlay ? 1 : 0),
    });

    const filters = [video.filter];
    let vout = `[${video.out}]`;
    if (withOverlay) {
      filters.push(`${vout}[${ovIndex}:v]overlay=eof_action=pass:format=auto,format=yuv420p[vout]`);
      vout = '[vout]';
    }
    if (audio) filters.push(audio.filter);

    const out = join(p.folder, job.file);
    const tmp = `${out}.part.mp4`;
    await mkdir(join(p.folder, EXPORT_DIR), { recursive: true });
    const args = [
      '-y', '-nostats', '-progress', 'pipe:1',
      ...video.inputs,
      ...(withOverlay ? ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', String(OVERLAY_FPS), '-i', 'pipe:0'] : []),
      ...(audio?.inputs ?? []),
      '-filter_complex', filters.join(';'),
      '-map', vout,
      ...(audio ? ['-map', `[${audio.out}]`] : []),
      ...(await videoEncoderArgs(s.codec, s.bitrateMbps)),
      '-r', fps,
      ...(audio ? ['-c:a', 'aac', '-b:a', `${AUDIO_KBPS}k`, '-ar', '48000'] : []),
      '-t', duration.toFixed(3),
      '-movflags', '+faststart',
      tmp,
    ];

    const proc = spawnFfmpeg(args);
    this.proc = proc;
    let stderr = '';
    proc.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-3000)));
    watchProgress(proc.stdout!, (sec) => {
      if (!job.startedAt) return;
      job.progress = Math.min(0.999, sec / duration);
      const elapsed = (Date.now() - job.startedAt) / 1000;
      if (job.progress > 0.02) job.etaSec = Math.round((elapsed / job.progress) * (1 - job.progress));
    });
    const done = new Promise<void>((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(job.status === 'cancelled' ? 'annulé' : `ffmpeg : ${stderr.trim().split('\n').slice(-3).join(' ') || code}`))));
    });
    // L'échec est lu plus bas (await done) ; sans ceci, une erreur pendant l'envoi des widgets ferait tomber le serveur.
    done.catch(() => undefined);

    if (withOverlay) {
      // Widgets et titre, image par image, envoyés à ffmpeg (RGBA brut).
      proc.stdin!.on('error', () => undefined);
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      const boxes = resolveLayout(pr.layouts, s.format);
      const logo = withTitle ? await loadLogo(p) : undefined;
      const frames = Math.ceil(duration * OVERLAY_FPS);
      let empty: Buffer | undefined;
      for (let k = 0; k < frames; k++) {
        if (proc.exitCode !== null || job.status !== 'running') break;
        const t = k / OVERLAY_FPS;
        const utc = s.overlay && p.track ? montageUtc(segments, current.clips, pr.sync.offsetSec, t) : undefined;
        const m = utc !== undefined && p.track ? metricsAt(p.track, utc) : undefined;
        const titled = withTitle && titleAlpha(pr.title, t) > 0;
        let buf: Buffer;
        if (!m && !titled) {
          empty ??= Buffer.alloc(width * height * 4);
          buf = empty;
        } else {
          ctx.clearRect(0, 0, width, height);
          if (m && p.track) drawOverlay(ctx as unknown as Ctx2D, width, height, boxes, p.track, m);
          if (titled) drawTitle(ctx as unknown as Ctx2D, width, height, t, pr.title, logo);
          const data = ctx.getImageData(0, 0, width, height).data;
          buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        }
        if (proc.stdin!.destroyed || proc.stdin!.writableEnded) break;
        if (!proc.stdin!.write(buf)) await Promise.race([once(proc.stdin!, 'drain'), once(proc, 'close')]);
      }
      proc.stdin!.end();
    }

    try {
      await done;
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    await rename(tmp, out);
  }
}

/**
 * Image de couverture : l'image du montage à l'instant t, en pleine qualité, avec widgets
 * (et titre s'il est affiché à cet instant). Enregistrée dans exports/.
 */
export async function renderCover(p: OpenProject, t: number, format: FormatId, shortSide = 1080): Promise<string> {
  registerOverlayFonts();
  const segs = p.project.segments ?? [];
  const loc = locateInMontage(segs, Math.max(0, t));
  const seg = loc && segs[loc.index];
  const clip = seg && p.clips.find((c) => c.id === seg.clip);
  if (!loc || !seg || !clip) throw Object.assign(new Error('Place la tête de lecture dans le montage.'), { statusCode: 400 });
  const { width, height } = outputSize(format, shortSide);
  const f = segmentFrame(seg);
  const adjust = effectiveAdjusts(p.project.clips, p.project.grade)[clip.id];
  const vf = imageFilters({ ...clip, adjust }, width, height, f.x, f.y).join(',');
  const png = await grabFrame(join(p.folder, clip.file), loc.clipTime, vf);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(await loadImage(png), 0, 0, width, height);
  const utc = montageUtc(segs, p.clips, p.project.sync.offsetSec, t);
  const m = utc !== undefined && p.track ? metricsAt(p.track, utc) : undefined;
  if (m && p.track) drawOverlay(ctx as unknown as Ctx2D, width, height, resolveLayout(p.project.layouts, format), p.track, m);
  if (titleAlpha(p.project.title, t) > 0) drawTitle(ctx as unknown as Ctx2D, width, height, t, p.project.title, await loadLogo(p));
  await mkdir(join(p.folder, EXPORT_DIR), { recursive: true });
  const name = `${slug(p.project.name) || 'montage'}_couverture_${format}.png`;
  await writeFile(join(p.folder, EXPORT_DIR, name), await canvas.encode('png'));
  return join(EXPORT_DIR, name);
}

/** Date de la course en clair (« samedi 13 décembre 2026 »), d'après la montre. */
function raceDate(p: OpenProject): string | undefined {
  if (!p.activity) return undefined;
  return new Date(p.activity.startMs).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Image récapitulative pour Strava (4:5, 1080 × 1350) : l'image du montage à l'instant t, sans widgets,
 * avec le titre, le parcours et les chiffres de la course (core/draw.ts, drawRecap).
 */
export async function renderStravaCard(p: OpenProject, t: number): Promise<string> {
  if (!p.track) throw Object.assign(new Error('Pas de fichier .fit de la montre : pas de chiffres à afficher.'), { statusCode: 400 });
  registerOverlayFonts();
  const segs = p.project.segments ?? [];
  const loc = locateInMontage(segs, Math.max(0, t));
  const seg = loc && segs[loc.index];
  const clip = seg && p.clips.find((c) => c.id === seg.clip);
  if (!loc || !seg || !clip) throw Object.assign(new Error("Place la tête de lecture du montage sur l'image à mettre en fond."), { statusCode: 400 });
  const { width, height } = outputSize('portrait45', 1080);
  const f = segmentFrame(seg);
  const adjust = effectiveAdjusts(p.project.clips, p.project.grade)[clip.id];
  const vf = imageFilters({ ...clip, adjust }, width, height, f.x, f.y).join(',');
  const png = await grabFrame(join(p.folder, clip.file), loc.clipTime, vf);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(await loadImage(png), 0, 0, width, height);
  const text = p.project.title?.text.trim() || p.project.name;
  const sub = p.project.title?.sub?.trim() || raceDate(p);
  drawRecap(ctx as unknown as Ctx2D, width, height, p.track, raceSummary(p.track), { text, sub });
  await mkdir(join(p.folder, EXPORT_DIR), { recursive: true });
  const name = `${slug(p.project.name) || 'montage'}_strava.jpg`;
  await writeFile(join(p.folder, EXPORT_DIR, name), await canvas.encode('jpeg', 92));
  return join(EXPORT_DIR, name);
}

/** Montage court (30 s au plus) pour Strava : mêmes réglages, sans titre d'ouverture. */
export function stravaProject(project: Project): Project {
  const segments = stravaHighlight(project.segments ?? []);
  if (montageLength(segments) <= 0) throw Object.assign(new Error("Le montage est vide : garde d'abord des morceaux."), { statusCode: 400 });
  return { ...project, segments, title: undefined };
}

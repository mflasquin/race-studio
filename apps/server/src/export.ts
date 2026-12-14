import { once } from 'node:events';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import {
  buildMixGraph,
  buildVideoGraph,
  coverCrop,
  drawOverlay,
  drawTitle,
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
import { decodeArgs, runFfmpeg, spawnFfmpeg, videoEncoderArgs } from './ffmpeg.ts';
import { registerOverlayFonts } from './render.ts';
import type { OpenProject } from './project-store.ts';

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

  add(p: OpenProject, items: { label: string; settings: ExportSettings }[]): ExportJob[] {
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
      this.snapshots.set(job.id, structuredClone(p.project));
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

    const video = buildVideoGraph({
      segments,
      clips: Object.fromEntries(current.clips.map((c) => [c.id, { path: join(p.folder, c.file), width: c.width, height: c.height }])),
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
    proc.stdout!.on('data', (d: Buffer) => {
      const m = /out_time_us=(\d+)/.exec(d.toString());
      if (!m || !job.startedAt) return;
      job.progress = Math.min(0.999, Number(m[1]) / 1e6 / duration);
      const elapsed = (Date.now() - job.startedAt) / 1000;
      if (job.progress > 0.02) job.etaSec = Math.round((elapsed / job.progress) * (1 - job.progress));
    });
    const done = new Promise<void>((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(job.status === 'cancelled' ? 'annulé' : `ffmpeg : ${stderr.trim().split('\n').slice(-3).join(' ') || code}`))));
    });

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
  const cc = coverCrop(clip.width, clip.height, width, height, f.x, f.y);
  const png = await runFfmpeg(
    ['-ss', loc.clipTime.toFixed(3), '-i', join(p.folder, clip.file), '-frames:v', '1', '-vf', `scale=${cc.sw}:${cc.sh}:flags=lanczos,crop=${width}:${height}:${cc.x}:${cc.y}`, '-f', 'image2pipe', '-c:v', 'png', '-'],
    { capture: true },
  );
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

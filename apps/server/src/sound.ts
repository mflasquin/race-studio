import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { buildMixGraph, resolveMix } from '@race-studio/core';
import { runFfmpeg } from './ffmpeg.ts';
import { workDir, type OpenProject } from './project-store.ts';
import type { ProxyQueue } from './proxies.ts';

/** Formes d'onde : 20 valeurs par seconde, de 0 à 255 (crête du son sur 50 ms). */
export const PEAKS_PER_SEC = 20;
const PEAK_RATE = 2000;

export interface Peaks {
  rate: number;
  peaks: number[];
}

/**
 * Son du montage pour l'aperçu : fabriqué par ffmpeg avec la même recette que l'export
 * (core/audio.ts), mais à partir des copies d'aperçu (rapide). Fichier .race-studio/audio/mix-<empreinte>.m4a.
 */
export class SoundStore {
  private current?: { key: string; job: Promise<{ file: string; duration: number }>; proc?: ChildProcess };
  private peaksJobs = new Map<string, Promise<Peaks>>();

  constructor(private folder: string) {}

  dir(): string {
    return join(workDir(this.folder), 'audio');
  }

  async mix(p: OpenProject, proxies: ProxyQueue): Promise<{ file: string; duration: number } | null> {
    const segs = p.project.segments ?? [];
    const missing = [...new Set(segs.map((s) => s.clip))].filter((id) => !proxies.isReady(id));
    if (missing.length > 0) throw Object.assign(new Error("Les copies d'aperçu ne sont pas toutes prêtes."), { statusCode: 409 });
    const graph = buildMixGraph({
      segments: segs,
      clips: Object.fromEntries(p.clips.map((c) => [c.id, { path: join(proxies.dir(), proxies.fileName(c.id)), hasAudio: c.hasAudio }])),
      musics: (p.project.musics ?? []).flatMap((m) => {
        const a = p.audio.find((x) => x.file === m.file);
        return a ? [{ path: join(p.folder, a.file), duration: a.duration, volume: m.volume ?? 1 }] : [];
      }),
      mix: resolveMix(p.project.mix),
    });
    if (!graph) return null;

    const key = createHash('sha1').update(JSON.stringify([graph.inputs, graph.filter])).digest('hex').slice(0, 16);
    const file = `mix-${key}.m4a`;
    const out = join(this.dir(), file);
    if (existsSync(out)) return { file, duration: graph.duration };
    if (this.current?.key === key) return this.current.job;

    // Un réglage a changé pendant la fabrication : on arrête l'ancienne.
    this.current?.proc?.kill('SIGKILL');
    const entry: NonNullable<SoundStore['current']> = { key, job: Promise.resolve({ file, duration: 0 }) };
    entry.job = (async () => {
      await mkdir(this.dir(), { recursive: true });
      const tmp = join(this.dir(), `${file}.tmp.m4a`);
      await runFfmpeg(
        ['-y', ...graph.inputs, '-filter_complex', graph.filter, '-map', `[${graph.out}]`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', tmp],
        { onStart: (proc) => (entry.proc = proc) },
      );
      await rename(tmp, out);
      await this.cleanup(file);
      return { file, duration: graph.duration };
    })().finally(() => {
      if (this.current === entry) this.current = undefined;
    });
    this.current = entry;
    return entry.job;
  }

  /** Garde les derniers sons fabriqués (pour revenir en arrière sans attendre), efface les plus vieux. */
  private async cleanup(keep: string): Promise<void> {
    const files = (await readdir(this.dir())).filter((f) => f.startsWith('mix-') && f !== keep);
    const dated = await Promise.all(files.map(async (f) => ({ f, t: (await stat(join(this.dir(), f))).mtimeMs })));
    dated.sort((a, b) => b.t - a.t);
    for (const { f } of dated.slice(5)) await rm(join(this.dir(), f), { force: true });
  }

  /** Forme d'onde d'un fichier (copie d'aperçu ou musique), gardée en cache tant que le fichier ne change pas. */
  peaks(path: string, name: string): Promise<Peaks> {
    let job = this.peaksJobs.get(path);
    if (!job) {
      job = this.computePeaks(path, name);
      this.peaksJobs.set(path, job);
      job.catch(() => this.peaksJobs.delete(path));
    }
    return job;
  }

  private async computePeaks(path: string, name: string): Promise<Peaks> {
    const s = await stat(path);
    const stamp = `${s.size}-${Math.round(s.mtimeMs)}`;
    const cacheDir = join(workDir(this.folder), 'peaks');
    const cache = join(cacheDir, `${createHash('sha1').update(name).digest('hex').slice(0, 16)}.json`);
    try {
      const c = JSON.parse(await readFile(cache, 'utf8')) as Peaks & { stamp: string };
      if (c.stamp === stamp) return { rate: c.rate, peaks: c.peaks };
    } catch {
      // pas encore calculée
    }
    const raw = await runFfmpeg(['-i', path, '-vn', '-ac', '1', '-ar', String(PEAK_RATE), '-f', 's16le', '-'], { capture: true });
    const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
    const bin = PEAK_RATE / PEAKS_PER_SEC;
    const peaks: number[] = [];
    for (let i = 0; i < samples.length; i += bin) {
      let max = 0;
      for (let j = i; j < Math.min(samples.length, i + bin); j++) max = Math.max(max, Math.abs(samples[j]!));
      peaks.push(Math.round(Math.sqrt(max / 32768) * 255)); // racine : les passages calmes restent visibles
    }
    await mkdir(cacheDir, { recursive: true });
    await writeFile(cache, JSON.stringify({ stamp, rate: PEAKS_PER_SEC, peaks }));
    return { rate: PEAKS_PER_SEC, peaks };
  }
}

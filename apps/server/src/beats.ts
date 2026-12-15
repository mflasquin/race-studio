import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BEATS_SAMPLE_RATE, detectBeats, type MusicBeats } from '@race-studio/core';
import { runFfmpeg } from './ffmpeg.ts';
import { workDir, type OpenProject } from './project-store.ts';

// Rythme des musiques du projet (core/beats.ts) : la musique est décodée en mono à 11 025 Hz,
// analysée en moins d'une seconde, et le résultat gardé dans .race-studio/beats/ tant que le fichier
// ne change pas.

const jobs = new Map<string, Promise<MusicBeats>>();

async function compute(folder: string, file: string): Promise<MusicBeats> {
  const path = join(folder, file);
  const st = await stat(path);
  const stamp = `${st.size}-${Math.round(st.mtimeMs)}`;
  const dir = join(workDir(folder), 'beats');
  const cache = join(dir, `${createHash('sha1').update(file).digest('hex').slice(0, 16)}.json`);
  try {
    const c = JSON.parse(await readFile(cache, 'utf8')) as { stamp: string; beats: MusicBeats };
    if (c.stamp === stamp) return c.beats;
  } catch {
    // Pas encore analysée.
  }
  const raw = await runFfmpeg(['-i', path, '-vn', '-ac', '1', '-ar', String(BEATS_SAMPLE_RATE), '-f', 'f32le', '-'], { capture: true });
  // Copie : les octets reçus ne sont pas forcément alignés sur 4.
  const samples = new Float32Array(new Uint8Array(raw).buffer, 0, Math.floor(raw.length / 4));
  const beats = detectBeats(samples);
  await mkdir(dir, { recursive: true });
  await writeFile(cache, JSON.stringify({ stamp, beats }));
  return beats;
}

/** Rythme de chaque musique du montage (clé : nom du fichier). */
export async function musicBeats(p: OpenProject): Promise<Record<string, MusicBeats>> {
  const out: Record<string, MusicBeats> = {};
  for (const m of p.project.musics ?? []) {
    if (out[m.file] || !p.audio.some((a) => a.file === m.file)) continue;
    const key = join(p.folder, m.file);
    let job = jobs.get(key);
    if (!job) {
      job = compute(p.folder, m.file);
      jobs.set(key, job);
      job.catch(() => jobs.delete(key)).finally(() => setTimeout(() => jobs.delete(key), 60_000));
    }
    out[m.file] = await job;
  }
  return out;
}

import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analyzePixels, type GradeStats } from '@race-studio/core';
import { runFfmpeg } from './ffmpeg.ts';
import { workDir, type OpenProject } from './project-store.ts';

// Mesures des rushs pour l'étalonnage automatique : une image toutes les 2 s de la copie d'aperçu,
// réduite à 160 px. Gardées dans .race-studio/grade/ tant que la copie d'aperçu ne change pas.

const SAMPLE_S = 2;

async function measure(proxy: string): Promise<GradeStats | undefined> {
  const raw = await runFfmpeg(
    ['-skip_frame', 'nokey', '-i', proxy, '-vf', `fps=1/${SAMPLE_S},scale=160:-2,scale=in_color_matrix=bt709:out_color_matrix=bt709,format=rgb24`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { capture: true },
  );
  return analyzePixels(new Uint8Array(raw.buffer, raw.byteOffset, raw.length));
}

/** Mesures de tous les rushs (calculées si besoin). */
export async function gradeStats(p: OpenProject): Promise<{ stats: Record<string, GradeStats>; missing: string[] }> {
  const dir = join(workDir(p.folder), 'grade');
  await mkdir(dir, { recursive: true });
  const stats: Record<string, GradeStats> = {};
  const missing: string[] = [];
  for (const clip of p.clips) {
    const proxy = join(workDir(p.folder), 'proxies', `${clip.id}.mp4`);
    if (!existsSync(proxy)) {
      missing.push(clip.id);
      continue;
    }
    const stamp = `${(await stat(proxy)).mtimeMs}`;
    const cache = join(dir, `${clip.id}.json`);
    try {
      const c = JSON.parse(await readFile(cache, 'utf8')) as { stamp: string; stats: GradeStats };
      if (c.stamp === stamp) {
        stats[clip.id] = c.stats;
        continue;
      }
    } catch {
      // Pas encore mesuré.
    }
    const s = await measure(proxy);
    if (!s) continue;
    stats[clip.id] = s;
    await writeFile(cache, JSON.stringify({ stamp, stats: s }));
  }
  return { stats, missing };
}

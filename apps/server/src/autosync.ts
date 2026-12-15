import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clipMotion, estimateOffset, parseDjiAttitude, type AutoSyncClip, type AutoSyncResult, type ClipMotion } from '@race-studio/core';
import { findDjiMetaStream, runFfmpeg } from './ffmpeg.ts';
import { workDir, type OpenProject } from './project-store.ts';

// Calage automatique : lit l'orientation enregistrée par la caméra dans chaque rush original
// (piste « djmd » des DJI, copiée sans réencodage : quelques secondes par rush), en tire
// l'agitation et la cadence (core/autosync.ts), puis cherche le décalage.
// Les mesures sont gardées dans .race-studio/autosync/ tant que le rush ne change pas.

export type ClipSyncStatus = 'ok' | 'no-attitude' | 'no-date';

export interface AutoSyncAnswer {
  result?: AutoSyncResult;
  clips: { id: string; status: ClipSyncStatus }[];
  /** Pourquoi rien n'est proposé, en clair. */
  reason?: string;
}

async function measureClip(p: OpenProject, clipId: string, file: string, duration: number): Promise<ClipMotion | undefined> {
  const path = join(p.folder, file);
  const st = await stat(path);
  const stamp = `${st.size}-${st.mtimeMs}`;
  const dir = join(workDir(p.folder), 'autosync');
  const cache = join(dir, `${clipId}.json`);
  try {
    const c = JSON.parse(await readFile(cache, 'utf8')) as { stamp: string; motion: (Omit<ClipMotion, 'cadence'> & { cadence: (number | null)[] }) | null };
    // JSON n'a pas de NaN : les secondes sans cadence nette sont enregistrées en null.
    if (c.stamp === stamp) return c.motion ? { ...c.motion, cadence: c.motion.cadence.map((v) => v ?? Number.NaN) } : undefined;
  } catch {
    // Pas encore mesuré.
  }
  const stream = await findDjiMetaStream(path);
  let motion: ClipMotion | undefined;
  if (stream !== undefined) {
    const raw = await runFfmpeg(['-i', path, '-map', `0:${stream}`, '-c', 'copy', '-f', 'data', '-'], { capture: true });
    const q = parseDjiAttitude(new Uint8Array(raw.buffer, raw.byteOffset, raw.length));
    if (q.length >= 8 && duration > 0) {
      const m = clipMotion(q, q.length / 4 / duration);
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      motion = { energy: m.energy.map(r3), cadence: m.cadence, fine: m.fine.map(r3), fineHz: m.fineHz };
    }
  }
  await mkdir(dir, { recursive: true });
  await writeFile(cache, JSON.stringify({ stamp, motion: motion ?? null }));
  return motion;
}

export async function autoSync(p: OpenProject): Promise<AutoSyncAnswer> {
  const clips: AutoSyncAnswer['clips'] = [];
  const usable: AutoSyncClip[] = [];
  for (const c of p.clips) {
    if (c.creationMs === undefined) {
      clips.push({ id: c.id, status: 'no-date' });
      continue;
    }
    const motion = await measureClip(p, c.id, c.file, c.duration);
    clips.push({ id: c.id, status: motion ? 'ok' : 'no-attitude' });
    if (motion) usable.push({ id: c.id, creationMs: c.creationMs, motion });
  }
  if (!p.track) return { clips, reason: "Pas de fichier .fit de la montre dans le dossier." };
  if (usable.length === 0) {
    return { clips, reason: "Ces rushs n'enregistrent pas l'orientation de la caméra (seules les caméras DJI le font pour l'instant) : garde le calage à la main." };
  }
  const result = estimateOffset(usable, p.track);
  if (!result) return { clips, reason: "Pas assez de course nette dans les rushs pour comparer avec la montre : garde le calage à la main." };
  return { clips, result };
}

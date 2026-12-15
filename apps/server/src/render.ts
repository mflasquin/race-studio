import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import {
  clipTimeToUtc,
  drawOverlay,
  FORMATS,
  metricsAt,
  OVERLAY_FONT_FAMILY,
  OVERLAY_FONT_WEIGHTS,
  resolveLayout,
  type Ctx2D,
  type FormatId,
  imageFilters,
  effectiveAdjusts,
} from '@race-studio/core';
import type { OpenProject } from './project-store.ts';

let fontsReady = false;

/** Enregistre la police des widgets (la même que dans le navigateur). */
export function registerOverlayFonts(): void {
  if (fontsReady) return;
  const require = createRequire(import.meta.url);
  for (const w of OVERLAY_FONT_WEIGHTS) {
    const file = require.resolve(`@fontsource/barlow-condensed/files/barlow-condensed-latin-${w}-normal.woff2`);
    GlobalFonts.registerFromPath(file, OVERLAY_FONT_FAMILY);
  }
  fontsReady = true;
}

/** Taille de sortie pour un format, à partir de la hauteur du côté court (ex. 1080). */
export function outputSize(format: FormatId, shortSide: number): { width: number; height: number } {
  const f = FORMATS[format];
  const even = (v: number) => Math.round(v / 2) * 2;
  return f.width >= f.height
    ? { width: even((shortSide * f.width) / f.height), height: shortSide }
    : { width: shortSide, height: even((shortSide * f.height) / f.width) };
}

/** Extrait une image du rush ORIGINAL, recadrée au centre au format voulu. */
function grabFrame(path: string, atSec: number, vf: string): Promise<Buffer> {
  const args = ['-hide_banner', '-v', 'error', '-ss', String(atSec), '-i', path, '-frames:v', '1', '-vf', vf, '-f', 'image2pipe', '-c:v', 'png', '-'];
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 && chunks.length ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg : ${err.trim() || code}`))));
  });
}

/**
 * Image de contrôle : une image du rush original avec les widgets dessinés par le serveur,
 * exactement comme le fera l'export.
 */
export async function renderCheckFrame(p: OpenProject, clipId: string, atSec: number, format: FormatId, shortSide = 1080): Promise<Buffer> {
  registerOverlayFonts();
  const clip = p.clips.find((c) => c.id === clipId);
  if (!clip) throw Object.assign(new Error('Rush inconnu.'), { statusCode: 404 });
  const { width, height } = outputSize(format, shortSide);

  const adjust = effectiveAdjusts(p.project.clips, p.project.grade)[clipId];
  const frame = await loadImage(await grabFrame(join(p.folder, clip.file), atSec, imageFilters({ ...clip, adjust }, width, height).join(',')));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(frame, 0, 0, width, height);

  if (p.track && clip.creationMs !== undefined) {
    const m = metricsAt(p.track, clipTimeToUtc(clip.creationMs, atSec, p.project.sync.offsetSec));
    if (m) drawOverlay(ctx as unknown as Ctx2D, width, height, resolveLayout(p.project.layouts, format), p.track, m);
  }
  return canvas.encode('png');
}

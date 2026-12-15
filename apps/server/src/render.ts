import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import {
  clipTimeToUtc,
  drawOverlay,
  metricsAt,
  OVERLAY_FONT_FAMILY,
  OVERLAY_FONT_WEIGHTS,
  outputSize,
  resolveLayout,
  type Ctx2D,
  type FormatId,
  imageFilters,
  effectiveAdjusts,
} from '@race-studio/core';
import { runFfmpeg } from './ffmpeg.ts';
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

/** Extrait une image du rush ORIGINAL, recadrée au centre au format voulu. */
async function grabFrame(path: string, atSec: number, vf: string): Promise<Buffer> {
  const png = await runFfmpeg(['-ss', String(atSec), '-i', path, '-frames:v', '1', '-vf', vf, '-f', 'image2pipe', '-c:v', 'png', '-'], {
    capture: true,
  });
  if (png.length === 0) throw new Error('ffmpeg : aucune image à cet instant du rush.');
  return png;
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

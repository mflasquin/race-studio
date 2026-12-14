// Export : préréglages, taille de sortie, recadrage de chaque morceau et recette ffmpeg de l'image.
// Le son vient de audio.ts (même recette que l'aperçu) ; les widgets et le titre de draw.ts.

import { FORMATS, type FormatId } from './layout.ts';
import { locateInMontage, segmentDuration, segmentSpan, type Segment } from './segments.ts';
import { displaySize, finishFilters, orientFilters, type ClipAdjust } from './adjust.ts';

/** Largeur de l'image d'un rush mise à l'échelle pour une sortie (avant découpe) : la stabilisation s'y applique. */
export function coverWidth(clip: { width: number; height: number; adjust?: ClipAdjust }, width: number, height: number): number {
  const size = displaySize(clip.width, clip.height, clip.adjust);
  return coverCrop(size.width, size.height, width, height, 0.5, 0.5).sw;
}
import { clipTimeToUtc } from './sync.ts';
import type { ClipInfo } from './project.ts';

export type Codec = 'h264' | 'hevc';

export interface ExportSettings {
  format: FormatId;
  /** Hauteur du côté court, en pixels (1080 = « 1080p »). */
  shortSide: number;
  /** Images par seconde visées (59,94 si les rushs sont en 59,94). */
  fps: 30 | 60;
  codec: Codec;
  /** Débit vidéo, en mégabits par seconde. */
  bitrateMbps: number;
  /** Widgets de la montre. */
  overlay: boolean;
  /** Musique (sinon : son original seul, à plein volume). */
  music: boolean;
  /** Titre d'ouverture (si le projet en a un). */
  title: boolean;
}

/** Vérifie des réglages lus sur disque (ou écrits à la main), en complétant par ceux du partage. */
export function resolveExportSettings(raw: unknown): ExportSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ExportSettings>;
  const d = PRESETS.share.settings;
  const num = (v: unknown, min: number, max: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def);
  return {
    format: r.format && r.format in FORMATS ? r.format : d.format,
    shortSide: Math.round(num(r.shortSide, 360, 2160, d.shortSide)),
    fps: r.fps === 30 ? 30 : 60,
    codec: r.codec === 'hevc' ? 'hevc' : 'h264',
    bitrateMbps: num(r.bitrateMbps, 0.5, 200, d.bitrateMbps),
    overlay: r.overlay !== false,
    music: r.music !== false,
    title: r.title !== false,
  };
}

export type PresetId = 'share' | 'vertical' | 'square' | 'portrait45' | 'max';

const base = { fps: 60, codec: 'h264', overlay: true, music: true, title: true } as const;

export const PRESETS: Record<PresetId, { label: string; hint: string; settings: ExportSettings }> = {
  share: { label: 'Partage', hint: '1080p 60 i/s, H.264 : se lit partout', settings: { ...base, format: 'landscape', shortSide: 1080, bitrateMbps: 16 } },
  vertical: { label: 'Vertical 9:16', hint: 'Stories, Reels, TikTok', settings: { ...base, format: 'vertical', shortSide: 1080, bitrateMbps: 14 } },
  square: { label: 'Carré 1:1', hint: 'Fil Instagram', settings: { ...base, format: 'square', shortSide: 1080, bitrateMbps: 12 } },
  portrait45: { label: 'Portrait 4:5', hint: 'Fil Instagram, plus haut', settings: { ...base, format: 'portrait45', shortSide: 1080, bitrateMbps: 12 } },
  max: { label: 'Qualité max', hint: '2,7K HEVC, pour archiver', settings: { ...base, format: 'landscape', shortSide: 1512, codec: 'hevc', bitrateMbps: 45 } },
};
export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

/** Débit du son exporté (AAC). */
export const AUDIO_KBPS = 192;
/** Images de widgets fabriquées par seconde (le point de la carte glisse entre deux). */
export const OVERLAY_FPS = 30;

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Taille de sortie pour un format, à partir du côté court (ex. 1080). */
export function outputSize(format: FormatId, shortSide: number): { width: number; height: number } {
  const f = FORMATS[format];
  return f.width >= f.height
    ? { width: even((shortSide * f.width) / f.height), height: even(shortSide) }
    : { width: even(shortSide), height: even((shortSide * f.height) / f.width) };
}

/** Cadence de sortie, au format ffmpeg : 59,94 (60000/1001) si les rushs sont en 59,94. */
export function outputFps(fps: 30 | 60, sourceFps: string): string {
  const [n, d] = sourceFps.split('/').map(Number);
  const ntsc = d === 1001 || Math.abs((n ?? 0) / (d || 1) - Math.round((n ?? 0) / (d || 1))) > 0.01;
  return fps === 60 ? (ntsc ? '60000/1001' : '60') : ntsc ? '30000/1001' : '30';
}

/** Taille approximative du fichier, en mégaoctets. */
export function estimateSizeMB(s: ExportSettings, durationSec: number): number {
  return ((s.bitrateMbps + AUDIO_KBPS / 1000) * durationSec) / 8;
}

/** Débit qui donne un fichier d'environ `targetMB` mégaoctets. */
export function bitrateForSize(targetMB: number, durationSec: number): number {
  if (durationSec <= 0) return 0;
  return Math.max(0.5, Math.round(((targetMB * 8) / durationSec - AUDIO_KBPS / 1000) * 10) / 10);
}

/** Centre du cadrage d'un morceau (0 = bord gauche/haut, 1 = bord droit/bas ; 0,5 par défaut). */
export function segmentFrame(s: Segment): { x: number; y: number } {
  return { x: s.frame?.x ?? 0.5, y: s.frame?.y ?? 0.5 };
}

/** Quel côté est rogné quand on met une image source dans le format de sortie (« cover »). */
export function cropAxis(srcW: number, srcH: number, outW: number, outH: number): 'x' | 'y' | undefined {
  const a = srcW / srcH;
  const b = outW / outH;
  if (Math.abs(a - b) < 0.01) return undefined;
  return a > b ? 'x' : 'y';
}

/** Mise à l'échelle et découpe d'une image source pour remplir la sortie, centrée sur (cx, cy). */
export function coverCrop(srcW: number, srcH: number, outW: number, outH: number, cx: number, cy: number) {
  const f = Math.max(outW / srcW, outH / srcH);
  const sw = Math.max(outW, even(Math.ceil(srcW * f)));
  const sh = Math.max(outH, even(Math.ceil(srcH * f)));
  return { sw, sh, x: Math.round((sw - outW) * cx), y: Math.round((sh - outH) * cy) };
}

export interface VideoGraph {
  inputs: string[];
  filter: string;
  out: string;
  /** Nombre d'entrées ajoutées. */
  count: number;
  duration: number;
}

/**
 * Image du montage : chaque morceau lu dans son rush, recadré au format, à la cadence de sortie,
 * puis mis bout à bout. `decodeArgs` : options de décodage placées avant chaque -i (ex. -hwaccel).
 */
export function buildVideoGraph(opts: {
  segments: Segment[];
  /** Taille de l'image du rush telle que la caméra l'oriente (avant les retouches). */
  clips: Record<string, { path: string; width: number; height: number; adjust?: ClipAdjust }>;
  /** Fichiers de stabilisation (vidstab) des morceaux à stabiliser, par identifiant de morceau. */
  stabFiles?: Record<string, string>;
  width: number;
  height: number;
  fps: string;
  firstInput?: number;
  decodeArgs?: string[];
}): VideoGraph | undefined {
  const segs = opts.segments.filter((s) => opts.clips[s.clip] && segmentDuration(s) > 0);
  if (segs.length === 0) return undefined;
  const first = opts.firstInput ?? 0;
  const inputs: string[] = [];
  const chains: string[] = [];
  const n3 = (v: number) => (Math.round(v * 1000) / 1000).toString();
  segs.forEach((s, i) => {
    const c = opts.clips[s.clip]!;
    const span = segmentSpan(s);
    const { x, y } = segmentFrame(s);
    const stab = opts.stabFiles?.[s.id];
    const speed = s.speed ?? 1;
    inputs.push(...(opts.decodeArgs ?? []), '-ss', n3(s.start), '-t', n3(span + 0.5), '-i', c.path);
    const timing = [...(speed !== 1 ? [`setpts=PTS/${speed}`] : []), `fps=${opts.fps}`];
    const f = [
      `trim=duration=${n3(span)}`,
      'setpts=PTS-STARTPTS',
      ...(stab
        ? // Stabilisation : sur toutes les images du rush (avant le changement de vitesse et de cadence,
          // qui décaleraient les images analysées), à la taille de sortie, là où son coût reste raisonnable.
          [...imageFilters(c, opts.width, opts.height, x, y, [`vidstabtransform=input='${stab}':smoothing=20:optzoom=1:interpol=bicubic`]), ...timing]
        : [...timing, ...imageFilters(c, opts.width, opts.height, x, y)]),
      'setsar=1',
      'format=yuv420p',
    ];
    chains.push(`[${first + i}:v:0]${f.join(',')}[v${i}]`);
  });
  chains.push(`${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${segs.length}:v=1:a=0[base]`);
  return { inputs, filter: chains.join(';'), out: 'base', count: segs.length, duration: segs.reduce((a, s) => a + segmentDuration(s), 0) };
}

/** Heure réelle (UTC, ms) à un instant du montage, ou undefined si le rush n'a pas d'heure. */
/**
 * Filtres ffmpeg d'une image de rush vers l'image de sortie : rotation/miroir, mise à l'échelle
 * et découpe au cadrage (x, y), puis horizon et couleurs. Commun à l'export, à la couverture
 * et à l'image de contrôle.
 */
export function imageFilters(
  clip: { width: number; height: number; adjust?: ClipAdjust },
  width: number,
  height: number,
  x = 0.5,
  y = 0.5,
  /** Filtres à placer après la mise à l'échelle, avant la découpe (stabilisation). */
  beforeCrop: string[] = [],
): string[] {
  const size = displaySize(clip.width, clip.height, clip.adjust);
  const cc = coverCrop(size.width, size.height, width, height, x, y);
  return [
    ...orientFilters(clip.adjust),
    `scale=${cc.sw}:${cc.sh}:flags=lanczos`,
    ...beforeCrop,
    `crop=${width}:${height}:${cc.x}:${cc.y}`,
    ...finishFilters(clip.adjust, width, height),
  ];
}

export function montageUtc(segments: Segment[], clips: ClipInfo[], offsetSec: number, t: number): number | undefined {
  const loc = locateInMontage(segments, t);
  const s = loc && segments[loc.index];
  const c = s && clips.find((x) => x.id === s.clip);
  if (!loc || c?.creationMs === undefined) return undefined;
  return clipTimeToUtc(c.creationMs, loc.clipTime, offsetSec);
}

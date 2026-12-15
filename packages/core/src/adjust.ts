// Retouches d'image d'un rush (rotation, miroir, horizon, couleurs, stabilisation)
// et vitesse d'un morceau. Mêmes valeurs pour l'aperçu (CSS) et l'export (filtres ffmpeg).

import { gradeFilterId, gradeFilters, gradeRecipes, type GradeRecipe, type GradeSettings } from './grade.ts';

export type Rotation = 0 | 90 | 180 | 270;

export interface ClipAdjust {
  /** Quart de tour dans le sens des aiguilles d'une montre, après l'orientation enregistrée par la caméra. */
  rotate?: Rotation;
  /** Miroir gauche/droite. */
  flip?: boolean;
  /** Redressement de l'horizon, en degrés (positif = sens des aiguilles d'une montre). */
  tilt?: number;
  /** Luminosité : 0 = normale, de -0,5 à 0,5. */
  brightness?: number;
  /** Contraste : 1 = normal, de 0,5 à 2. */
  contrast?: number;
  /** Saturation : 1 = normale, de 0 à 2. */
  saturation?: number;
  /** Stabilisation (calculée à l'export, deux passes vidstab). */
  stabilize?: boolean;
  /** Étalonnage calculé pour ce rush (jamais enregistré : recalculé depuis `Project.grade`). */
  grade?: GradeRecipe;
}

/** Retouches de chaque rush, étalonnage du montage compris (pour l'aperçu et l'export). */
export function effectiveAdjusts(
  clips: { id: string; adjust?: unknown }[],
  grade: GradeSettings | undefined,
): Record<string, ClipAdjust | undefined> {
  const recipes = gradeRecipes(grade, clips.map((c) => c.id));
  return Object.fromEntries(
    clips.map((c) => {
      const a = normalizeAdjust(c.adjust);
      const g = recipes[c.id];
      return [c.id, g ? { ...a, grade: g } : a];
    }),
  );
}

export const TILT_MAX = 15;
export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4] as const;
export const SPEED_MIN = 0.25;
export const SPEED_MAX = 4;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Vérifie les retouches lues sur disque ; renvoie undefined s'il n'y en a aucune. */
export function normalizeAdjust(raw: unknown): ClipAdjust | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const a: ClipAdjust = {};
  const rot = (((Math.round(Number(r.rotate) / 90) * 90) % 360) + 360) % 360;
  if (rot) a.rotate = rot as Rotation;
  if (r.flip === true) a.flip = true;
  const round = (v: number, d = 100) => Math.round(v * d) / d;
  const tilt = num(r.tilt);
  if (tilt) a.tilt = round(clamp(tilt, -TILT_MAX, TILT_MAX), 10);
  const b = num(r.brightness);
  if (b) a.brightness = round(clamp(b, -0.5, 0.5));
  const c = num(r.contrast);
  if (c !== undefined && c !== 1) a.contrast = round(clamp(c, 0.5, 2));
  const s = num(r.saturation);
  if (s !== undefined && s !== 1) a.saturation = round(clamp(s, 0, 2));
  if (r.stabilize === true) a.stabilize = true;
  return Object.keys(a).length ? a : undefined;
}

/** Taille de l'image une fois tournée (un quart de tour échange largeur et hauteur). */
export function displaySize(width: number, height: number, adj: ClipAdjust | undefined): { width: number; height: number } {
  return adj?.rotate === 90 || adj?.rotate === 270 ? { width: height, height: width } : { width, height };
}

/** Agrandissement nécessaire pour qu'une image tournée de `deg` degrés remplisse encore son cadre (pas de coins noirs). */
export function tiltZoom(deg: number, width: number, height: number): number {
  const a = (Math.abs(deg) * Math.PI) / 180;
  return Math.cos(a) + Math.max(width / height, height / width) * Math.sin(a);
}

/** Filtres ffmpeg de rotation et de miroir (à mettre avant le recadrage). */
export function orientFilters(adj: ClipAdjust | undefined): string[] {
  const f: string[] = [];
  if (adj?.rotate === 90) f.push('transpose=clock');
  else if (adj?.rotate === 270) f.push('transpose=cclock');
  else if (adj?.rotate === 180) f.push('hflip', 'vflip');
  if (adj?.flip) f.push('hflip');
  return f;
}

/** Filtres ffmpeg d'horizon et de couleurs, sur l'image déjà recadrée (largeur × hauteur de sortie). */
export function finishFilters(adj: ClipAdjust | undefined, width: number, height: number): string[] {
  const f: string[] = [...gradeFilters(adj?.grade)];
  if (adj?.tilt) {
    const k = tiltZoom(adj.tilt, width, height);
    const even = (v: number) => Math.ceil(v / 2) * 2;
    f.push(
      `rotate=${((adj.tilt * Math.PI) / 180).toFixed(5)}:fillcolor=black`,
      `scale=${even(width * k)}:${even(height * k)}:flags=bicubic`,
      `crop=${width}:${height}`,
    );
  }
  if (adj?.brightness || (adj?.contrast ?? 1) !== 1 || (adj?.saturation ?? 1) !== 1) {
    f.push(`eq=brightness=${adj?.brightness ?? 0}:contrast=${adj?.contrast ?? 1}:saturation=${adj?.saturation ?? 1}`);
  }
  return f;
}

/**
 * Même rendu dans l'aperçu : transformation CSS de la vidéo (de droite à gauche : quart de tour,
 * miroir, puis horizon avec agrandissement) et filtre CSS des couleurs.
 */
export function previewStyle(adj: ClipAdjust | undefined, frameW: number, frameH: number): { transform: string; filter: string } {
  const t: string[] = [];
  if (adj?.tilt) t.push(`rotate(${adj.tilt}deg)`, `scale(${tiltZoom(adj.tilt, frameW, frameH).toFixed(4)})`);
  if (adj?.flip) t.push('scaleX(-1)');
  if (adj?.rotate) t.push(`rotate(${adj.rotate}deg)`);
  const f: string[] = adj?.grade ? [`url(#${gradeFilterId(adj.grade)})`] : [];
  if (adj?.brightness) f.push(`brightness(${(1 + adj.brightness * 1.6).toFixed(3)})`);
  if ((adj?.contrast ?? 1) !== 1) f.push(`contrast(${adj!.contrast})`);
  if ((adj?.saturation ?? 1) !== 1) f.push(`saturate(${adj!.saturation})`);
  return { transform: t.join(' ') || 'none', filter: f.join(' ') || 'none' };
}

/**
 * Où placer l'image dans l'élément vidéo pour obtenir le cadrage (x, y) voulu en sortie,
 * quand la vidéo est tournée et/ou en miroir (object-position, en fractions).
 */
export function previewObjectPosition(adj: ClipAdjust | undefined, x: number, y: number): { x: number; y: number } {
  const ox = adj?.flip ? 1 - x : x;
  switch (adj?.rotate) {
    case 90:
      return { x: y, y: 1 - ox };
    case 270:
      return { x: 1 - y, y: ox };
    case 180:
      return { x: 1 - ox, y: 1 - y };
    default:
      return { x: ox, y };
  }
}

/** Largeur de l'image analysée pour la stabilisation (petite : l'analyse est 30 fois plus rapide qu'en 2,7K). */
export const STAB_DETECT_WIDTH = 960;

/** Filtres d'analyse de la stabilisation (vidstab, format texte), sur l'image tournée et réduite. */
export function stabDetectFilters(adj: ClipAdjust | undefined, result: string): string[] {
  return [...orientFilters(adj), `scale=${STAB_DETECT_WIDTH}:-2`, `vidstabdetect=shakiness=6:accuracy=9:fileformat=ascii:result='${result}'`];
}

/**
 * Agrandit les mouvements trouvés par l'analyse (fichier texte vidstab) pour les appliquer à une
 * image k fois plus grande : déplacements, positions et tailles des zones mesurées.
 */
export function rescaleStab(text: string, k: number): string {
  return text.replace(/\(LM (-?\d+) (-?\d+) (-?\d+) (-?\d+) (\d+) /g, (_, vx, vy, fx, fy, size) =>
    `(LM ${[vx, vy, fx, fy, size].map((v: string) => Math.round(Number(v) * k)).join(' ')} `,
  );
}

/** Filtres atempo pour changer la vitesse du son sans changer sa hauteur (chaque étage entre 0,5 et 2). */
export function atempoChain(speed: number): string[] {
  const f: string[] = [];
  let s = speed;
  while (s < 0.5 - 1e-9) {
    f.push('atempo=0.5');
    s /= 0.5;
  }
  while (s > 2 + 1e-9) {
    f.push('atempo=2');
    s /= 2;
  }
  if (Math.abs(s - 1) > 1e-6) f.push(`atempo=${Math.round(s * 10000) / 10000}`);
  return f;
}

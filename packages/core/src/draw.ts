// Dessin des widgets. Le MÊME code sert à l'aperçu (canvas du navigateur)
// et à l'export (canvas du serveur, @napi-rs/canvas), pour un rendu identique.

import type { WidgetBox, WidgetKind } from './layout.ts';
import { formatElapsed, formatPace, type Metrics, type Track } from './metrics.ts';
import type { RaceSummary } from './strava.ts';

/** Ce dont le dessin a besoin d'un contexte 2D (le navigateur et @napi-rs/canvas le fournissent). */
export interface Ctx2D {
  font: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: string;
  lineCap: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(img: never, x: number, y: number, w: number, h: number): void;
}

/** Police fournie avec l'appli (@fontsource/barlow-condensed), chargée des deux côtés. */
export const OVERLAY_FONT_FAMILY = 'Barlow Condensed';
export const OVERLAY_FONT_WEIGHTS = [500, 600, 700] as const;
const FONT = `"${OVERLAY_FONT_FAMILY}", "Arial Narrow", sans-serif`;

const COLORS = {
  panel: 'rgba(16, 16, 16, 0.62)',
  label: '#c8c8c8',
  value: '#ffffff',
  unit: '#dcdcdc',
  accent: '#ff7d2d',
  heart: '#ff4040',
  profile: 'rgba(245, 169, 63, 0.62)',
  route: 'rgba(255, 255, 255, 0.85)',
  start: '#50d050',
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DrawOptions {
  /** Contour des widgets (mode mise en page de l'aperçu). */
  outline?: boolean;
}

/** Dessine tous les widgets visibles sur une image de largeur × hauteur pixels. */
export function drawOverlay(
  ctx: Ctx2D,
  width: number,
  height: number,
  boxes: WidgetBox[],
  track: Track,
  m: Metrics,
  opts: DrawOptions = {},
): void {
  for (const b of boxes) {
    if (!b.visible) continue;
    const r = { x: b.x * width, y: b.y * height, w: b.w * width, h: b.h * height };
    ctx.save();
    drawWidget(ctx, b.kind, r, track, m);
    ctx.restore();
    if (opts.outline) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 125, 45, 0.9)';
      ctx.lineWidth = Math.max(1, height / 500);
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawWidget(ctx: Ctx2D, kind: WidgetKind, r: Rect, track: Track, m: Metrics): void {
  switch (kind) {
    case 'time':
      return stat(ctx, r, 'TEMPS', formatElapsed(m.elapsed), '');
    case 'distance':
      return stat(ctx, r, 'DISTANCE', (m.dist / 1000).toFixed(2), 'km');
    case 'pace':
      return stat(ctx, r, 'ALLURE', formatPace(m.paceSecPerKm), '/km');
    case 'speed':
      return stat(ctx, r, 'VITESSE', m.speedKmh === undefined ? '--' : m.speedKmh.toFixed(1), 'km/h');
    case 'hr':
      return stat(ctx, r, 'FC', m.hr === undefined ? '--' : String(m.hr), 'bpm', true);
    case 'elevation':
      return elevation(ctx, r, track, m);
    case 'map':
      return map(ctx, r, track, m);
  }
}

function panel(ctx: Ctx2D, r: Rect): void {
  const rad = Math.min(r.w, r.h) * 0.14;
  ctx.fillStyle = COLORS.panel;
  ctx.beginPath();
  ctx.moveTo(r.x + rad, r.y);
  ctx.arcTo(r.x + r.w, r.y, r.x + r.w, r.y + r.h, rad);
  ctx.arcTo(r.x + r.w, r.y + r.h, r.x, r.y + r.h, rad);
  ctx.arcTo(r.x, r.y + r.h, r.x, r.y, rad);
  ctx.arcTo(r.x, r.y, r.x + r.w, r.y, rad);
  ctx.closePath();
  ctx.fill();
}

function font(weight: number, size: number): string {
  return `${weight} ${size.toFixed(1)}px ${FONT}`;
}

function heart(ctx: Ctx2D, cx: number, cy: number, s: number): void {
  // Cœur dessiné (la police n'a pas le caractère ♥).
  ctx.fillStyle = COLORS.heart;
  ctx.beginPath();
  ctx.moveTo(cx, cy + s * 0.35);
  ctx.bezierCurveTo(cx - s * 0.6, cy - s * 0.05, cx - s * 0.35, cy - s * 0.55, cx, cy - s * 0.22);
  ctx.bezierCurveTo(cx + s * 0.35, cy - s * 0.55, cx + s * 0.6, cy - s * 0.05, cx, cy + s * 0.35);
  ctx.closePath();
  ctx.fill();
}

/** Widget « chiffre » : petit titre, grosse valeur, unité. La taille s'adapte à la boîte. */
function stat(ctx: Ctx2D, r: Rect, label: string, value: string, unit: string, withHeart = false): void {
  panel(ctx, r);
  const pad = r.h * 0.13;
  let labelSize = r.h * 0.2;
  let valueSize = r.h * 0.5;
  let unitSize = r.h * 0.24;

  // Réduit le texte s'il dépasse la largeur.
  const measure = () => {
    ctx.font = font(700, valueSize);
    let w = ctx.measureText(value).width;
    if (withHeart) w += valueSize * 0.75;
    if (unit) {
      ctx.font = font(600, unitSize);
      w += unitSize * 0.3 + ctx.measureText(unit).width;
    }
    return w;
  };
  const avail = r.w - pad * 2;
  const w = measure();
  if (w > avail) {
    const k = avail / w;
    valueSize *= k;
    unitSize *= k;
    labelSize = Math.min(labelSize, valueSize * 0.5);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = COLORS.label;
  ctx.font = font(600, labelSize);
  ctx.fillText(label, r.x + pad, r.y + pad + labelSize * 0.8);

  const baseline = r.y + r.h - pad * 0.95;
  let x = r.x + pad;
  if (withHeart) {
    heart(ctx, x + valueSize * 0.3, baseline - valueSize * 0.33, valueSize * 0.62);
    x += valueSize * 0.75;
  }
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = valueSize * 0.08;
  ctx.fillStyle = COLORS.value;
  ctx.font = font(700, valueSize);
  ctx.fillText(value, x, baseline);
  x += ctx.measureText(value).width;
  ctx.shadowBlur = 0;
  if (unit) {
    ctx.fillStyle = COLORS.unit;
    ctx.font = font(600, unitSize);
    ctx.fillText(unit, x + unitSize * 0.3, baseline);
  }
}

function dot(ctx: Ctx2D, x: number, y: number, rad: number, color: string): void {
  ctx.fillStyle = color;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = rad * 0.35;
  ctx.beginPath();
  ctx.arc(x, y, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function at(arr: Float64Array, pos: number): number {
  const i = Math.floor(pos);
  const j = Math.min(i + 1, arr.length - 1);
  return arr[i]! + (arr[j]! - arr[i]!) * (pos - i);
}

/** Altitude et D+ en chiffres, avec le profil de toute la course et le point actuel. */
function elevation(ctx: Ctx2D, r: Rect, track: Track, m: Metrics): void {
  panel(ctx, r);
  const pad = Math.min(r.h * 0.13, r.w * 0.05);
  const textSize = Math.min(r.h * 0.2, r.w * 0.07);
  const top = r.y + pad + textSize * 0.8;

  ctx.textBaseline = 'alphabetic';
  ctx.font = font(600, textSize);
  ctx.fillStyle = COLORS.label;
  ctx.textAlign = 'left';
  ctx.fillText('ALTITUDE', r.x + pad, top);
  const altLabelW = ctx.measureText('ALTITUDE ').width;
  ctx.fillStyle = COLORS.value;
  ctx.font = font(700, textSize * 1.15);
  ctx.fillText(m.alt === undefined ? '--' : `${Math.round(m.alt)} m`, r.x + pad + altLabelW, top);

  ctx.textAlign = 'right';
  const dPlus = `${Math.round(m.dPlus)} m`;
  ctx.fillText(dPlus, r.x + r.w - pad, top);
  const dW = ctx.measureText(`${dPlus} `).width;
  ctx.font = font(600, textSize);
  ctx.fillStyle = COLORS.label;
  ctx.fillText('D+', r.x + r.w - pad - dW, top);

  if (!track.hasAlt || track.totalDistanceM <= 0) return;
  const gx = r.x + pad;
  const gw = r.w - pad * 2;
  const gBottom = r.y + r.h - pad * 0.8;
  const gh = Math.max(4, gBottom - (top + textSize * 0.45));
  const span = Math.max(1, track.altMax - track.altMin);
  const px = (d: number) => gx + (d / track.totalDistanceM) * gw;
  const py = (a: number) => gBottom - ((a - track.altMin) / span) * gh;

  const step = Math.max(1, Math.floor(track.length / 400));
  ctx.fillStyle = COLORS.profile;
  ctx.beginPath();
  ctx.moveTo(gx, gBottom);
  for (let i = 0; i < track.length; i += step) {
    const a = track.alt[i]!;
    if (!Number.isNaN(a)) ctx.lineTo(px(track.dist[i]!), py(a));
  }
  ctx.lineTo(px(track.totalDistanceM), gBottom);
  ctx.closePath();
  ctx.fill();

  const curAlt = at(track.alt, m.index);
  if (!Number.isNaN(curAlt)) dot(ctx, px(at(track.dist, m.index)), py(curAlt), Math.max(3, gh * 0.13), COLORS.accent);
}

/** Mini-carte : tout le parcours, le départ et le point actuel. */
function map(ctx: Ctx2D, r: Rect, track: Track, m: Metrics): void {
  panel(ctx, r);
  const proj = route(ctx, r, track, Math.min(r.w, r.h) * 0.1, Math.max(1.5, Math.min(r.w, r.h) * 0.012));
  if (proj && m.lat !== undefined && m.lon !== undefined) dot(ctx, proj.X(m.lon), proj.Y(m.lat), Math.max(3, Math.min(r.w, r.h) * 0.03), COLORS.accent);
}

/** Trace le parcours dans la boîte (avec le point de départ) ; renvoie la projection utilisée. */
function route(ctx: Ctx2D, r: Rect, track: Track, pad: number, lineWidth: number): { X: (lon: number) => number; Y: (lat: number) => number } | undefined {
  const b = track.bounds;
  if (!b) return undefined;
  const cosL = Math.cos((((b.latMin + b.latMax) / 2) * Math.PI) / 180);
  const spanX = Math.max(1e-9, (b.lonMax - b.lonMin) * cosL);
  const spanY = Math.max(1e-9, b.latMax - b.latMin);
  const sc = Math.min((r.w - 2 * pad) / spanX, (r.h - 2 * pad) / spanY);
  const ox = r.x + pad + (r.w - 2 * pad - spanX * sc) / 2;
  const oy = r.y + pad + (r.h - 2 * pad - spanY * sc) / 2;
  const X = (lon: number) => ox + (lon - b.lonMin) * cosL * sc;
  const Y = (lat: number) => oy + (b.latMax - lat) * sc;

  const size = Math.min(r.w, r.h);
  ctx.strokeStyle = COLORS.route;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  let started = false;
  const step = Math.max(1, Math.floor(track.length / 800));
  for (let i = 0; i < track.length; i += step) {
    const lat = track.lat[i]!;
    const lon = track.lon[i]!;
    if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
    if (started) ctx.lineTo(X(lon), Y(lat));
    else {
      ctx.moveTo(X(lon), Y(lat));
      started = true;
    }
  }
  ctx.stroke();

  const first = Array.from(track.lat).findIndex((v) => !Number.isNaN(v));
  if (first >= 0) dot(ctx, X(track.lon[first]!), Y(track.lat[first]!), Math.max(2, size * 0.022), COLORS.start);
  return { X, Y };
}

export interface TitleCard {
  /** Texte principal (ex. le nom de la course). */
  text: string;
  /** Deuxième ligne (ex. la date, la distance). */
  sub?: string;
  /** Durée d'affichage en secondes (4 par défaut). */
  duration?: number;
}

export const TITLE_DEFAULT_S = 4;

/** Opacité du titre à l'instant t du montage (fondu d'entrée 0,6 s, de sortie 0,8 s). */
export function titleAlpha(title: TitleCard | undefined, t: number): number {
  if (!title?.text.trim()) return 0;
  const d = title.duration ?? TITLE_DEFAULT_S;
  if (t < 0 || t > d) return 0;
  return Math.min(1, t / 0.6, (d - t) / 0.8);
}

/**
 * Titre d'ouverture : logo (facultatif), texte et deuxième ligne, au centre, avec fondu et léger glissement.
 * `logo` : image déjà chargée (navigateur ou serveur) et sa taille.
 */
export function drawTitle(
  ctx: Ctx2D,
  width: number,
  height: number,
  t: number,
  title: TitleCard | undefined,
  logo?: { img: unknown; width: number; height: number },
): void {
  const alpha = titleAlpha(title, t);
  if (!title || alpha <= 0) return;
  const s = Math.min(width, height);
  const rise = (1 - Math.min(1, t / 0.6)) * s * 0.03;
  ctx.save();
  ctx.globalAlpha = alpha;
  // Voile sombre pour la lisibilité.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fillRect(0, 0, width, height);

  const textSize = s * 0.11;
  const subSize = s * 0.05;
  const logoH = logo ? s * 0.2 : 0;
  const gap = s * 0.03;
  const blockH = logoH + (logo ? gap : 0) + textSize + (title.sub ? gap * 0.6 + subSize : 0);
  let y = height / 2 - blockH / 2 + rise;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur = s * 0.02;
  if (logo) {
    const w = (logo.width / logo.height) * logoH;
    ctx.drawImage(logo.img as never, width / 2 - w / 2, y, w, logoH);
    y += logoH + gap;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.value;
  ctx.font = font(700, textSize);
  ctx.fillText(title.text.toUpperCase(), width / 2, y);
  y += textSize + gap * 0.3;
  // Trait orange sous le titre.
  const bar = Math.min(ctx.measureText(title.text.toUpperCase()).width, width * 0.8) * 0.35;
  ctx.shadowBlur = 0;
  ctx.fillStyle = COLORS.accent;
  ctx.fillRect(width / 2 - bar / 2, y, bar, Math.max(2, s * 0.006));
  if (title.sub) {
    y += gap * 0.6;
    ctx.fillStyle = COLORS.unit;
    ctx.font = font(500, subSize);
    ctx.fillText(title.sub, width / 2, y);
  }
  ctx.restore();
}

/**
 * Image récapitulative (pour Strava) : la photo déjà posée sur le canvas, assombrie en bas, le titre,
 * le parcours et les chiffres de la course. Même police et mêmes couleurs que les widgets.
 */
export function drawRecap(
  ctx: Ctx2D,
  width: number,
  height: number,
  track: Track,
  sum: RaceSummary,
  title?: { text: string; sub?: string },
): void {
  const s = Math.min(width, height);
  ctx.save();
  // Voile en dégradé (fines bandes, sans marche visible) : léger en haut (titre), fort en bas (chiffres).
  const veil = (from: number, to: number, a0: number, a1: number) => {
    const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 3));
    for (let i = 0; i < steps; i++) {
      const y0 = from + ((to - from) * i) / steps;
      const y1 = from + ((to - from) * (i + 1)) / steps;
      ctx.fillStyle = `rgba(0, 0, 0, ${(a0 + ((a1 - a0) * (i + 0.5)) / steps).toFixed(3)})`;
      ctx.fillRect(0, Math.min(y0, y1), width, Math.abs(y1 - y0));
    }
  };
  veil(0, height * 0.3, 0.45, 0);
  const veilTop = height * 0.45;
  veil(veilTop, height, 0, 0.8);

  const margin = s * 0.065;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur = s * 0.015;
  if (title?.text.trim()) {
    let size = s * 0.085;
    ctx.font = font(700, size);
    const text = title.text.toUpperCase();
    const w = ctx.measureText(text).width;
    if (w > width - 2 * margin) size *= (width - 2 * margin) / w;
    ctx.font = font(700, size);
    ctx.fillStyle = COLORS.value;
    ctx.fillText(text, margin, margin);
    ctx.shadowBlur = 0;
    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(margin, margin + size * 1.05, s * 0.12, Math.max(3, s * 0.007));
    if (title.sub) {
      ctx.shadowBlur = s * 0.015;
      ctx.fillStyle = COLORS.unit;
      ctx.font = font(500, s * 0.042);
      ctx.fillText(title.sub, margin, margin + size * 1.05 + s * 0.025);
    }
  }
  ctx.shadowBlur = 0;

  // Chiffres : deux lignes de trois, en bas.
  const items: [string, string, string][] = [
    ['TEMPS', formatElapsed(sum.elapsedSec), ''],
    ['DISTANCE', (sum.distanceM / 1000).toFixed(2), 'km'],
    ['ALLURE MOY.', formatPace(sum.paceSecPerKm), '/km'],
    ['D+', sum.dPlusM === undefined ? '--' : String(sum.dPlusM), 'm'],
    ['FC MOY.', sum.hrAvg === undefined ? '--' : String(sum.hrAvg), 'bpm'],
    ['FC MAX', sum.hrMax === undefined ? '--' : String(sum.hrMax), 'bpm'],
  ];
  const cols = 3;
  const gap = s * 0.02;
  const cellW = (width - 2 * margin - gap * (cols - 1)) / cols;
  const cellH = s * 0.15;
  const gridTop = height - margin - 2 * cellH - gap;
  items.forEach(([label, value, unit], i) => {
    const r = { x: margin + (i % cols) * (cellW + gap), y: gridTop + Math.floor(i / cols) * (cellH + gap), w: cellW, h: cellH };
    stat(ctx, r, label, value, unit, label.startsWith('FC'));
  });

  // Parcours au-dessus des chiffres, à droite, sans fond (sur le voile).
  if (track.bounds) {
    const size = Math.min(s * 0.42, gridTop - veilTop * 0.75 - gap);
    if (size > s * 0.15) {
      const r = { x: width - margin - size, y: gridTop - gap * 1.5 - size, w: size, h: size };
      ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
      ctx.shadowBlur = s * 0.012;
      const proj = route(ctx, r, track, 0, Math.max(2, s * 0.006));
      ctx.shadowBlur = 0;
      const last = track.length - 1;
      if (proj && !Number.isNaN(track.lat[last]!)) dot(ctx, proj.X(track.lon[last]!), proj.Y(track.lat[last]!), Math.max(3, s * 0.009), COLORS.accent);
    }
  }
  ctx.restore();
}

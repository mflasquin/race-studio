// Mise en page des widgets : une par format d'export.
// Positions et tailles en fractions de l'image (0 → 1), pour s'adapter à toute résolution.

export type WidgetKind = 'time' | 'distance' | 'pace' | 'speed' | 'hr' | 'elevation' | 'map';
export type FormatId = 'landscape' | 'vertical' | 'square' | 'portrait45';

export interface WidgetBox {
  kind: WidgetKind;
  visible: boolean;
  /** Coin haut-gauche, en fraction de la largeur / hauteur de l'image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Layouts = Partial<Record<FormatId, WidgetBox[]>>;

export const WIDGET_LABELS: Record<WidgetKind, string> = {
  time: 'Temps',
  distance: 'Distance',
  pace: 'Allure',
  speed: 'Vitesse',
  hr: 'Cardio',
  elevation: 'Altitude et D+',
  map: 'Carte',
};

export const WIDGET_KINDS = Object.keys(WIDGET_LABELS) as WidgetKind[];

export const FORMATS: Record<FormatId, { label: string; width: number; height: number }> = {
  landscape: { label: 'Paysage 16:9', width: 16, height: 9 },
  vertical: { label: 'Vertical 9:16', width: 9, height: 16 },
  square: { label: 'Carré 1:1', width: 1, height: 1 },
  portrait45: { label: 'Portrait 4:5', width: 4, height: 5 },
};

export const FORMAT_IDS = Object.keys(FORMATS) as FormatId[];

type Box = [x: number, y: number, w: number, h: number];

/** Mises en page de départ (celle du paysage reprend le montage du cross). */
const DEFAULTS: Record<FormatId, Record<WidgetKind, Box>> = {
  landscape: {
    time: [0.0225, 0.82, 0.132, 0.14],
    distance: [0.1603, 0.82, 0.132, 0.14],
    pace: [0.2981, 0.82, 0.132, 0.14],
    speed: [0.4359, 0.82, 0.132, 0.14],
    hr: [0.5737, 0.82, 0.132, 0.14],
    elevation: [0.7185, 0.82, 0.259, 0.14],
    map: [0.82, 0.04, 0.1575, 0.28],
  },
  vertical: {
    time: [0.04, 0.7, 0.3, 0.0844],
    distance: [0.35, 0.7, 0.3, 0.0844],
    pace: [0.66, 0.7, 0.3, 0.0844],
    speed: [0.04, 0.7944, 0.3, 0.0844],
    hr: [0.35, 0.7944, 0.3, 0.0844],
    elevation: [0.04, 0.8888, 0.92, 0.0844],
    map: [0.64, 0.03, 0.32, 0.18],
  },
  square: {
    time: [0.03, 0.7, 0.215, 0.125],
    distance: [0.255, 0.7, 0.215, 0.125],
    pace: [0.48, 0.7, 0.215, 0.125],
    speed: [0.03, 0.835, 0.215, 0.125],
    hr: [0.255, 0.835, 0.215, 0.125],
    elevation: [0.48, 0.835, 0.49, 0.125],
    map: [0.72, 0.03, 0.25, 0.25],
  },
  portrait45: {
    time: [0.03, 0.74, 0.27, 0.1],
    distance: [0.31, 0.74, 0.27, 0.1],
    pace: [0.59, 0.74, 0.27, 0.1],
    speed: [0.03, 0.85, 0.27, 0.1],
    hr: [0.31, 0.85, 0.27, 0.1],
    elevation: [0.59, 0.85, 0.38, 0.1],
    map: [0.67, 0.03, 0.3, 0.24],
  },
};

export function defaultLayout(format: FormatId): WidgetBox[] {
  return WIDGET_KINDS.map((kind) => {
    const [x, y, w, h] = DEFAULTS[format][kind];
    return { kind, visible: true, x, y, w, h };
  });
}

const clamp01 = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

/** Mise en page d'un format : celle du projet, complétée par les valeurs par défaut. */
export function resolveLayout(layouts: Layouts | undefined, format: FormatId): WidgetBox[] {
  const saved = layouts?.[format] ?? [];
  return defaultLayout(format).map((def) => {
    const s = saved.find((b) => b.kind === def.kind);
    if (!s) return def;
    return {
      kind: def.kind,
      visible: s.visible !== false,
      x: clamp01(s.x, def.x),
      y: clamp01(s.y, def.y),
      w: Math.max(0.02, clamp01(s.w, def.w)),
      h: Math.max(0.02, clamp01(s.h, def.h)),
    };
  });
}

export function isFormatId(v: unknown): v is FormatId {
  return typeof v === 'string' && v in FORMATS;
}

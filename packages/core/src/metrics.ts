// Valeurs affichées par les widgets, calculées une fois pour toute l'activité (une case par seconde).
// Règles reprises du skill race-overlay (jugées « parfaites » sur le cross de Nuillé) :
// - vitesse et allure à partir de la DISTANCE, sur une fenêtre centrée ±4 s (pas de retard) ;
// - altitude lissée ±7 s, D+ avec 1 m d'hystérésis ;
// - allure masquée si plus lente que 15 min/km ou plus rapide que 2 min/km.

import type { Activity } from './fit.ts';

export const SPEED_HALF_WINDOW_S = 4;
export const ALTITUDE_HALF_WINDOW_S = 7;
export const DPLUS_HYSTERESIS_M = 1;
const PACE_MAX_S_PER_KM = 15 * 60;
const PACE_MIN_S_PER_KM = 2 * 60;

/** L'activité ramenée à une valeur par seconde depuis le départ. */
export interface Track {
  startMs: number;
  /** Nombre de secondes (cases). */
  length: number;
  dist: Float64Array;
  /** Vitesse en m/s (fenêtre centrée). */
  speed: Float64Array;
  /** Fréquence cardiaque (NaN si absente). */
  hr: Float64Array;
  /** Cadence en pas/min (NaN si absente ou à l'arrêt). */
  cadence: Float64Array;
  /** Altitude lissée (NaN si absente). */
  alt: Float64Array;
  dPlus: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  hasGps: boolean;
  hasAlt: boolean;
  totalDistanceM: number;
  altMin: number;
  altMax: number;
  bounds?: { latMin: number; latMax: number; lonMin: number; lonMax: number };
}

/** Ce que montrent les widgets à un instant. */
export interface Metrics {
  /** Secondes depuis le départ. */
  elapsed: number;
  /** Mètres. */
  dist: number;
  /** km/h, undefined si inconnue. */
  speedKmh?: number;
  /** Secondes par km, undefined si hors limites. */
  paceSecPerKm?: number;
  hr?: number;
  alt?: number;
  dPlus: number;
  /** Position (interpolée, pour un point qui glisse sans à-coups). */
  lat?: number;
  lon?: number;
  /** Indice (fractionnaire) dans le Track, pour placer le curseur sur le profil et la carte. */
  index: number;
}

type Field = 'dist' | 'hr' | 'alt' | 'lat' | 'lon' | 'cad';

/** Rééchantillonne un champ des points .fit à 1 Hz, par interpolation linéaire. */
function resample(activity: Activity, field: Field, length: number): Float64Array {
  const out = new Float64Array(length).fill(Number.NaN);
  const pts = activity.records.filter((r) => r[field] !== undefined);
  if (pts.length === 0) return out;
  let j = 0;
  for (let i = 0; i < length; i++) {
    const t = activity.startMs + i * 1000;
    while (j < pts.length - 1 && pts[j + 1]!.t <= t) j++;
    const a = pts[j]!;
    const b = pts[j + 1];
    if (t <= a.t || !b) out[i] = a[field]!;
    else out[i] = a[field]! + ((b[field]! - a[field]!) * (t - a.t)) / (b.t - a.t);
  }
  return out;
}

function windowMean(src: Float64Array, half: number): Float64Array {
  const out = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(src.length - 1, i + half); k++) {
      if (!Number.isNaN(src[k]!)) {
        sum += src[k]!;
        n++;
      }
    }
    out[i] = n ? sum / n : Number.NaN;
  }
  return out;
}

export function buildTrack(activity: Activity): Track {
  const length = Math.max(1, Math.floor((activity.endMs - activity.startMs) / 1000) + 1);
  const dist = resample(activity, 'dist', length);
  // Distance manquante au tout début : 0.
  for (let i = 0; i < length && Number.isNaN(dist[i]!); i++) dist[i] = 0;
  for (let i = 1; i < length; i++) if (Number.isNaN(dist[i]!)) dist[i] = dist[i - 1]!;

  const speed = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const a = Math.max(0, i - SPEED_HALF_WINDOW_S);
    const z = Math.min(length - 1, i + SPEED_HALF_WINDOW_S);
    speed[i] = z > a ? Math.max(0, dist[z]! - dist[a]!) / (z - a) : 0;
  }

  const alt = windowMean(resample(activity, 'alt', length), ALTITUDE_HALF_WINDOW_S);
  const hasAlt = alt.some((v) => !Number.isNaN(v));
  const dPlus = new Float64Array(length);
  let altMin = Infinity;
  let altMax = -Infinity;
  if (hasAlt) {
    let ref = Number.NaN;
    let acc = 0;
    for (let i = 0; i < length; i++) {
      const a = alt[i]!;
      if (!Number.isNaN(a)) {
        altMin = Math.min(altMin, a);
        altMax = Math.max(altMax, a);
        if (Number.isNaN(ref)) ref = a;
        else if (a > ref + DPLUS_HYSTERESIS_M) {
          acc += a - ref;
          ref = a;
        } else if (a < ref - DPLUS_HYSTERESIS_M) ref = a;
      }
      dPlus[i] = acc;
    }
  }

  const lat = resample(activity, 'lat', length);
  const lon = resample(activity, 'lon', length);
  let bounds: Track['bounds'];
  for (let i = 0; i < length; i++) {
    if (Number.isNaN(lat[i]!) || Number.isNaN(lon[i]!)) continue;
    bounds ??= { latMin: lat[i]!, latMax: lat[i]!, lonMin: lon[i]!, lonMax: lon[i]! };
    bounds.latMin = Math.min(bounds.latMin, lat[i]!);
    bounds.latMax = Math.max(bounds.latMax, lat[i]!);
    bounds.lonMin = Math.min(bounds.lonMin, lon[i]!);
    bounds.lonMax = Math.max(bounds.lonMax, lon[i]!);
  }

  return {
    startMs: activity.startMs,
    length,
    dist,
    speed,
    hr: resample(activity, 'hr', length),
    cadence: resample(activity, 'cad', length),
    alt,
    dPlus,
    lat,
    lon,
    hasGps: bounds !== undefined,
    hasAlt,
    totalDistanceM: Math.max(dist[length - 1]!, activity.totalDistanceM),
    altMin: hasAlt ? altMin : 0,
    altMax: hasAlt ? altMax : 0,
    bounds,
  };
}

const num = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? undefined : v);

/**
 * Valeurs à l'heure réelle donnée. Hors de l'activité : undefined, sauf avec clamp
 * (utile pour montrer les widgets pendant qu'on les place).
 */
export function metricsAt(track: Track, utcMs: number, clamp = false): Metrics | undefined {
  let pos = (utcMs - track.startMs) / 1000;
  if (pos < 0 || pos > track.length - 1) {
    if (!clamp) return undefined;
    pos = Math.min(Math.max(pos, 0), track.length - 1);
  }
  // Les chiffres changent à la seconde (comme sur la montre) ; le point de la carte glisse.
  const i = Math.floor(pos);
  const j = Math.min(i + 1, track.length - 1);
  const f = pos - i;
  const speed = track.speed[i]!;
  const pace = speed > 0 ? 1000 / speed : Infinity;
  const lerp = (arr: Float64Array) => num(arr[i]! + (arr[j]! - arr[i]!) * f) ?? num(arr[i]);
  return {
    elapsed: i,
    dist: track.dist[i]!,
    speedKmh: speed * 3.6,
    paceSecPerKm: pace <= PACE_MAX_S_PER_KM && pace >= PACE_MIN_S_PER_KM ? pace : undefined,
    hr: num(track.hr[i]) !== undefined ? Math.round(track.hr[i]!) : undefined,
    alt: num(track.alt[i]),
    dPlus: track.dPlus[i]!,
    lat: lerp(track.lat),
    lon: lerp(track.lon),
    index: pos,
  };
}

// --- Mise en forme des valeurs (partagée aperçu / export) ---

export function formatPace(secPerKm: number | undefined): string {
  if (secPerKm === undefined) return `--'--"`;
  let m = Math.floor(secPerKm / 60);
  let s = Math.round(secPerKm - m * 60);
  if (s === 60) {
    m++;
    s = 0;
  }
  return `${m}'${String(s).padStart(2, '0')}"`;
}

/** Temps de course : "mm:ss", ou "h:mm:ss" au-delà d'une heure. */
export function formatElapsed(sec: number): string {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

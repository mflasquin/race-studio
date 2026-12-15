// Rythme de la musique : tempo, temps (battements) et débuts de mesure, trouvés dans le son.
//
// Recette classique, sans bibliothèque :
// 1. « attaques » : à chaque instant (toutes les ~23 ms), de combien le spectre a monté par rapport à
//    l'instant d'avant (flux spectral) ; les coups de batterie et les notes qui démarrent ressortent ;
// 2. tempo : l'écart entre attaques qui revient le plus souvent (autocorrélation), en préférant
//    les tempos autour de 120 BPM ;
// 3. temps : suivi pas à pas (programmation dynamique) qui colle aux attaques tout en gardant un
//    écart régulier, ce qui suit les petites variations de tempo ;
// 4. débuts de mesure (4 temps) : des 4 positions possibles, celle où les basses (grosse caisse)
//    frappent le plus fort.

import { MIN_SEGMENT_S, segmentDuration, type Segment } from './segments.ts';

export interface MusicBeats {
  /** Tempo en battements par minute. */
  bpm: number;
  /** Instants des temps, en secondes depuis le début du fichier. */
  beats: number[];
  /** Instants des débuts de mesure (un temps sur quatre), en secondes. */
  downbeats: number[];
}

/** Fréquence d'échantillonnage attendue pour l'analyse (le serveur décode la musique à ce rythme). */
export const BEATS_SAMPLE_RATE = 11025;
const FRAME = 1024;
const HOP = 256;
const BPM_MIN = 70;
const BPM_MAX = 180;
const BPM_PREFERRED = 120;

/** FFT en place (radix 2), longueur puissance de 2. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Courbes d'attaques (toutes fréquences, et basses seules) à `sr / HOP` valeurs par seconde. */
export function onsetEnvelopes(samples: Float32Array, sr = BEATS_SAMPLE_RATE): { all: Float64Array; low: Float64Array; rate: number } {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
  const all = new Float64Array(frames);
  const low = new Float64Array(frames);
  const bins = FRAME / 2;
  const lowBins = Math.max(2, Math.round((200 * FRAME) / sr));
  const win = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
  let prev = new Float64Array(bins);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    for (let i = 0; i < FRAME; i++) {
      re[i] = samples[off + i]! * win[i]!;
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float64Array(bins);
    let fluxAll = 0;
    let fluxLow = 0;
    for (let k = 1; k < bins; k++) {
      mag[k] = Math.log1p(1000 * Math.hypot(re[k]!, im[k]!));
      const d = mag[k]! - prev[k]!;
      if (d > 0) {
        fluxAll += d;
        if (k <= lowBins) fluxLow += d;
      }
    }
    all[f] = fluxAll;
    low[f] = fluxLow;
    prev = mag;
  }
  return { all: normalizeOnsets(all, sr / HOP), low: normalizeOnsets(low, sr / HOP), rate: sr / HOP };
}

/** Retire la moyenne locale (≈ 1 s) et garde le positif : seules les attaques comptent. */
function normalizeOnsets(env: Float64Array, rate: number): Float64Array {
  const half = Math.round(rate / 2);
  const out = new Float64Array(env.length);
  let sum = 0;
  let n = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < env.length; i++) {
    while (hi < Math.min(env.length - 1, i + half)) sum += env[++hi]!, n++;
    while (lo < i - half) sum -= env[lo++]!, n--;
    out[i] = Math.max(0, env[i]! - sum / n);
  }
  let max = 0;
  for (const v of out) max = Math.max(max, v);
  if (max > 0) for (let i = 0; i < out.length; i++) out[i]! /= max;
  return out;
}

/** Autocorrélation de l'enveloppe pour un décalage (fractionnaire : interpolation entre deux cases). */
function autocorr(env: Float64Array, lag: number): number {
  const at = (l: number) => {
    let ac = 0;
    for (let i = l; i < env.length; i++) ac += env[i]! * env[i - l]!;
    return env.length > l ? ac / (env.length - l) : 0;
  };
  const l0 = Math.floor(lag);
  const f = lag - l0;
  return f === 0 ? at(l0) : at(l0) * (1 - f) + at(l0 + 1) * f;
}

/**
 * Période (en cases de l'enveloppe) la plus probable, entre BPM_MIN et BPM_MAX. Chaque période est
 * jugée sur elle-même ET ses multiples (2, 3, 4 temps) : un motif syncopé (une note tous les 1,5 temps,
 * fréquent en drum & bass) ne se fait pas passer pour le tempo, car ses multiples tombent à côté des
 * mesures.
 */
function estimatePeriod(env: Float64Array, rate: number): number {
  const minLag = (60 / BPM_MAX) * rate;
  const maxLag = (60 / BPM_MIN) * rate;
  const cache = new Map<number, number>();
  const ac = (lag: number) => {
    const key = Math.round(lag * 4) / 4;
    let v = cache.get(key);
    if (v === undefined) cache.set(key, (v = autocorr(env, key)));
    return v;
  };
  let best = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 0.25) {
    const comb = ac(lag) + ac(2 * lag) + ac(3 * lag) + ac(4 * lag);
    // Préférence très douce pour les tempos courants, pour départager deux candidats proches.
    const bpm = (60 * rate) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / BPM_PREFERRED) / 1.5) ** 2);
    if (comb * w > bestScore) {
      bestScore = comb * w;
      best = lag;
    }
  }
  return best;
}

/** Suivi des temps (programmation dynamique, méthode d'Ellis 2007). */
function trackBeats(env: Float64Array, period: number, tightness = 100): number[] {
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let p = t - hi; p <= t - lo; p++) {
      if (p < 0) continue;
      const v = score[p]! - tightness * Math.log((t - p) / period) ** 2;
      if (arg < 0 || v > best) {
        best = v;
        arg = p;
      }
    }
    score[t] = env[t]! + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // Fin : le meilleur score dans la dernière période.
  let t = n - 1;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i]! > score[t]!) t = i;
  const beats: number[] = [];
  while (t >= 0) {
    beats.push(t);
    t = back[t]!;
  }
  return beats.reverse();
}

/** Tempo, temps et débuts de mesure d'une musique (échantillons mono, -1 à 1). */
export function detectBeats(samples: Float32Array, sr = BEATS_SAMPLE_RATE): MusicBeats {
  const { all, low, rate } = onsetEnvelopes(samples, sr);
  if (all.length < rate * 4) return { bpm: 0, beats: [], downbeats: [] };
  const period = estimatePeriod(all, rate);
  const frames = trackBeats(all, period);
  // Décalage de la fenêtre d'analyse : une case représente le son autour de son milieu.
  const toSec = (f: number) => Math.round(((f * HOP + FRAME / 2) / sr) * 1000) / 1000;
  const beats = frames.map(toSec);

  // Débuts de mesure : la position (sur 4) où les basses frappent le plus fort.
  const strength = [0, 0, 0, 0];
  frames.forEach((f, i) => {
    let m = 0;
    for (let k = Math.max(0, f - 2); k <= Math.min(low.length - 1, f + 2); k++) m = Math.max(m, low[k]!);
    strength[i % 4]! += m;
  });
  const phase = strength.indexOf(Math.max(...strength));
  const downbeats = beats.filter((_, i) => i % 4 === phase);
  return { bpm: Math.round(((60 * rate) / period) * 10) / 10, beats, downbeats };
}

// --- Calage des coupes du montage sur le rythme ---

/** Temps et débuts de mesure dans le temps du montage (les musiques à la suite, fondus compris). */
export interface MontageBeats {
  beats: number[];
  downbeats: number[];
}

/**
 * Place les temps de chaque musique dans le montage. Pendant un fondu enchaîné, on suit l'ancienne
 * musique jusqu'au milieu du fondu, puis la nouvelle.
 */
export function montageBeats(musics: { start: number; duration: number; beats?: MusicBeats }[]): MontageBeats {
  const out: MontageBeats = { beats: [], downbeats: [] };
  musics.forEach((m, j) => {
    if (!m.beats) return;
    const prev = musics[j - 1];
    const next = musics[j + 1];
    const from = prev ? (m.start + Math.min(prev.start + prev.duration, m.start + m.duration)) / 2 : -Infinity;
    const to = next ? (next.start + Math.min(m.start + m.duration, next.start + next.duration)) / 2 : Infinity;
    const place = (list: number[]) => list.map((t) => Math.round((m.start + t) * 1000) / 1000).filter((t) => t >= from && t < to);
    out.beats.push(...place(m.beats.beats));
    out.downbeats.push(...place(m.beats.downbeats));
  });
  return out;
}

export type BeatGrid = 'beat' | 'bar';

export interface SnapResult {
  segments: Segment[];
  /** Coupes calées sur un temps. */
  snapped: number;
  /** Coupes laissées telles quelles (rush trop court, morceau trop court…). */
  skipped: number;
  /** Plus grand déplacement d'une coupe, en secondes. */
  maxShift: number;
}

/** Instant de la grille le plus proche de t (recherche dichotomique dans une liste triée). */
function nearest(list: number[], t: number): number | undefined {
  if (list.length === 0) return undefined;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  const a = list[lo]!;
  const b = list[lo - 1];
  return b !== undefined && t - b < a - t ? b : a;
}

/**
 * Fait tomber les changements de plan sur les temps de la musique en déplaçant les bords des morceaux
 * (au plus d'un demi-temps, ou d'une demi-mesure avec `grid: 'bar'` quand une mesure est assez proche).
 *
 * - Avant le bouche-trou (ou partout s'il n'y en a pas) : on allonge ou raccourcit la FIN du morceau
 *   qui précède la coupe, de gauche à droite.
 * - Après le bouche-trou : on part de la fin de la musique et on remonte, en déplaçant le DÉBUT du
 *   morceau qui suit la coupe ; la fin du montage reste pile sur la fin de la musique.
 * - Le bouche-trou absorbe la différence, ses deux bords tombant sur des temps.
 * Le contenu des morceaux bouge donc de moins d'un temps (ou d'une demi-mesure).
 */
export function snapCutsToBeats(
  segments: Segment[],
  grid: MontageBeats,
  clipDurations: Record<string, number>,
  /** target : durée visée du montage (celle des musiques) ; par défaut, sa durée actuelle. */
  opts: { mode?: BeatGrid; target?: number } = {},
): SnapResult {
  const mode = opts.mode ?? 'bar';
  const beats = grid.beats;
  const segs = segments.map((s) => ({ ...s }));
  const res: SnapResult = { segments: segs, snapped: 0, skipped: 0, maxShift: 0 };
  if (beats.length < 2 || segs.length < 2) return res;
  const beatLen = (beats.at(-1)! - beats[0]!) / (beats.length - 1);
  const round = (v: number) => Math.round(v * 1000) / 1000;

  /** Où mettre une coupe qui tombe à t : début de mesure s'il est assez près, sinon le temps le plus proche. */
  const targetFor = (t: number): number | undefined => {
    const bar = mode === 'bar' ? nearest(grid.downbeats, t) : undefined;
    if (bar !== undefined && Math.abs(bar - t) <= beatLen * 1.5) return bar;
    const b = nearest(beats, t);
    return b !== undefined && Math.abs(b - t) <= beatLen * 0.75 ? b : undefined;
  };
  const len = (s: Segment) => clipDurations[s.clip] ?? s.end;
  const fillerIdx = segs.findIndex((s) => s.filler);
  const forwardUntil = fillerIdx >= 0 ? fillerIdx : segs.length - 1;

  // 1. De gauche à droite jusqu'au bouche-trou : on bouge la fin du morceau avant la coupe.
  let t = 0;
  for (let i = 0; i < forwardUntil; i++) {
    const s = segs[i]!;
    const cut = t + segmentDuration(s);
    const want = targetFor(cut);
    const speed = s.speed ?? 1;
    const end = want === undefined ? s.end : s.end + (want - cut) * speed;
    if (want !== undefined && end <= len(s) && end - s.start >= MIN_SEGMENT_S) {
      s.end = round(end);
      res.snapped++;
      res.maxShift = Math.max(res.maxShift, Math.abs(want - cut));
    } else res.skipped++;
    t += segmentDuration(s);
  }
  if (fillerIdx < 0) return res;

  // 2. De droite à gauche depuis la fin de la musique : on bouge le début du morceau après la coupe.
  let end = opts.target ?? segments.reduce((sum, x) => sum + segmentDuration(x), 0);
  for (let i = segs.length - 1; i > fillerIdx; i--) {
    const s = segs[i]!;
    const cut = end - segmentDuration(s);
    const want = targetFor(cut);
    const speed = s.speed ?? 1;
    const start = want === undefined ? s.start : s.start + (want - cut) * speed;
    if (want !== undefined && start >= 0 && s.end - start >= MIN_SEGMENT_S) {
      s.start = round(start);
      res.snapped++;
      res.maxShift = Math.max(res.maxShift, Math.abs(want - cut));
    } else res.skipped++;
    end -= segmentDuration(s);
  }

  // 3. Le bouche-trou remplit l'espace entre ses deux coupes (sa fin bouge ; son début si le rush manque).
  const f = segs[fillerIdx]!;
  const wanted = (end - t) * (f.speed ?? 1);
  if (wanted >= MIN_SEGMENT_S && wanted <= len(f)) {
    f.end = round(f.start + wanted);
    if (f.end > len(f)) {
      f.start = round(f.start - (f.end - len(f)));
      f.end = round(len(f));
    }
    res.snapped++;
  } else res.skipped++;
  return res;
}

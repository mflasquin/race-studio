// Calage automatique caméra / montre.
//
// Les caméras DJI (Osmo Nano, Action…) enregistrent leur orientation à chaque image, dans une piste
// de données « djmd » (protobuf). On en tire, seconde par seconde :
// - l'agitation de la caméra (vitesse de rotation) : quasi nulle à l'arrêt, forte en courant ;
// - la fréquence des pas (la caméra portée oscille à chaque pas), à comparer à la cadence de la montre.
// Le décalage est cherché en deux temps :
// 1. grossier : on fait glisser la cadence vue par la caméra le long de celle de la montre (tous les
//    rushs ensemble, ils partagent la même horloge) et on garde la meilleure ressemblance ;
// 2. fin : si un rush contient le départ (immobile puis ça court), on cale cet instant pile sur le
//    début de l'activité, comme le bouton « Le départ est ici ».

import type { Track } from './metrics.ts';

/** Images par seconde de travail après réduction (le calcul des pas n'a pas besoin de plus). */
const WORK_HZ = 20;
/** Fenêtre d'analyse des pas (s), centrée sur chaque seconde. */
const STEP_WINDOW_S = 6;
/** Pas de course possibles (pas/min) : en dessous on marche, au-dessus c'est du bruit. */
const CAD_MIN = 140;
const CAD_MAX = 216;
/** Agitation (rad/s) en dessous de laquelle la caméra est considérée immobile. */
const STILL_RAD_S = 0.35;
/** Agitation au-dessus de laquelle on court (caméra portée). */
const MOVING_RAD_S = 0.55;

/**
 * Orientation de la caméra à chaque image (quaternions w, x, y, z à la suite), lue dans la piste
 * « djmd » d'un rush DJI. Vide si la piste ne contient pas d'orientation lisible.
 *
 * Le format n'est pas documenté : on cherche le sous-message fait de quatre nombres à virgule
 * (champs 1 à 4, un zéro peut être omis) dont la norme vaut 1, et on garde le numéro de champ
 * le plus fréquent (une fois par image) parmi ceux qui bougent (une valeur fixe comme 1, 0, 0, 0 ne
 * dit rien).
 */
export function parseDjiAttitude(bytes: Uint8Array): Float32Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byField = new Map<number, number[]>();
  for (let i = 0; i < bytes.length - 2; i++) {
    const tag = bytes[i]!;
    if ((tag & 7) !== 2 || tag >> 3 === 0 || tag >> 3 > 15) continue;
    const len = bytes[i + 1]!;
    if (len < 15 || len > 20 || len % 5 !== 0 || i + 2 + len > bytes.length) continue;
    const q = [0, 0, 0, 0];
    let ok = true;
    for (let j = i + 2; j < i + 2 + len; j += 5) {
      const t = bytes[j]!;
      const f = (t >> 3) - 1;
      if ((t & 7) !== 5 || f < 0 || f > 3) {
        ok = false;
        break;
      }
      q[f] = dv.getFloat32(j + 1, true);
    }
    if (!ok || Math.abs(Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) - 1) > 0.01) continue;
    const list = byField.get(tag >> 3) ?? [];
    list.push(q[0]!, q[1]!, q[2]!, q[3]!);
    byField.set(tag >> 3, list);
    i += 1 + len;
  }
  let best: number[] = [];
  for (const list of byField.values()) {
    if (list.length <= best.length) continue;
    let moves = false;
    for (let k = 4; k < list.length && !moves; k++) moves = Math.abs(list[k]! - list[k % 4]!) > 1e-3;
    if (moves) best = list;
  }
  return Float32Array.from(best);
}

/** Ce que la caméra « a ressenti », seconde par seconde depuis le début du rush. */
export interface ClipMotion {
  /** Agitation moyenne (rad/s) de chaque seconde. */
  energy: number[];
  /** Pas par minute de chaque seconde (NaN : pas de course nette). */
  cadence: number[];
  /** Agitation tous les 1/WORK_HZ s, pour placer le départ finement. */
  fine: number[];
  fineHz: number;
}

/** Vitesse de rotation (rad/s, par axe) entre deux images. */
function rotationRates(q: Float32Array, fps: number): [Float64Array, Float64Array, Float64Array] {
  const n = Math.max(0, q.length / 4 - 1);
  const out: [Float64Array, Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let k = 0; k < n; k++) {
    const aw = q[4 * k]!, ax = q[4 * k + 1]!, ay = q[4 * k + 2]!, az = q[4 * k + 3]!;
    const bw = q[4 * k + 4]!, bx = q[4 * k + 5]!, by = q[4 * k + 6]!, bz = q[4 * k + 7]!;
    // r = conj(a) · b : rotation d'une image à la suivante, dans le repère de la caméra.
    const rw = aw * bw + ax * bx + ay * by + az * bz;
    const s = (rw < 0 ? -2 : 2) * fps;
    out[0][k] = (aw * bx - ax * bw - ay * bz + az * by) * s;
    out[1][k] = (aw * by + ax * bz - ay * bw - az * bx) * s;
    out[2][k] = (aw * bz - ax * by + ay * bx - az * bw) * s;
  }
  return out;
}

/** Moyenne par paquets pour passer de `fps` à WORK_HZ. */
function downsample(src: Float64Array, fps: number): Float64Array {
  const n = Math.floor((src.length / fps) * WORK_HZ);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * fps) / WORK_HZ);
    const z = Math.max(a + 1, Math.floor(((i + 1) * fps) / WORK_HZ));
    let sum = 0;
    for (let k = a; k < z && k < src.length; k++) sum += src[k]!;
    out[i] = sum / (z - a);
  }
  return out;
}

/**
 * Fréquence des pas dans une fenêtre : la fréquence (entre CAD_MIN et CAD_MAX pas/min) où les
 * oscillations de la caméra sont les plus fortes. NaN si le pic ne ressort pas assez.
 */
function stepRate(channels: Float64Array[], from: number, len: number): number {
  let best = 0;
  let bestF = 0;
  let total = 0;
  let count = 0;
  for (let spm = CAD_MIN; spm <= CAD_MAX; spm += 1) {
    const w = (2 * Math.PI * spm) / 60 / WORK_HZ;
    let p = 0;
    for (const ch of channels) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < len; i++) {
        const v = ch[from + i]!;
        re += v * Math.cos(w * i);
        im += v * Math.sin(w * i);
      }
      p += re * re + im * im;
    }
    total += p;
    count++;
    if (p > best) {
      best = p;
      bestF = spm;
    }
  }
  // Un vrai rythme de course ressort nettement au-dessus de la moyenne de la bande.
  return best > 4 * (total / count) ? bestF : Number.NaN;
}

/** Agitation et cadence d'un rush, à partir de son orientation image par image. */
export function clipMotion(quaternions: Float32Array, fps: number): ClipMotion {
  const rates = rotationRates(quaternions, fps).map((c) => downsample(c, fps));
  const n = rates[0]!.length;
  const fine = Array.from({ length: n }, (_, i) => Math.hypot(rates[0]![i]!, rates[1]![i]!, rates[2]![i]!));
  const seconds = Math.floor(n / WORK_HZ);
  const energy: number[] = [];
  const cadence: number[] = [];
  const win = STEP_WINDOW_S * WORK_HZ;
  for (let s = 0; s < seconds; s++) {
    let sum = 0;
    for (let i = s * WORK_HZ; i < (s + 1) * WORK_HZ; i++) sum += fine[i]!;
    const e = sum / WORK_HZ;
    energy.push(e);
    const from = Math.round((s + 0.5) * WORK_HZ - win / 2);
    cadence.push(e >= MOVING_RAD_S && from >= 0 && from + win <= n ? stepRate(rates, from, win) : Number.NaN);
  }
  return { energy, cadence: medianFilter(cadence, 2), fine, fineHz: WORK_HZ };
}

/** Médiane glissante (±half) qui ignore les NaN : enlève les ratés isolés. */
function medianFilter(src: number[], half: number): number[] {
  return src.map((v, i) => {
    if (Number.isNaN(v)) return v;
    const w = src.slice(Math.max(0, i - half), i + half + 1).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    return w[w.length >> 1]!;
  });
}

export interface AutoSyncClip {
  id: string;
  /** Heure caméra du début du rush (UTC, ms). */
  creationMs: number;
  motion: ClipMotion;
}

export interface AutoSyncResult {
  offsetSec: number;
  /** high : cadence et départ concordent ; medium : un seul des deux ; low : à vérifier de près. */
  confidence: 'high' | 'medium' | 'low';
  /** Ressemblance des cadences (corrélation, 0 à 1) au meilleur décalage. */
  match: number;
  /** Secondes de course comparées. */
  compared: number;
  /** Départ repéré dans un rush (immobile puis ça court), s'il y en a un. */
  start?: { clipId: string; atSec: number };
}

const MIN_COMPARED_S = 45;

/** Corrélation des cadences caméra / montre pour un décalage donné. */
function cadenceScore(clips: AutoSyncClip[], track: Track, offsetSec: number): { r: number; n: number } {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, seen = 0;
  for (const c of clips) {
    const base = (c.creationMs - track.startMs) / 1000 + offsetSec;
    const cad = c.motion.cadence;
    for (let s = 0; s < cad.length; s++) {
      const x = cad[s]!;
      if (Number.isNaN(x)) continue;
      seen++;
      const i = Math.round(base + s);
      if (i < 0 || i >= track.length) continue;
      const y = track.cadence[i]!;
      if (Number.isNaN(y) || y < CAD_MIN - 20) continue;
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
    }
  }
  if (n < MIN_COMPARED_S) return { r: Number.NEGATIVE_INFINITY, n };
  const vx = sxx - (sx * sx) / n;
  const vy = syy - (sy * sy) / n;
  // Moyennes proches en plus de formes semblables : une caméra qui voit 175 quand la montre dit 175.
  const meanGap = Math.abs(sx / n - sy / n);
  const r = vx > 0 && vy > 0 ? (sxy - (sx * sy) / n) / Math.sqrt(vx * vy) : 0;
  // Les secondes où la caméra voit courir alors que la montre ne tourne pas (ou est à l'arrêt) comptent
  // contre : sinon un décalage qui ne garde que quelques secondes ressemblerait par hasard.
  const missed = 1 - n / seen;
  return { r: r - meanGap / 40 - missed, n };
}

/**
 * Moment où un rush passe d'immobile à « ça court » : au moins 4 s calmes puis au moins 6 s
 * agitées. Renvoie la position (s) dans le rush, au 1/20 s, la plus proche de `near` si donné.
 */
export function findStartInClip(motion: ClipMotion, near?: number, within = Infinity): number | undefined {
  const e = motion.energy;
  let best: number | undefined;
  for (let s = 4; s + 6 <= e.length; s++) {
    const before = e.slice(s - 4, s);
    const after = e.slice(s, s + 6);
    if (Math.max(...before) > STILL_RAD_S * 1.6 || before.reduce((a, b) => a + b, 0) / 4 > STILL_RAD_S) continue;
    if (after.filter((v) => v >= MOVING_RAD_S).length < 5) continue;
    // Affinage au 1/20 s : premier instant où l'agitation, moyennée sur une demi-seconde, dépasse
    // nettement le calme d'avant (un à-coup isolé ne compte pas).
    const hz = motion.fineHz;
    const half = hz / 2;
    let at = s;
    for (let i = (s - 1) * hz; i < (s + 1) * hz && i + half <= motion.fine.length; i++) {
      let sum = 0;
      for (let k = i; k < i + half; k++) sum += motion.fine[k]!;
      if (sum / half > MOVING_RAD_S) {
        at = i / hz;
        break;
      }
    }
    if (near === undefined) return at;
    if (Math.abs(at - near) > within) continue;
    if (best === undefined || Math.abs(at - near) < Math.abs(best - near)) best = at;
  }
  return best;
}

/** Cherche le décalage caméra → montre (même sens que `sync.offsetSec`). */
export function estimateOffset(clips: AutoSyncClip[], track: Track): AutoSyncResult | undefined {
  const usable = clips.filter((c) => c.motion.energy.length > 0);
  if (usable.length === 0 || track.length < 2) return undefined;

  // 1. Grossier : tous les décalages qui font tomber au moins un rush pendant l'activité.
  const lo = Math.min(...usable.map((c) => (track.startMs - c.creationMs) / 1000 - c.motion.energy.length));
  const hi = Math.max(...usable.map((c) => (track.startMs - c.creationMs) / 1000 + track.length));
  let best = { off: Number.NaN, r: Number.NEGATIVE_INFINITY, n: 0 };
  const scores: { off: number; r: number }[] = [];
  for (let off = Math.floor(lo); off <= Math.ceil(hi); off++) {
    const { r, n } = cadenceScore(usable, track, off);
    scores.push({ off, r });
    if (r > best.r) best = { off, r, n };
  }

  // Le pic doit ressortir : les autres sommets (à plus de 20 s, pas les flancs du même pic) nettement plus bas.
  let rival = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < scores.length; i++) {
    const { off, r } = scores[i]!;
    if (Math.abs(off - best.off) <= 20 || r <= rival) continue;
    let peak = true;
    for (let k = Math.max(0, i - 5); k <= Math.min(scores.length - 1, i + 5) && peak; k++) peak = scores[k]!.r <= r;
    if (peak) rival = r;
  }
  const cadenceOk = Number.isFinite(best.r) && best.r > 0.3 && best.r - rival > 0.1;

  // 2. Fin : un départ dans un rush, près de l'endroit où le grossier place le début de l'activité.
  const guess = Number.isFinite(best.r) ? best.off : undefined;
  let start: AutoSyncResult['start'];
  for (const c of usable) {
    const near = guess === undefined ? undefined : (track.startMs - c.creationMs) / 1000 - guess;
    if (near !== undefined && (near < -10 || near > c.motion.energy.length + 10)) continue;
    const at = findStartInClip(c.motion, near, guess === undefined ? Infinity : 20);
    if (at !== undefined) {
      start = { clipId: c.id, atSec: Math.round(at * 100) / 100 };
      break;
    }
  }

  if (start) {
    const c = usable.find((x) => x.id === start.clipId)!;
    const offsetSec = Math.round(((track.startMs - c.creationMs) / 1000 - start.atSec) * 100) / 100;
    return { offsetSec, confidence: cadenceOk ? 'high' : 'medium', match: Math.max(0, best.r), compared: best.n, start };
  }
  if (!Number.isFinite(best.r)) return undefined;
  return { offsetSec: best.off, confidence: cadenceOk ? 'medium' : 'low', match: Math.max(0, best.r), compared: best.n };
}

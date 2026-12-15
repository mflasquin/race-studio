// Fichiers à joindre soi-même à l'activité Strava (aucune connexion au compte Strava) :
// - une image récapitulative (photo de la course + parcours + chiffres), dessinée par draw.ts ;
// - une vidéo courte tirée du montage : Strava coupe les vidéos après 30 s.

import type { Track } from './metrics.ts';
import { newSegmentId, segmentDuration, segmentSpan, type Segment } from './segments.ts';

/** Durée maximale d'une vidéo sur Strava (au-delà, Strava garde les 30 premières secondes). */
export const STRAVA_VIDEO_MAX_S = 30;
/** Un peu de marge sous la limite, pour ne jamais perdre la fin (passage de l'arche). */
export const STRAVA_VIDEO_S = 29.5;

/** Les chiffres de la course pour l'image récapitulative. */
export interface RaceSummary {
  /** Temps écoulé (s). */
  elapsedSec: number;
  distanceM: number;
  /** Allure moyenne (s/km), undefined si la distance est trop courte. */
  paceSecPerKm?: number;
  dPlusM?: number;
  hrAvg?: number;
  hrMax?: number;
}

export function raceSummary(track: Track): RaceSummary {
  const elapsedSec = Math.max(0, track.length - 1);
  const distanceM = track.totalDistanceM;
  let sum = 0;
  let n = 0;
  let max = 0;
  for (const v of track.hr) {
    if (Number.isNaN(v)) continue;
    sum += v;
    n++;
    max = Math.max(max, v);
  }
  return {
    elapsedSec,
    distanceM,
    paceSecPerKm: distanceM >= 100 ? elapsedSec / (distanceM / 1000) : undefined,
    dPlusM: track.hasAlt ? Math.round(track.dPlus[track.length - 1]!) : undefined,
    hrAvg: n ? Math.round(sum / n) : undefined,
    hrMax: n ? Math.round(max) : undefined,
  };
}

/** Garde `d` secondes de montage d'un morceau, à partir de `from` (0 = début, 1 = fin, 0.5 = milieu). */
function trimmed(s: Segment, d: number, from: number): Segment {
  const speed = s.speed ?? 1;
  const span = Math.min(segmentSpan(s), d * speed);
  const start = s.start + (segmentSpan(s) - span) * from;
  const { filler: _filler, ...rest } = s;
  return { ...rest, id: newSegmentId(), start: Math.round(start * 1000) / 1000, end: Math.round((start + span) * 1000) / 1000 };
}

/**
 * Montage court pour Strava, tiré du montage complet : le début du premier morceau (le départ),
 * quelques morceaux pris à intervalles réguliers (leur milieu), et la fin du dernier (l'arrivée),
 * pour `target` secondes au total. Ordre du montage conservé.
 */
export function stravaHighlight(segments: Segment[], target = STRAVA_VIDEO_S): Segment[] {
  const segs = segments.filter((s) => segmentDuration(s) > 0.2);
  if (segs.length === 0) return [];
  const total = segs.reduce((a, s) => a + segmentDuration(s), 0);
  if (total <= target) return segs.map((s) => ({ ...s, id: newSegmentId() }));
  if (segs.length === 1) return [trimmed(segs[0]!, target, 0)];

  const first = segs[0]!;
  const last = segs.at(-1)!;
  const firstD = Math.min(segmentDuration(first), 5);
  const lastD = Math.min(segmentDuration(last), 6);
  const middle = segs.slice(1, -1);
  const PER = 3.5;
  const room = Math.max(0, target - firstD - lastD);
  const count = Math.min(middle.length, Math.floor(room / PER));
  // Morceaux du milieu répartis régulièrement (les bouche-trous seulement s'il n'y a rien d'autre).
  const pool = middle.filter((s) => !s.filler).length >= count ? middle.filter((s) => !s.filler) : middle;
  const picked: Segment[] = [];
  for (let k = 0; k < count; k++) picked.push(pool[Math.floor(((k + 0.5) * pool.length) / count)]!);

  // Durée de chaque morceau du milieu : la place restante partagée, sans dépasser leur longueur.
  const out: Segment[] = [trimmed(first, firstD, 0)];
  let left = room;
  picked.forEach((s, i) => {
    const d = Math.min(segmentDuration(s), left / (count - i));
    left -= d;
    out.push(trimmed(s, d, 0.5));
  });
  // Ce qui reste (morceaux trop courts) va à l'arrivée si elle est assez longue, sinon au départ.
  const endD = Math.min(segmentDuration(last), lastD + left);
  left -= endD - lastD;
  out.push(trimmed(last, endD, 1));
  if (left > 0.05) out[0] = trimmed(first, Math.min(segmentDuration(first), firstD + left), 0);
  return out;
}

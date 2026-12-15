// Proposition d'extraits par Claude : ce qu'on lui donne à lire (résumé de la course, règles)
// et la vérification de sa réponse. Le lancement de Claude se fait côté serveur.

import type { Track } from './metrics.ts';
import { formatElapsed, formatPace } from './metrics.ts';
import type { ClipInfo } from './project.ts';
import { clipTimeToUtc } from './sync.ts';
import {
  adjustToDuration,
  newSegmentId,
  normalizeSegments,
  segmentDuration,
  sortChronological,
  totalDuration,
  type Segment,
} from './segments.ts';

/** Intervalle entre deux images des planches (secondes). */
export const SHEET_INTERVAL_S = 5;
/** Images par planche : 4 colonnes × 5 lignes. */
export const SHEET_COLS = 4;
export const SHEET_ROWS = 5;

/** Montée retenue dans le résumé à partir de ce gain (mètres). */
const CLIMB_MIN_M = 5;

/** Une montée de la course (temps de course en secondes). */
export interface Climb {
  from: number;
  to: number;
  gain: number;
  kmFrom: number;
  kmTo: number;
}

/** Montées : l'altitude lissée monte d'au moins CLIMB_MIN_M sans redescendre de plus de 2 m. */
export function findClimbs(track: Track): Climb[] {
  if (!track.hasAlt) return [];
  const out: Climb[] = [];
  const first = track.alt.findIndex((a) => !Number.isNaN(a));
  if (first < 0) return [];
  let low = first;
  let high = first;
  for (let i = first + 1; i < track.length; i++) {
    const a = track.alt[i]!;
    if (Number.isNaN(a)) continue;
    if (a > track.alt[high]!) high = i;
    else if (a < track.alt[high]! - 2) {
      // On redescend : la montée low → high est finie.
      if (track.alt[high]! - track.alt[low]! >= CLIMB_MIN_M) out.push(climb(track, low, high));
      low = i;
      high = i;
    }
    if (a <= track.alt[low]!) {
      low = i;
      if (high < low) high = i;
    }
  }
  if (track.alt[high]! - track.alt[low]! >= CLIMB_MIN_M && high > low) out.push(climb(track, low, high));
  return out;
}

function climb(track: Track, from: number, to: number): Climb {
  return { from, to, gain: track.alt[to]! - track.alt[from]!, kmFrom: track.dist[from]! / 1000, kmTo: track.dist[to]! / 1000 };
}

const km = (m: number) => (m / 1000).toFixed(2).replace('.', ',');
const mmss = (s: number) => {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** Temps de course (secondes depuis le départ) d'un instant d'un rush, ou undefined sans calage. */
export function raceTimeAt(clip: ClipInfo, atSec: number, offsetSec: number, track: Track): number | undefined {
  if (clip.creationMs === undefined) return undefined;
  return (clipTimeToUtc(clip.creationMs, atSec, offsetSec) - track.startMs) / 1000;
}

/** Texte court décrivant un instant de la course (pour les planches). */
export function raceMoment(track: Track | undefined, race: number | undefined): string {
  if (!track || race === undefined) return '';
  if (race < 0) return `départ dans ${mmss(-race)}`;
  if (race > track.length - 1) return `arrivée il y a ${mmss(race - (track.length - 1))}`;
  const i = Math.floor(race);
  const hr = track.hr[i]!;
  return [`course ${formatElapsed(race)}`, `km ${km(track.dist[i]!)}`, Number.isNaN(hr) ? '' : `${Math.round(hr)} bpm`]
    .filter(Boolean)
    .join(' · ');
}

export interface SummaryInput {
  name: string;
  clips: ClipInfo[];
  offsetSec: number;
  track?: Track;
  /** Rushs dont l'image (une fois tournée) est verticale : ils seront recadrés pour un format paysage. */
  vertical?: string[];
  /** Fichiers de planches par rush, dans l'ordre. */
  sheets: Record<string, { file: string; from: number; to: number }[]>;
}

/** Résumé de la course et des rushs, au format Markdown, que Claude lit avant les planches. */
export function buildRaceSummary(input: SummaryInput): string {
  const { track, clips, offsetSec } = input;
  const lines: string[] = [`# ${input.name}`, ''];
  if (track) {
    const end = track.length - 1;
    lines.push(
      '## Course (montre)',
      '',
      `- Départ : ${new Date(track.startMs).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })} (heure de Paris)`,
      `- Durée : ${formatElapsed(end)} · distance : ${km(track.totalDistanceM)} km · D+ : ${Math.round(track.dPlus[end] ?? 0)} m`,
    );
    if (track.hasAlt) lines.push(`- Altitude : ${Math.round(track.altMin)} à ${Math.round(track.altMax)} m`);
    lines.push('', '### Passages au kilomètre', '', '| km | temps de course | allure du km |', '|---|---|---|');
    let prev = 0;
    for (let k = 1; k * 1000 <= track.totalDistanceM; k++) {
      const i = track.dist.findIndex((d) => d >= k * 1000);
      if (i < 0) break;
      lines.push(`| ${k} | ${formatElapsed(i)} | ${formatPace(i - prev)}/km |`);
      prev = i;
    }
    const climbs = findClimbs(track);
    if (climbs.length) {
      lines.push('', '### Montées', '', '| n° | de (temps de course) | à | gain | km |', '|---|---|---|---|---|');
      climbs.forEach((c, n) =>
        lines.push(`| ${n + 1} | ${formatElapsed(c.from)} | ${formatElapsed(c.to)} | +${Math.round(c.gain)} m | ${km(c.kmFrom * 1000)} → ${km(c.kmTo * 1000)} |`),
      );
    }
    lines.push('');
  } else {
    lines.push('Pas de fichier .fit : pas de données de course.', '');
  }

  lines.push('## Rushs', '', 'Temps dans le rush en secondes (c\'est ce qu\'il faut donner pour `start` et `end`).', '');
  for (const c of clips) {
    lines.push(`### ${c.id}`, '', `- Durée : ${c.duration.toFixed(1)} s (${mmss(c.duration)})`);
    if (input.vertical?.includes(c.id)) lines.push('- Image verticale : sera recadrée pour la vidéo en paysage (à utiliser avec modération).');
    if (track) {
      const a = raceTimeAt(c, 0, offsetSec, track);
      const b = raceTimeAt(c, c.duration, offsetSec, track);
      if (a !== undefined && b !== undefined) {
        lines.push(`- Couvre : ${raceMoment(track, a) || '?'} → ${raceMoment(track, b) || '?'}`);
        const end = track.length - 1;
        if (a <= 0 && b >= 0) lines.push(`- **Départ de la course à ${(-a).toFixed(1)} s dans ce rush**`);
        if (a <= end && b >= end) lines.push(`- **Arrivée (fin de la montre) à ${(end - a).toFixed(1)} s dans ce rush**`);
        for (const [n, cl] of findClimbs(track).entries()) {
          if (cl.to < a || cl.from > b) continue;
          lines.push(`- Montée n° ${n + 1} : de ${Math.max(0, cl.from - a).toFixed(0)} s à ${Math.min(c.duration, cl.to - a).toFixed(0)} s dans ce rush`);
        }
      }
    }
    const sheets = input.sheets[c.id] ?? [];
    if (sheets.length) {
      lines.push(`- Planches : ${sheets.map((s) => `\`${s.file}\` (${mmss(s.from)}–${mmss(s.to)})`).join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export interface PromptInput {
  /** Durée visée du montage (durée des musiques), 0 si pas de musique. */
  target: number;
  chronoLock: boolean;
  /** Consigne libre de l'utilisateur. */
  instruction?: string;
  /** Montage actuel, s'il y en a un (pour s'en inspirer ou le reprendre). */
  current?: Segment[];
  /** Nombre de planches à regarder. */
  sheetCount?: number;
}

/** Consigne donnée à Claude. Les fichiers (résumé, planches) sont dans son dossier de travail. */
export function buildProposePrompt(input: PromptInput): string {
  const t = input.target;
  const parts = [
    'Tu montes la vidéo d\'une course à pied (filmée par un coureur ou un spectateur) avec les données de la montre en surimpression.',
    'Lis d\'abord `resume.md` (la course, les rushs, où sont le départ, les montées et l\'arrivée), puis regarde les planches d\'images (`planches/*.jpg`) :',
    `chaque planche montre une image toutes les ${SHEET_INTERVAL_S} s d'un rush, avec son temps dans le rush et le moment de la course.`,
    input.sheetCount
      ? `Il y a ${input.sheetCount} planches : ouvre-les TOUTES, une par une, avant de choisir (sinon tu rates des moments, des images floues ou l'arche d'arrivée).`
      : '',
    '',
    'Propose la liste des morceaux du montage. Règles :',
    t > 0
      ? `- Durée totale visée : ${t.toFixed(1)} s (la durée de la musique). Vise à ±10 s près : un morceau « bouche-trou » sera ajusté pour tomber pile, et les changements de plan seront ensuite calés automatiquement sur les temps de la musique (pas besoin de viser au dixième).`
      : '- Pas de musique choisie : vise un montage d\'environ 2 à 3 minutes.',
    input.chronoLock
      ? '- Respecte la chronologie : les morceaux dans l\'ordre des rushs, puis du temps dans le rush.'
      : '- L\'ordre est libre, mais garde la chronologie sauf bonne raison.',
    '- Commence 2-3 s avant le départ de la course pour voir le départ.',
    '- Garde le passage sous l\'arche d\'arrivée.',
    '- Ne montre pas deux fois la même montée ; varie les moments (départ, montées, passages devant le public, dépassements, arrivée).',
    '- Peu de morceaux pris dans des rushs verticaux (ils sont recadrés), sauf pour un moment important comme l\'arrivée.',
    '- Des morceaux de 3 à 12 s en général ; évite les images floues, le sol, le ciel, les moments où la caméra bouge trop.',
    '- Les temps `start` et `end` sont en secondes dans le rush (pas dans la course), avec `start` < `end` ≤ durée du rush.',
    '- Marque un seul morceau `filler: true` (bouche-trou) : un passage long et calme qui peut être raccourci ou allongé.',
    '- Donne un `label` court en français à chaque morceau (« départ », « montée du bois », « arche »…).',
    '- Dans `comment`, explique en 2-4 phrases simples tes choix, et ce que l\'utilisateur devrait vérifier.',
  ];
  if (input.current?.length) {
    parts.push(
      '',
      'Montage actuel de l\'utilisateur (tu peux t\'en inspirer, ou le reprendre si la consigne le demande) :',
      '```json',
      JSON.stringify(input.current.map(({ clip, start, end, label }) => ({ clip, start, end, label }))),
      '```',
    );
  }
  if (input.instruction?.trim()) parts.push('', `Consigne de l'utilisateur : ${input.instruction.trim()}`);
  return parts.join('\n');
}

/** Forme imposée à la réponse de Claude. */
export function proposalSchema(clipIds: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      segments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            clip: { type: 'string', enum: clipIds },
            start: { type: 'number' },
            end: { type: 'number' },
            label: { type: 'string' },
            filler: { type: 'boolean' },
          },
          required: ['clip', 'start', 'end', 'label'],
        },
      },
      comment: { type: 'string' },
    },
    required: ['segments', 'comment'],
  };
}

export interface Proposal {
  segments: Segment[];
  comment: string;
  /** Ce que la vérification a dû corriger ou n'a pas pu faire. */
  warnings: string[];
}

/**
 * Vérifie la réponse de Claude : morceaux valides et bornés, chronologie, un seul bouche-trou,
 * puis ajustement pour tomber pile sur la durée de la musique.
 */
export function finalizeProposal(
  raw: unknown,
  clips: ClipInfo[],
  opts: { target: number; chronoLock: boolean },
): Proposal {
  const r = (raw ?? {}) as { segments?: unknown; comment?: unknown };
  const warnings: string[] = [];
  const durations = Object.fromEntries(clips.map((c) => [c.id, c.duration]));
  const given = Array.isArray(r.segments) ? r.segments.length : 0;
  // Les identifiants viennent du logiciel, jamais de Claude.
  const list = Array.isArray(r.segments) ? (r.segments as object[]).map((s) => ({ ...s, id: newSegmentId() })) : [];
  let segments = normalizeSegments(list, durations);
  if (segments.length < given) warnings.push(`${given - segments.length} morceau(x) invalide(s) écarté(s).`);
  if (segments.length === 0) return { segments, comment: String(r.comment ?? ''), warnings: [...warnings, 'Aucun morceau utilisable.'] };
  if (opts.chronoLock) segments = sortChronological(segments, clips.map((c) => c.id));

  const fillers = segments.filter((s) => s.filler);
  if (fillers.length !== 1) {
    // Un seul bouche-trou : le plus long morceau proposé, à défaut.
    const keep = fillers.length > 1 ? fillers.reduce((a, b) => (segmentDuration(b) > segmentDuration(a) ? b : a)) : undefined;
    const pick = keep ?? segments.reduce((a, b) => (segmentDuration(b) > segmentDuration(a) ? b : a));
    segments = segments.map((s) => {
      const { filler: _f, ...rest } = s;
      return s.id === pick.id ? { ...rest, filler: true } : rest;
    });
  }

  if (opts.target > 0) {
    const adj = adjustToDuration(segments, opts.target, durations);
    if (adj.ok) segments = adj.segments;
    else warnings.push(`Durée non ajustée (${totalDuration(segments).toFixed(1)} s pour ${opts.target.toFixed(1)} s visées) : ${adj.reason}`);
  }
  return { segments, comment: String(r.comment ?? '').trim(), warnings };
}

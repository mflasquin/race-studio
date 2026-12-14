// Son du montage : une seule recette ffmpeg, pour l'aperçu comme pour l'export.
// - son original : les morceaux à la suite, volume de chaque morceau, niveau égalisé (loudnorm) ;
// - musiques : à la suite avec fondu enchaîné, fondu d'entrée et de sortie, baissées pendant certains morceaux ;
// - mélange 70 % musique / 30 % son original par défaut, puis limiteur.

import { musicPlan } from './music.ts';
import { montageStarts, segmentDuration, segmentSpan, type Segment } from './segments.ts';
import { atempoChain } from './adjust.ts';

export interface MixSettings {
  /** Volume de la musique (0–1). */
  music: number;
  /** Volume du son original (0–1). */
  original: number;
  /** Égaliser le niveau du son des rushs (loudnorm). */
  normalize: boolean;
}

/** Mix par défaut : 70 % musique / 30 % son original, son des rushs égalisé. */
export const DEFAULT_MIX: MixSettings = { music: 0.7, original: 0.3, normalize: true };

export const LOUDNORM = 'loudnorm=I=-24:TP=-4:LRA=11';
export const MUSIC_FADE_IN_S = 0.5;
export const MUSIC_FADE_OUT_S = 3;
/** Musique « baissée » pendant un morceau : multipliée par ce facteur. */
export const DUCK_LEVEL = 0.25;
/** Durée de la descente et de la remontée de la musique autour d'un morceau. */
export const DUCK_RAMP_S = 0.4;
export const LIMIT = 0.95;
/** Petit fondu à chaque coupe du son original, pour éviter les « clics ». */
const CUT_FADE_S = 0.015;
const RATE = 48000;

export function resolveMix(mix: Partial<MixSettings> | undefined): MixSettings {
  const vol = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
  return {
    music: vol(mix?.music, DEFAULT_MIX.music),
    original: vol(mix?.original, DEFAULT_MIX.original),
    normalize: mix?.normalize !== false,
  };
}

/** Volume du son original d'un morceau (1 = normal, 0 = coupé, jusqu'à 2). */
export function segmentVolume(s: Segment): number {
  return s.volume ?? 1;
}

export interface MixSource {
  segments: Segment[];
  /** Fichier à lire pour chaque rush (copie d'aperçu ou original), et s'il a du son. */
  clips: Record<string, { path: string; hasAudio: boolean }>;
  musics: { path: string; duration: number; volume: number }[];
  mix: MixSettings;
  /** Numéro de la première entrée ffmpeg (quand l'image en utilise déjà). */
  firstInput?: number;
}

export interface MixGraph {
  /** Arguments d'entrée de ffmpeg (-ss/-t/-i…). */
  inputs: string[];
  filter: string;
  /** Étiquette de la sortie du filtre. */
  out: string;
  duration: number;
}

const n3 = (v: number) => (Math.round(v * 1000) / 1000).toString();

/** Construit les entrées et le filtre ffmpeg du son du montage. */
export function buildMixGraph(src: MixSource): MixGraph | undefined {
  const segs = src.segments.filter((s) => src.clips[s.clip] && segmentDuration(s) > 0);
  if (segs.length === 0) return undefined;
  const total = segs.reduce((a, s) => a + segmentDuration(s), 0);
  const inputs: string[] = [];
  const chains: string[] = [];
  let k = src.firstInput ?? 0;
  const fmt = `aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;

  // Son original : chaque morceau lu à sa place dans son rush, ajusté pile à sa durée.
  segs.forEach((s, i) => {
    const d = segmentDuration(s);
    const c = src.clips[s.clip]!;
    const vol = segmentVolume(s);
    if (c.hasAudio && vol > 0) {
      const span = segmentSpan(s);
      // Ralenti / accéléré : le son suit (atempo garde la hauteur des voix).
      const tempo = atempoChain(s.speed ?? 1).map((f) => `${f},`).join('');
      inputs.push('-ss', n3(s.start), '-t', n3(span + 0.5), '-i', c.path);
      chains.push(
        `[${k}:a:0]${fmt},apad,atrim=0:${n3(span)},asetpts=N/SR/TB,${tempo}${tempo ? `apad,atrim=0:${n3(d)},asetpts=N/SR/TB,` : ''}` +
          `afade=t=in:d=${CUT_FADE_S},afade=t=out:st=${n3(Math.max(0, d - CUT_FADE_S))}:d=${CUT_FADE_S},volume=${n3(vol)}[o${i}]`,
      );
      k++;
    } else {
      chains.push(`anullsrc=r=${RATE}:cl=stereo,atrim=0:${n3(d)},asetpts=N/SR/TB[o${i}]`);
    }
  });
  const orig = segs.map((_, i) => `[o${i}]`).join('');
  chains.push(
    `${orig}concat=n=${segs.length}:v=0:a=1${src.mix.normalize ? `,${LOUDNORM},${fmt}` : ''},volume=${n3(src.mix.original)}[orig]`,
  );

  if (src.musics.length === 0) {
    chains.push(`[orig]alimiter=limit=${LIMIT}:level=false[mix]`);
    return { inputs, filter: chains.join(';'), out: 'mix', duration: total };
  }

  // Musiques à la suite, fondu enchaîné (même calcul que le compteur du montage).
  const plan = musicPlan(src.musics.map((m) => m.duration));
  src.musics.forEach((m, j) => {
    inputs.push('-i', m.path);
    chains.push(`[${k}:a:0]${fmt},volume=${n3(m.volume)}[m${j}]`);
    k++;
  });
  let cur = '[m0]';
  for (let j = 1; j < src.musics.length; j++) {
    const overlap = plan.starts[j - 1]! + src.musics[j - 1]!.duration - plan.starts[j]!;
    const label = `[mx${j}]`;
    chains.push(overlap > 0.01 ? `${cur}[m${j}]acrossfade=d=${n3(overlap)}:c1=tri:c2=tri${label}` : `${cur}[m${j}]concat=n=2:v=0:a=1${label}`);
    cur = label;
  }
  // Coupée à la fin du montage (silence si elle est plus courte), fondus d'entrée et de sortie.
  const end = Math.min(total, plan.total);
  const fadeOut = Math.min(MUSIC_FADE_OUT_S, end / 2);
  let music = `${cur}apad,atrim=0:${n3(total)},asetpts=N/SR/TB,afade=t=in:d=${MUSIC_FADE_IN_S},afade=t=out:st=${n3(end - fadeOut)}:d=${n3(fadeOut)}`;
  // Musique baissée pendant certains morceaux, avec une descente et une remontée douces.
  const starts = montageStarts(segs);
  segs.forEach((s, i) => {
    if (!s.duck) return;
    const a = starts[i]!;
    const b = a + segmentDuration(s);
    const r = DUCK_RAMP_S;
    music += `,volume='1-${n3(1 - DUCK_LEVEL)}*clip((t-(${n3(a - r)}))/${r},0,1)*clip(((${n3(b + r)})-t)/${r},0,1)':eval=frame`;
  });
  chains.push(`${music},volume=${n3(src.mix.music)}[mus]`);
  chains.push(`[orig][mus]amix=inputs=2:normalize=0:duration=first,alimiter=limit=${LIMIT}:level=false[mix]`);
  return { inputs, filter: chains.join(';'), out: 'mix', duration: total };
}

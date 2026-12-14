// Extraits du montage : des morceaux de rushs, mis bout à bout dans l'ordre de la liste.
// Format volontairement simple et lisible : Claude pourra modifier cette liste dans race-studio.json.

export interface Segment {
  id: string;
  /** Identifiant du rush (voir Project.clips). */
  clip: string;
  /** Début et fin dans le rush, en secondes. */
  start: number;
  end: number;
  /** Description libre (« départ », « montée du bois »…). */
  label?: string;
  /**
   * Extrait « bouche-trou » : le bouton « Ajuster » allonge ou raccourcit sa fin
   * pour que le montage tombe pile sur la durée de la musique.
   */
  filler?: boolean;
  /** Volume du son original de ce morceau : 1 = normal (absent), 0 = coupé, jusqu'à 2. */
  volume?: number;
  /** Baisser la musique pendant ce morceau (pour entendre le son original). */
  duck?: boolean;
  /** Centre du cadrage quand le rush est rogné pour le format (0–1 ; 0,5 = centré). */
  frame?: { x?: number; y?: number };
  /** Vitesse : 1 = normale (absent), 0,5 = ralenti, 2 = accéléré (de 0,25 à 4). */
  speed?: number;
}

/** Durée minimale d'un extrait (en dessous, ce n'est plus lisible). */
export const MIN_SEGMENT_S = 0.5;

/** Durée du morceau dans le montage (sa longueur dans le rush divisée par sa vitesse). */
export function segmentDuration(s: Segment): number {
  return Math.max(0, s.end - s.start) / (s.speed ?? 1);
}

/** Longueur du morceau dans son rush, en secondes. */
export function segmentSpan(s: Segment): number {
  return Math.max(0, s.end - s.start);
}

export function totalDuration(segments: Segment[]): number {
  return segments.reduce((sum, s) => sum + segmentDuration(s), 0);
}

let counter = 0;
export function newSegmentId(): string {
  counter = (counter + 1) % 1e6;
  return `s${Date.now().toString(36)}${counter.toString(36)}`;
}

/** Ordre chronologique : ordre des rushs, puis début dans le rush. */
export function sortChronological(segments: Segment[], clipOrder: string[]): Segment[] {
  const rank = (id: string) => {
    const i = clipOrder.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...segments].sort((a, b) => rank(a.clip) - rank(b.clip) || a.start - b.start);
}

export function isChronological(segments: Segment[], clipOrder: string[]): boolean {
  const sorted = sortChronological(segments, clipOrder);
  return sorted.every((s, i) => s.id === segments[i]!.id);
}

/** Paires d'extraits qui montrent le même moment (même rush, plages qui se chevauchent). */
export function overlappingIds(segments: Segment[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i]!;
      const b = segments[j]!;
      if (a.clip === b.clip && a.start < b.end - 1e-3 && b.start < a.end - 1e-3) {
        out.add(a.id);
        out.add(b.id);
      }
    }
  }
  return out;
}

/** Coupe un extrait en deux à l'instant donné (dans le rush). Renvoie undefined si trop près d'un bord. */
export function splitSegment(segments: Segment[], id: string, at: number): Segment[] | undefined {
  const i = segments.findIndex((s) => s.id === id);
  const s = segments[i];
  if (!s || at - s.start < MIN_SEGMENT_S || s.end - at < MIN_SEGMENT_S) return undefined;
  const first: Segment = { ...s, end: at, filler: s.filler };
  const second: Segment = { ...s, id: newSegmentId(), start: at, filler: false };
  if (s.label) second.label = `${s.label} (suite)`;
  return [...segments.slice(0, i), first, second, ...segments.slice(i + 1)];
}

export type AdjustResult = { ok: true; segments: Segment[]; delta: number } | { ok: false; reason: string };

/**
 * Allonge ou raccourcit l'extrait bouche-trou pour que le montage dure exactement `target` secondes.
 * La fin bouge ; si le rush est trop court, le début recule aussi.
 */
export function adjustToDuration(segments: Segment[], target: number, clipDurations: Record<string, number>): AdjustResult {
  const fillers = segments.filter((s) => s.filler);
  if (fillers.length === 0) return { ok: false, reason: 'Coche « bouche-trou » sur un extrait pour pouvoir ajuster.' };
  if (fillers.length > 1) return { ok: false, reason: 'Un seul extrait doit être marqué « bouche-trou ».' };
  const f = fillers[0]!;
  const delta = target - totalDuration(segments);
  // Durée voulue dans le montage, convertie en longueur dans le rush selon la vitesse du morceau.
  const wanted = (segmentDuration(f) + delta) * (f.speed ?? 1);
  if (wanted < MIN_SEGMENT_S) {
    return { ok: false, reason: `Le montage dépasse la musique de ${(-delta).toFixed(1)} s : même raccourci au minimum, le bouche-trou ne suffit pas.` };
  }
  const clipLen = clipDurations[f.clip] ?? f.end;
  if (wanted > clipLen) {
    return { ok: false, reason: `Il manque ${(wanted - clipLen).toFixed(1)} s : le rush du bouche-trou est trop court.` };
  }
  let start = f.start;
  let end = f.start + wanted;
  if (end > clipLen) {
    start -= end - clipLen;
    end = clipLen;
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ok: true,
    delta,
    segments: segments.map((s) => (s.id === f.id ? { ...s, start: round(start), end: round(end) } : s)),
  };
}

/** Copie d'un extrait, placée juste après l'original (la copie n'est jamais bouche-trou). */
export function duplicateSegment(segments: Segment[], id: string): { segments: Segment[]; id: string } | undefined {
  const i = segments.findIndex((s) => s.id === id);
  const s = segments[i];
  if (!s) return undefined;
  const copy: Segment = { ...s, id: newSegmentId() };
  delete copy.filler;
  return { segments: [...segments.slice(0, i + 1), copy, ...segments.slice(i + 1)], id: copy.id };
}

/** Déplace un extrait dans la liste (de la place `from` à la place `to`). */
export function moveSegment(segments: Segment[], from: number, to: number): Segment[] {
  const next = [...segments];
  const [s] = next.splice(from, 1);
  if (!s) return segments;
  next.splice(Math.max(0, Math.min(next.length, to)), 0, s);
  return next;
}

/** Position d'un instant du montage : quel extrait, et où dans le rush. */
export function locateInMontage(segments: Segment[], t: number): { index: number; clipTime: number } | undefined {
  let acc = 0;
  for (let i = 0; i < segments.length; i++) {
    const d = segmentDuration(segments[i]!);
    if (t < acc + d || i === segments.length - 1) {
      const s = segments[i]!;
      return { index: i, clipTime: s.start + Math.min(d, Math.max(0, t - acc)) * (s.speed ?? 1) };
    }
    acc += d;
  }
  return undefined;
}

/** Début de chaque extrait dans le montage. */
export function montageStarts(segments: Segment[]): number[] {
  let acc = 0;
  return segments.map((s) => {
    const v = acc;
    acc += segmentDuration(s);
    return v;
  });
}

/** Vérifie la liste lue sur disque (ou écrite par Claude) : extraits valides et bornés à leur rush. */
export function normalizeSegments(raw: unknown, clipDurations: Record<string, number> | undefined): Segment[] {
  if (!Array.isArray(raw)) return [];
  const out: Segment[] = [];
  const seen = new Set<string>();
  for (const r of raw as Partial<Segment>[]) {
    if (!r || typeof r.clip !== 'string') continue;
    let start = Number(r.start);
    let end = Number(r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const len = clipDurations?.[r.clip];
    if (clipDurations && len === undefined) continue;
    start = Math.max(0, start);
    if (len !== undefined) end = Math.min(len, end);
    if (end - start < MIN_SEGMENT_S / 2) continue;
    let id = typeof r.id === 'string' && r.id ? r.id : newSegmentId();
    if (seen.has(id)) id = newSegmentId();
    seen.add(id);
    const s: Segment = { id, clip: r.clip, start, end };
    if (typeof r.label === 'string' && r.label.trim()) s.label = r.label.trim();
    if (r.filler === true) s.filler = true;
    const vol = Number(r.volume);
    if (r.volume !== undefined && Number.isFinite(vol) && vol !== 1) s.volume = Math.min(2, Math.max(0, Math.round(vol * 100) / 100));
    if (r.duck === true) s.duck = true;
    if (r.frame && typeof r.frame === 'object') {
      const f: { x?: number; y?: number } = {};
      for (const k of ['x', 'y'] as const) {
        const v = Number(r.frame[k]);
        if (r.frame[k] !== undefined && Number.isFinite(v) && Math.abs(v - 0.5) > 0.001) f[k] = Math.min(1, Math.max(0, Math.round(v * 1000) / 1000));
      }
      if (f.x !== undefined || f.y !== undefined) s.frame = f;
    }
    const sp = Number(r.speed);
    if (r.speed !== undefined && Number.isFinite(sp) && Math.abs(sp - 1) > 1e-3) s.speed = Math.min(4, Math.max(0.25, Math.round(sp * 100) / 100));
    out.push(s);
  }
  return out;
}

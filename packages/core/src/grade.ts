// Étalonnage automatique du montage : chaque rush est analysé (niveaux, lumière moyenne, couleur
// des zones neutres) puis corrigé pour que tout le montage ait la même lumière et des blancs justes ;
// un « style » optionnel s'ajoute par-dessus.
//
// La correction est faite de calculs simples sur R, V, B (droite, puissance, matrice de saturation),
// que ffmpeg (lutrgb + colorchannelmixer) et le navigateur (filtre SVG) font exactement de la même façon.

export type GradeLook = 'naturel' | 'vif' | 'chaud' | 'froid' | 'doux';
export const GRADE_LOOKS: { id: GradeLook; label: string }[] = [
  { id: 'naturel', label: 'Naturel' },
  { id: 'vif', label: 'Vif' },
  { id: 'chaud', label: 'Chaud' },
  { id: 'froid', label: 'Froid' },
  { id: 'doux', label: 'Doux' },
];

/** Mesures d'un rush (valeurs de 0 à 1). */
export interface GradeStats {
  /** Luminosité sous laquelle se trouvent 0,5 % des points (noirs) et 99,5 % (blancs). */
  lo: number;
  hi: number;
  /** Luminosité moyenne. */
  mean: number;
  /** Couleur moyenne des zones neutres (gris, nuages, blancs), si on en a trouvé assez. */
  neutral?: [number, number, number];
}

export interface GradeSettings {
  /** Correction automatique rush par rush. */
  auto?: boolean;
  /** Force de la correction automatique, de 0 à 1 (0,7 par défaut). */
  strength?: number;
  look?: GradeLook;
  /** Mesures par rush (faites par le serveur sur les copies d'aperçu). */
  stats?: Record<string, GradeStats>;
}

/** Correction d'un rush : par canal, droite (pente, décalage), puis puissance, puis saturation. */
export interface GradeRecipe {
  slope: [number, number, number];
  offset: [number, number, number];
  gamma: number;
  saturation: number;
}

export const GRADE_STRENGTH_DEFAULT = 0.7;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const round = (v: number, d = 10000) => Math.round(v * d) / d;

/** Mesure des points RVB (8 bits, à la suite) d'images réduites d'un rush. */
export function analyzePixels(rgb: Uint8Array): GradeStats | undefined {
  const n = Math.floor(rgb.length / 3);
  if (n === 0) return undefined;
  const hist = new Uint32Array(256);
  let sum = 0;
  const neutral = [0, 0, 0];
  let neutralCount = 0;
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3]!;
    const g = rgb[i * 3 + 1]!;
    const b = rgb[i * 3 + 2]!;
    const y = luma(r, g, b);
    hist[Math.min(255, Math.round(y))]!++;
    sum += y;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    // Zone neutre : peu colorée, ni trop sombre ni brûlée (l'herbe, très verte, n'en fait pas partie).
    if (y > 64 && max < 250 && max - min < 0.14 * max) {
      neutral[0] += r;
      neutral[1] += g;
      neutral[2] += b;
      neutralCount++;
    }
  }
  const pct = (p: number) => {
    const target = p * n;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v]!;
      if (acc >= target) return v / 255;
    }
    return 1;
  };
  const stats: GradeStats = { lo: round(pct(0.005)), hi: round(pct(0.995)), mean: round(sum / n / 255) };
  if (neutralCount >= n * 0.005) {
    stats.neutral = [round(neutral[0]! / neutralCount / 255), round(neutral[1]! / neutralCount / 255), round(neutral[2]! / neutralCount / 255)];
  }
  return stats;
}

/** Lumière moyenne visée pour tout le montage : la médiane des rushs, ramenée entre 0,40 et 0,50. */
export function gradeTarget(stats: GradeStats[]): number {
  if (stats.length === 0) return 0.45;
  const means = stats.map((s) => s.mean).sort((a, b) => a - b);
  const mid = means.length % 2 ? means[(means.length - 1) / 2]! : (means[means.length / 2 - 1]! + means[means.length / 2]!) / 2;
  return clamp(mid, 0.4, 0.5);
}

/** Correction d'un rush (undefined si rien à faire). */
export function gradeRecipe(stats: GradeStats | undefined, settings: GradeSettings | undefined, target: number): GradeRecipe | undefined {
  let slope: [number, number, number] = [1, 1, 1];
  let offset: [number, number, number] = [0, 0, 0];
  let gamma = 1;
  let saturation = 1;

  if (settings?.auto && stats) {
    const k = clamp(settings.strength ?? GRADE_STRENGTH_DEFAULT, 0, 1);
    // 1. Niveaux : les noirs vers 0 et les blancs vers 1, sans trop pousser le contraste.
    let lo = stats.lo * k;
    let hi = 1 - (1 - stats.hi) * k;
    const maxSlope = 1.4;
    if (hi - lo < 1 / maxSlope) {
      const mid = (hi + lo) / 2;
      lo = mid - 0.5 / maxSlope;
      hi = mid + 0.5 / maxSlope;
    }
    const a = 1 / (hi - lo);
    const b = -lo * a;
    // 2. Blancs justes : les zones neutres redeviennent grises (en partie, pour garder l'ambiance).
    let gains: [number, number, number] = [1, 1, 1];
    if (stats.neutral) {
      const n = stats.neutral.map((c) => clamp(a * c + b, 0.02, 1)) as [number, number, number];
      const y = luma(...n);
      gains = n.map((c) => clamp(1 + (y / c - 1) * k * 0.8, 0.85, 1.18)) as [number, number, number];
    }
    slope = [a * gains[0], a * gains[1], a * gains[2]];
    offset = [b * gains[0], b * gains[1], b * gains[2]];
    // 3. Même lumière moyenne pour tous les rushs.
    const m = clamp(a * stats.mean + b, 0.05, 0.95);
    gamma = clamp(1 + (Math.log(target) / Math.log(m) - 1) * k, 0.7, 1.4);
  }

  // Style, par-dessus.
  const look = settings?.look ?? 'naturel';
  const contrast = (c: number) => {
    slope = slope.map((s) => s * c) as typeof slope;
    offset = offset.map((o) => o * c + 0.5 * (1 - c)) as typeof offset;
  };
  const tint = (r: number, b: number) => {
    slope = [slope[0] * r, slope[1], slope[2] * b];
    offset = [offset[0] * r, offset[1], offset[2] * b];
  };
  if (look === 'vif') {
    contrast(1.08);
    saturation *= 1.22;
  } else if (look === 'chaud') {
    tint(1.05, 0.92);
    saturation *= 1.05;
  } else if (look === 'froid') {
    tint(0.95, 1.06);
  } else if (look === 'doux') {
    contrast(0.9);
    saturation *= 0.88;
  }

  const r: GradeRecipe = {
    slope: slope.map((v) => round(v)) as typeof slope,
    offset: offset.map((v) => round(v)) as typeof offset,
    gamma: round(gamma),
    saturation: round(saturation),
  };
  const identity = r.slope.every((v) => Math.abs(v - 1) < 0.002) && r.offset.every((v) => Math.abs(v) < 0.002) && Math.abs(r.gamma - 1) < 0.002 && Math.abs(r.saturation - 1) < 0.002;
  return identity ? undefined : r;
}

/** Corrections de tous les rushs du projet. */
export function gradeRecipes(settings: GradeSettings | undefined, clipIds: string[]): Record<string, GradeRecipe | undefined> {
  const stats = settings?.stats ?? {};
  const target = gradeTarget(clipIds.flatMap((id) => (stats[id] ? [stats[id]!] : [])));
  return Object.fromEntries(clipIds.map((id) => [id, gradeRecipe(stats[id], settings, target)]));
}

/** Matrice de saturation (la même que le filtre SVG feColorMatrix « saturate »). */
export function saturationMatrix(s: number): number[] {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
}

/** Filtres ffmpeg de la correction (sur l'image en RVB). */
export function gradeFilters(r: GradeRecipe | undefined): string[] {
  if (!r) return [];
  const f = (v: number) => v.toFixed(4);
  const ch = (i: number) => `clip(pow(clip(val/255*${f(r.slope[i]!)}+${f(r.offset[i]!)}\\,0\\,1)\\,${f(r.gamma)})*255\\,0\\,255)`;
  // Passage en RVB et retour avec la matrice BT.709 dite explicitement (sinon la lumière se décale).
  const toRgb = 'scale=in_color_matrix=bt709:out_color_matrix=bt709,format=gbrp';
  const toYuv = 'scale=in_color_matrix=bt709:out_color_matrix=bt709,format=yuv420p';
  const out = [toRgb, `lutrgb=r=${ch(0)}:g=${ch(1)}:b=${ch(2)}`];
  if (r.saturation !== 1) {
    const m = saturationMatrix(r.saturation).map(f);
    out.push(`colorchannelmixer=rr=${m[0]}:rg=${m[1]}:rb=${m[2]}:gr=${m[3]}:gg=${m[4]}:gb=${m[5]}:br=${m[6]}:bg=${m[7]}:bb=${m[8]}`);
  }
  out.push(toYuv);
  return out;
}

/** Identifiant du filtre SVG de l'aperçu pour une correction (le même pour deux corrections identiques). */
export function gradeFilterId(r: GradeRecipe): string {
  const s = [...r.slope, ...r.offset, r.gamma, r.saturation].map((v) => Math.round(v * 10000)).join('_');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `grade-${h.toString(36)}`;
}

/** Vérifie les réglages lus sur disque. */
export function normalizeGrade(raw: unknown): GradeSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const g: GradeSettings = {};
  if (r.auto === true) g.auto = true;
  const s = Number(r.strength);
  if (r.strength !== undefined && Number.isFinite(s)) g.strength = round(clamp(s, 0, 1), 100);
  if (GRADE_LOOKS.some((l) => l.id === r.look) && r.look !== 'naturel') g.look = r.look as GradeLook;
  if (r.stats && typeof r.stats === 'object') {
    const stats: Record<string, GradeStats> = {};
    for (const [id, v] of Object.entries(r.stats as Record<string, Partial<GradeStats>>)) {
      const lo = Number(v?.lo);
      const hi = Number(v?.hi);
      const mean = Number(v?.mean);
      if (![lo, hi, mean].every((x) => Number.isFinite(x) && x >= 0 && x <= 1) || hi <= lo) continue;
      const st: GradeStats = { lo, hi, mean };
      if (Array.isArray(v.neutral) && v.neutral.length === 3 && v.neutral.every((x) => Number.isFinite(x) && x > 0 && x <= 1)) {
        st.neutral = v.neutral as [number, number, number];
      }
      stats[id] = st;
    }
    if (Object.keys(stats).length) g.stats = stats;
  }
  return Object.keys(g).length ? g : undefined;
}

/** En mots simples, ce que fait la correction automatique d'un rush (pour l'interface). */
export function describeGrade(stats: GradeStats | undefined, r: GradeRecipe | undefined): string {
  if (!stats || !r) return 'Aucune correction.';
  const parts: string[] = [];
  const mid = (i: number) => Math.pow(clamp(0.45 * r.slope[i]! + r.offset[i]!, 0, 1), r.gamma);
  const before = 0.45;
  const after = luma(mid(0), mid(1), mid(2));
  if (after > before + 0.02) parts.push('plus lumineux');
  else if (after < before - 0.02) parts.push('plus sombre');
  const warm = mid(0) - mid(2);
  if (warm > 0.02) parts.push('plus chaud');
  else if (warm < -0.02) parts.push('moins jaune / plus froid');
  const spread = r.slope[1]!;
  if (spread > 1.05) parts.push('plus de contraste');
  return parts.length ? parts.join(', ') : 'Très légère correction.';
}

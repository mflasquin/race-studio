import { Decoder, Stream } from '@garmin/fitsdk';

/** Un point de la montre (en général un par seconde). */
export interface FitRecord {
  /** Heure UTC en millisecondes. */
  t: number;
  lat?: number;
  lon?: number;
  /** Distance cumulée en mètres. */
  dist?: number;
  /** Altitude en mètres. */
  alt?: number;
  /** Fréquence cardiaque en bpm. */
  hr?: number;
  /** Cadence en pas par minute (les deux pieds). */
  cad?: number;
}

export interface Activity {
  sport: string;
  /** Début de l'activité (UTC, ms) : premier point ou heure de départ de la session. */
  startMs: number;
  endMs: number;
  totalDistanceM: number;
  records: FitRecord[];
}

const SEMICIRCLE_TO_DEG = 180 / 2 ** 31;

function toMs(v: unknown): number | undefined {
  // Le SDK renvoie des Date ; un nombre serait des secondes depuis l'époque FIT (1989-12-31).
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return (v + 631065600) * 1000;
  return undefined;
}

/** Lit un fichier .fit (octets bruts) et garde ce qui sert à l'overlay. */
export function parseFit(bytes: Uint8Array): Activity {
  const decoder = new Decoder(Stream.fromByteArray(bytes));
  if (!decoder.isFIT()) throw new Error("Ce fichier n'est pas un .fit valide.");
  const { messages, errors } = decoder.read();
  if (errors.length > 0 && !messages.recordMesgs?.length) {
    throw new Error(`Lecture du .fit impossible : ${errors[0]!.message}`);
  }

  const records: FitRecord[] = [];
  for (const m of messages.recordMesgs ?? []) {
    const t = toMs(m.timestamp);
    if (t === undefined) continue;
    const r: FitRecord = { t };
    if (m.positionLat !== undefined && m.positionLong !== undefined) {
      r.lat = m.positionLat * SEMICIRCLE_TO_DEG;
      r.lon = m.positionLong * SEMICIRCLE_TO_DEG;
    }
    if (m.distance !== undefined) r.dist = m.distance;
    const alt = m.enhancedAltitude ?? m.altitude;
    if (alt !== undefined) r.alt = alt;
    if (m.heartRate !== undefined) r.hr = m.heartRate;
    // Course à pied : le .fit compte les foulées d'un pied par minute ; on veut les pas des deux pieds.
    if (m.cadence !== undefined && m.cadence > 0) r.cad = (m.cadence + (m.fractionalCadence ?? 0)) * 2;
    records.push(r);
  }
  if (records.length === 0) throw new Error('Le .fit ne contient aucun point.');
  records.sort((a, b) => a.t - b.t);

  const session = messages.sessionMesgs?.[0];
  const startMs = toMs(session?.startTime) ?? records[0]!.t;
  const endMs = records.at(-1)!.t;
  const totalDistanceM = session?.totalDistance ?? records.findLast((r) => r.dist !== undefined)?.dist ?? 0;

  return { sport: String(session?.sport ?? 'inconnu'), startMs, endMs, totalDistanceM, records };
}

/** Point le plus proche avant ou à l'instant donné (recherche dichotomique). */
export function recordAt(activity: Activity, utcMs: number): FitRecord | undefined {
  const rs = activity.records;
  if (rs.length === 0 || utcMs < rs[0]!.t || utcMs > rs.at(-1)!.t) return undefined;
  let lo = 0;
  let hi = rs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rs[mid]!.t <= utcMs) lo = mid;
    else hi = mid - 1;
  }
  return rs[lo];
}

// Calage caméra / montre.
// Heure réelle (UTC, celle du .fit) = heure caméra (creation_time + position dans le rush) + offsetSec.

/** Heure réelle (UTC, ms) d'un instant d'un rush. */
export function clipTimeToUtc(creationMs: number, atSec: number, offsetSec: number): number {
  return creationMs + (atSec + offsetSec) * 1000;
}

/**
 * Décalage à appliquer pour qu'un instant précis d'un rush (ex. le départ à 0:50)
 * corresponde à une heure connue de la montre (ex. le début de l'activité).
 */
export function offsetFromMarker(creationMs: number, atSec: number, eventUtcMs: number): number {
  return (eventUtcMs - creationMs) / 1000 - atSec;
}

/** "6 h 00 min 59 s", avec signe. */
export function formatOffset(offsetSec: number): string {
  const sign = offsetSec < 0 ? '−' : '+';
  let s = Math.abs(offsetSec);
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const sec = Number.isInteger(s) ? String(s).padStart(2, '0') : s.toFixed(1).padStart(4, '0');
  return `${sign}${h} h ${String(m).padStart(2, '0')} min ${sec} s`;
}

/** Durée en "h:mm:ss" ou "m:ss". */
export function formatDuration(totalSec: number): string {
  const sign = totalSec < 0 ? '−' : '';
  const t = Math.floor(Math.abs(totalSec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${sign}${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

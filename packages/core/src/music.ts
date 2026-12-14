// Musiques du montage : elles s'enchaînent dans l'ordre de la liste, avec un fondu enchaîné.

/** Durée du fondu enchaîné entre deux musiques (la fin de l'une recouvre le début de la suivante). */
export const MUSIC_CROSSFADE_S = 2;

export interface MusicPlan {
  /** Début de chaque musique dans le montage, en secondes. */
  starts: number[];
  /** Durée totale de la bande son : la durée visée pour le montage. */
  total: number;
}

/** Place les musiques à la suite. Le fondu ne dépasse pas la moitié de la plus courte des deux. */
export function musicPlan(durations: number[], crossfade = MUSIC_CROSSFADE_S): MusicPlan {
  const starts: number[] = [];
  let end = 0;
  durations.forEach((d, i) => {
    const overlap = i === 0 ? 0 : Math.min(crossfade, durations[i - 1]! / 2, d / 2);
    const start = Math.max(0, end - overlap);
    starts.push(start);
    end = start + d;
  });
  return { starts, total: end };
}

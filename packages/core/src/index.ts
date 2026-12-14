// Code partagé entre l'aperçu (navigateur) et l'export (serveur) :
// lecture du .fit, calage caméra/montre, et plus tard calcul des widgets et de l'overlay.

export * from './fit.ts';
export * from './project.ts';
export * from './sync.ts';

/** Demi-fenêtre (en secondes) de la moyenne centrée qui lisse la vitesse. */
export const SPEED_SMOOTHING_HALF_WINDOW_S = 4;

/** Mix par défaut : 70 % musique / 30 % son original. */
export const DEFAULT_MIX = { music: 0.7, original: 0.3 } as const;

export const CORE_VERSION = '0.1.0';

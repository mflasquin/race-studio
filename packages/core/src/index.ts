// Code partagé entre l'aperçu (navigateur) et l'export (serveur) :
// lecture du .fit, calage caméra/montre, calcul et dessin des widgets.

export * from './fit.ts';
export * from './project.ts';
export * from './sync.ts';
export * from './metrics.ts';
export * from './layout.ts';
export * from './draw.ts';
export * from './segments.ts';
export * from './music.ts';

/** Mix par défaut : 70 % musique / 30 % son original. */
export const DEFAULT_MIX = { music: 0.7, original: 0.3 } as const;

export const CORE_VERSION = '0.4.0';

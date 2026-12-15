// Format du fichier projet (race-studio.json), rangé dans le dossier de la course.
// Les chemins sont relatifs à ce dossier. Claude pourra plus tard modifier ce fichier.

import { normalizeSegments, type Segment } from './segments.ts';
import { resolveMix, type MixSettings } from './audio.ts';
import { normalizeAdjust, type ClipAdjust } from './adjust.ts';
import { normalizeGrade, type GradeSettings } from './grade.ts';
import type { TitleCard } from './draw.ts';
import { PRESET_IDS, resolveExportSettings, type ExportSettings, type PresetId } from './export.ts';
import { FORMAT_IDS, isFormatId, resolveLayout, type FormatId, type Layouts } from './layout.ts';

export const PROJECT_FILE_NAME = 'race-studio.json';
/** Dossier de travail (copies d'aperçu…) créé à côté du fichier projet. */
export const WORK_DIR_NAME = '.race-studio';

export interface ProjectClip {
  /** Identifiant stable, dérivé du nom de fichier. */
  id: string;
  /** Chemin du rush, relatif au dossier du projet. */
  file: string;
  /** Retouches d'image (rotation, horizon, couleurs, stabilisation). */
  adjust?: ClipAdjust;
}

export interface ProjectMusic {
  /** Fichier audio, relatif au dossier du projet. */
  file: string;
  /** Volume propre à cette musique (1 = normal, absent), jusqu'à 2. */
  volume?: number;
}

export interface ExportPrefs {
  presets: PresetId[];
  /** Réglages « Personnalisé », s'il est coché. */
  custom?: ExportSettings;
  overlay: boolean;
  music: boolean;
  title: boolean;
}

export interface SyncSettings {
  /**
   * Secondes à AJOUTER à l'heure enregistrée par la caméra (creation_time) pour obtenir
   * l'heure UTC réelle, celle du .fit. Peut être négatif.
   */
  offsetSec: number;
  /** Repère utilisé pour le calage (ex. le départ), pour pouvoir le vérifier plus tard. */
  marker?: { clipId: string; atSec: number; label: string };
}

export interface Project {
  version: 1;
  name: string;
  /** Rushs dans l'ordre chronologique. */
  clips: ProjectClip[];
  fit?: string;
  /** Musiques, jouées à la suite dans cet ordre (voir music.ts). */
  musics?: ProjectMusic[];
  /** Réglages du mélange (absent = défaut 70/30, son des rushs égalisé). */
  mix?: MixSettings;
  /** Titre d'ouverture (absent ou texte vide = pas de titre). */
  title?: TitleCard;
  /** Derniers choix de l'onglet Export. */
  exportPrefs?: ExportPrefs;
  logo?: string;
  sync: SyncSettings;
  /** Placement des widgets, par format d'export (absent = mise en page par défaut). */
  layouts?: Layouts;
  /** Format affiché dans l'aperçu. */
  previewFormat?: FormatId;
  /** Extraits du montage, dans l'ordre de lecture. */
  segments?: Segment[];
  /** Garder les extraits dans l'ordre chronologique (vrai par défaut). */
  chronoLock?: boolean;
  /** Étalonnage du montage (correction automatique par rush et style). */
  grade?: GradeSettings;
}

/** Infos lues par ffprobe sur un rush (non enregistrées dans le projet). */
export interface ClipInfo {
  id: string;
  file: string;
  /** Durée en secondes. */
  duration: number;
  /** Heure de la caméra au début du rush, telle qu'enregistrée (UTC, ms). */
  creationMs?: number;
  /** Images par seconde, sous forme de fraction ffmpeg (ex. "60000/1001"). */
  fps: string;
  /** Taille affichée, rotation appliquée. */
  width: number;
  height: number;
  codec: string;
  hasAudio: boolean;
  portrait: boolean;
}

export type ProxyState =
  | { status: 'missing' }
  | { status: 'queued' }
  | { status: 'running'; progress: number }
  | { status: 'ready' }
  | { status: 'error'; message: string };

export function clipIdFromFile(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  return base.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_');
}

export function emptyProject(name: string): Project {
  return { version: 1, name, clips: [], sync: { offsetSec: 0 } };
}

/** Vérifie et complète un fichier projet lu sur disque (ou modifié à la main / par Claude). */
export function normalizeProject(raw: unknown, fallbackName: string): Project {
  if (!raw || typeof raw !== 'object') throw new Error('Fichier projet illisible.');
  const r = raw as Record<string, unknown>;
  const clipsRaw = Array.isArray(r.clips) ? r.clips : [];
  const clips: ProjectClip[] = clipsRaw.map((c, i) => {
    const file = typeof c === 'string' ? c : (c as ProjectClip | undefined)?.file;
    if (typeof file !== 'string' || !file) throw new Error(`Rush n°${i + 1} sans fichier.`);
    const id = typeof c === 'object' && c && typeof (c as ProjectClip).id === 'string' ? (c as ProjectClip).id : clipIdFromFile(file);
    const adjust = typeof c === 'object' && c ? normalizeAdjust((c as ProjectClip).adjust) : undefined;
    return adjust ? { id, file, adjust } : { id, file };
  });
  const syncRaw = (r.sync ?? {}) as Partial<SyncSettings>;
  const offsetSec = Number(syncRaw.offsetSec ?? 0);
  const project: Project = {
    version: 1,
    name: typeof r.name === 'string' && r.name ? r.name : fallbackName,
    clips,
    sync: { offsetSec: Number.isFinite(offsetSec) ? offsetSec : 0 },
  };
  if (syncRaw.marker) project.sync.marker = syncRaw.marker;
  if (r.layouts && typeof r.layouts === 'object') {
    const layouts: Layouts = {};
    for (const f of FORMAT_IDS) {
      const l = (r.layouts as Layouts)[f];
      if (Array.isArray(l)) layouts[f] = resolveLayout({ [f]: l }, f);
    }
    project.layouts = layouts;
  }
  if (isFormatId(r.previewFormat)) project.previewFormat = r.previewFormat;
  if (Array.isArray(r.segments)) project.segments = normalizeSegments(r.segments, undefined);
  if (r.chronoLock === false) project.chronoLock = false;
  const grade = normalizeGrade(r.grade);
  if (grade) project.grade = grade;
  // Ancien format : une seule musique dans "music".
  const musics = Array.isArray(r.musics) ? r.musics : typeof r.music === 'string' && r.music ? [r.music] : [];
  project.musics = musics.flatMap((m): ProjectMusic[] => {
    const file = typeof m === 'string' ? m : (m as ProjectMusic | undefined)?.file;
    if (typeof file !== 'string' || !file) return [];
    const vol = Number((m as ProjectMusic).volume);
    return [typeof m === 'object' && Number.isFinite(vol) && vol !== 1 ? { file, volume: Math.min(2, Math.max(0, vol)) } : { file }];
  });
  if (r.mix && typeof r.mix === 'object') project.mix = resolveMix(r.mix as Partial<MixSettings>);
  const t = r.title as Partial<TitleCard> | undefined;
  if (t && typeof t.text === 'string') {
    project.title = { text: t.text };
    if (typeof t.sub === 'string' && t.sub) project.title.sub = t.sub;
    const d = Number(t.duration);
    if (t.duration !== undefined && Number.isFinite(d)) project.title.duration = Math.min(15, Math.max(1, d));
  }
  const e = r.exportPrefs as Partial<ExportPrefs> | undefined;
  if (e && typeof e === 'object') {
    project.exportPrefs = {
      presets: Array.isArray(e.presets) ? e.presets.filter((x): x is PresetId => PRESET_IDS.includes(x as PresetId)) : [],
      overlay: e.overlay !== false,
      music: e.music !== false,
      title: e.title !== false,
    };
    if (e.custom && typeof e.custom === 'object') project.exportPrefs.custom = resolveExportSettings(e.custom);
  }
  for (const key of ['fit', 'logo'] as const) {
    if (typeof r[key] === 'string' && r[key]) project[key] = r[key] as string;
  }
  return project;
}

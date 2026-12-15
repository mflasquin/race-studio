import { mkdir, readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  clipIdFromFile,
  emptyProject,
  normalizeProject,
  parseFit,
  PROJECT_FILE_NAME,
  WORK_DIR_NAME,
  buildTrack,
  normalizeSegments,
  sortChronological,
  type Activity,
  type Track,
  type ClipInfo,
  type Project,
  type ProjectMusic,
} from '@race-studio/core';
import { probeClip, probeDuration } from './ffmpeg.ts';

const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|mts)$/i;
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|ogg)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|svg)$/i;
const FIT_EXT = /\.fit$/i;

export interface AudioFile {
  file: string;
  duration: number;
}

/** Projet ouvert en mémoire. */
export interface OpenProject {
  folder: string;
  project: Project;
  clips: ClipInfo[];
  activity?: Activity;
  /** Valeurs des widgets seconde par seconde, calculées une fois. */
  track?: Track;
  /** Fichiers audio du dossier et leur durée (les musiques possibles). */
  audio: AudioFile[];
  warnings: string[];
  /** Numéro de version, +1 à chaque enregistrement (pour refuser un enregistrement fait sur une version périmée). */
  rev: number;
}

/** Écrit un JSON de façon sûre (fichier temporaire puis renommage). */
async function writeJson(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
  await rename(tmp, path);
}

/** Crée un projet à partir du contenu d'un dossier de course. */
async function scanFolder(folder: string): Promise<Project> {
  const names = (await readdir(folder)).filter((n) => !n.startsWith('.'));
  const project = emptyProject(basename(folder));

  // Un rush recadré "X_16-9.MP4" remplace l'original "X.MP4".
  const videos = names.filter((n) => VIDEO_EXT.test(n));
  const cropped = new Set(videos.filter((n) => /_16-9\.[^.]+$/i.test(n)).map((n) => n.replace(/_16-9(\.[^.]+)$/i, '$1').toLowerCase()));
  project.clips = videos
    .filter((n) => !cropped.has(n.toLowerCase()))
    .sort()
    .map((file) => ({ id: clipIdFromFile(file), file }));

  project.fit = names.find((n) => FIT_EXT.test(n));
  const music = names.find((n) => AUDIO_EXT.test(n));
  project.musics = music ? [{ file: music }] : [];
  project.logo = names.find((n) => IMAGE_EXT.test(n));
  return project;
}

export async function openProject(folderInput: string): Promise<OpenProject> {
  const folder = resolve(folderInput.replace(/^~(?=$|\/)/, homedir()));
  if (!existsSync(folder)) throw new Error(`Dossier introuvable : ${folder}`);
  const projectPath = join(folder, PROJECT_FILE_NAME);

  let project: Project;
  if (existsSync(projectPath)) {
    project = normalizeProject(JSON.parse(await readFile(projectPath, 'utf8')), basename(folder));
  } else {
    project = await scanFolder(folder);
  }

  const warnings: string[] = [];
  const clips: ClipInfo[] = [];
  for (const c of project.clips) {
    const path = join(folder, c.file);
    if (!existsSync(path)) {
      warnings.push(`Rush introuvable : ${c.file}`);
      continue;
    }
    try {
      clips.push(await probeClip(path, c.id, c.file));
    } catch (e) {
      warnings.push(`${c.file} : ${(e as Error).message}`);
    }
  }
  // Ordre chronologique selon l'horloge de la caméra.
  clips.sort((a, b) => (a.creationMs ?? 0) - (b.creationMs ?? 0) || a.file.localeCompare(b.file));
  const adjusts = new Map(project.clips.map((c) => [c.id, c.adjust]));
  project.clips = clips.map(({ id, file }) => (adjusts.get(id) ? { id, file, adjust: adjusts.get(id) } : { id, file }));
  project.segments = cleanSegments(project, clips);

  const audio: AudioFile[] = [];
  const audioNames = (await readdir(folder)).filter((n) => !n.startsWith('.') && AUDIO_EXT.test(n)).sort();
  for (const file of audioNames) {
    try {
      audio.push({ file, duration: await probeDuration(join(folder, file)) });
    } catch (e) {
      warnings.push(`${file} : ${(e as Error).message}`);
    }
  }
  project.musics = keepKnownMusics(project.musics, audio);

  let activity: Activity | undefined;
  if (project.fit) {
    try {
      activity = parseFit(new Uint8Array(await readFile(join(folder, project.fit))));
    } catch (e) {
      warnings.push(`${project.fit} : ${(e as Error).message}`);
    }
  } else {
    warnings.push('Aucun fichier .fit dans le dossier.');
  }

  await writeJson(projectPath, project);
  await rememberRecent(folder);
  return { folder, project, clips, activity, track: activity && buildTrack(activity), audio, warnings, rev: 0 };
}

/** Extraits valides pour les rushs présents, triés si le verrou chronologique est mis. */
function cleanSegments(project: Project, clips: ClipInfo[]): Project['segments'] {
  const durations = Object.fromEntries(clips.map((c) => [c.id, c.duration]));
  const segs = normalizeSegments(project.segments ?? [], durations);
  return project.chronoLock === false ? segs : sortChronological(segs, clips.map((c) => c.id));
}

/** Enregistrement en cours de chaque projet ouvert : les suivants attendent leur tour. */
const saving = new WeakMap<OpenProject, Promise<unknown>>();

/**
 * Enregistre le projet, un enregistrement à la fois (sinon deux requêtes simultanées passeraient
 * toutes deux la vérification de version, et écriraient le même fichier en même temps).
 * `expectedRev` : version sur laquelle l'interface a travaillé ; refus (409) si elle est périmée.
 */
export function saveProject(open: OpenProject, raw: unknown, expectedRev?: number): Promise<{ project: Project; rev: number }> {
  const job = (saving.get(open) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      if (expectedRev !== undefined && expectedRev !== open.rev) {
        throw Object.assign(new Error('Le projet a été modifié ailleurs : rechargement.'), { statusCode: 409 });
      }
      const project = await writeProject(open, raw);
      return { project, rev: open.rev };
    });
  saving.set(open, job);
  return job;
}

async function writeProject(open: OpenProject, raw: unknown): Promise<Project> {
  const next = normalizeProject(raw, open.project.name);
  // Les rushs restent ceux du dossier : on ne garde que les réglages modifiables ici.
  open.project = {
    ...open.project,
    name: next.name,
    sync: next.sync,
    layouts: next.layouts,
    previewFormat: next.previewFormat,
    chronoLock: next.chronoLock,
    musics: keepKnownMusics(next.musics, open.audio),
    mix: next.mix,
    title: next.title,
    grade: next.grade,
    exportPrefs: next.exportPrefs,
    // Les rushs restent ceux du dossier ; seules leurs retouches changent.
    clips: open.project.clips.map((c) => {
      const adjust = next.clips.find((n) => n.id === c.id)?.adjust;
      return adjust ? { id: c.id, file: c.file, adjust } : { id: c.id, file: c.file };
    }),
  };
  open.project.segments = cleanSegments({ ...open.project, segments: next.segments }, open.clips);
  await writeJson(join(open.folder, PROJECT_FILE_NAME), open.project);
  open.rev++;
  return open.project;
}

/** Musiques présentes dans le dossier, dans l'ordre choisi. */
function keepKnownMusics(list: ProjectMusic[] | undefined, audio: AudioFile[]): ProjectMusic[] {
  return (list ?? []).filter((m) => audio.some((a) => a.file === m.file));
}

export function workDir(folder: string): string {
  return join(folder, WORK_DIR_NAME);
}

// --- Projets récents (dans ~/.race-studio, hors de la repo) ---

const RECENT_PATH = join(homedir(), '.race-studio', 'recent.json');

export async function listRecent(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(RECENT_PATH, 'utf8')) as string[];
    return list.filter((f) => existsSync(f));
  } catch {
    return [];
  }
}

async function rememberRecent(folder: string): Promise<void> {
  const list = [folder, ...(await listRecent()).filter((f) => f !== folder)].slice(0, 10);
  await mkdir(join(homedir(), '.race-studio'), { recursive: true });
  await writeJson(RECENT_PATH, list);
}

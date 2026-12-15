import { readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { homedir } from 'node:os';
import { PROJECT_FILE_NAME } from '@race-studio/core';

// Explorateur de dossiers pour choisir une course (le navigateur ne donne pas le chemin d'un dossier).

export interface BrowseEntry {
  name: string;
  path: string;
  /** Contient déjà un projet race-studio. */
  project: boolean;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  home: string;
  /** Raccourcis : dossier personnel, Bureau, Documents, Vidéos, disques. */
  places: { name: string; path: string }[];
  dirs: BrowseEntry[];
  /** Ce que contient le dossier affiché, pour savoir si c'est une course. */
  videos: number;
  fit: number;
  project: boolean;
}

const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|mts)$/i;

function places(): { name: string; path: string }[] {
  const home = homedir();
  const list = [
    { name: 'Dossier perso', path: home },
    { name: 'Bureau', path: join(home, 'Desktop') },
    { name: 'Documents', path: join(home, 'Documents') },
    { name: 'Vidéos', path: join(home, process.platform === 'darwin' ? 'Movies' : 'Videos') },
    { name: 'Téléchargements', path: join(home, 'Downloads') },
  ].filter((p) => existsSync(p.path));
  if (process.platform === 'darwin' && existsSync('/Volumes')) list.push({ name: 'Disques', path: '/Volumes' });
  if (process.platform === 'win32') {
    for (const l of 'CDEFGHIJ') if (existsSync(`${l}:\\`)) list.push({ name: `Disque ${l}:`, path: `${l}:\\` });
  }
  return list;
}

export async function browse(input?: string): Promise<BrowseResult> {
  const path = resolve(input?.trim() || homedir());
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    throw Object.assign(new Error('Ce dossier ne peut pas être lu.'), { statusCode: 400 });
  }
  const dirs: BrowseEntry[] = [];
  let videos = 0;
  let fit = 0;
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
    if (e.isDirectory()) {
      const p = join(path, e.name);
      dirs.push({ name: e.name, path: p, project: existsSync(join(p, PROJECT_FILE_NAME)) });
    } else if (e.isFile()) {
      if (VIDEO_EXT.test(e.name)) videos++;
      else if (/\.fit$/i.test(e.name)) fit++;
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' }));
  const root = parse(path).root === path;
  return {
    path,
    parent: root ? null : dirname(path),
    home: homedir(),
    places: places(),
    dirs,
    videos,
    fit,
    project: existsSync(join(path, PROJECT_FILE_NAME)),
  };
}

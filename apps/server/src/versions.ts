import { mkdir, readdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Project } from '@race-studio/core';
import { saveProject, workDir, type OpenProject } from './project-store.ts';

// Versions enregistrées du montage : des copies du fichier projet dans .race-studio/versions/.
// La sauvegarde automatique continue à écrire race-studio.json ; une version est une photo à un instant.

export interface VersionInfo {
  id: string;
  name: string;
  /** Date d'enregistrement (ISO). */
  savedAt: string;
  /** Version faite par le logiciel (avant une restauration). */
  auto?: boolean;
  /** Explication jointe (ex. le commentaire de Claude sur sa proposition). */
  note?: string;
  segments: number;
}

interface VersionFile {
  name: string;
  savedAt: string;
  auto?: boolean;
  note?: string;
  project: Project;
}

const ID = /^\d{8}-\d{6}(-\d+)?$/;

function versionsDir(folder: string): string {
  return join(workDir(folder), 'versions');
}

function newId(folder: string, d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  let id = base;
  for (let i = 2; existsSync(join(versionsDir(folder), `${id}.json`)); i++) id = `${base}-${i}`;
  return id;
}

function info(id: string, v: VersionFile): VersionInfo {
  return { id, name: v.name, savedAt: v.savedAt, auto: v.auto, note: v.note, segments: v.project.segments?.length ?? 0 };
}

async function readVersion(folder: string, id: string): Promise<VersionFile> {
  if (!ID.test(id)) throw Object.assign(new Error('Version inconnue.'), { statusCode: 404 });
  try {
    return JSON.parse(await readFile(join(versionsDir(folder), `${id}.json`), 'utf8')) as VersionFile;
  } catch {
    throw Object.assign(new Error('Version introuvable.'), { statusCode: 404 });
  }
}

/** Versions du projet, la plus récente en premier. */
export async function listVersions(folder: string): Promise<VersionInfo[]> {
  const dir = versionsDir(folder);
  if (!existsSync(dir)) return [];
  const list: VersionInfo[] = [];
  for (const f of await readdir(dir)) {
    const id = f.replace(/\.json$/, '');
    if (!f.endsWith('.json') || !ID.test(id)) continue;
    try {
      list.push(info(id, await readVersion(folder, id)));
    } catch {
      // Fichier abîmé : on l'ignore.
    }
  }
  return list.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id));
}

/** Photo du projet tel qu'il est enregistré maintenant (ou du projet donné). */
export async function createVersion(
  p: OpenProject,
  name: string,
  opts: { auto?: boolean; note?: string; project?: Project } = {},
): Promise<VersionInfo> {
  const { auto = false, note, project = p.project } = opts;
  const now = new Date();
  const id = newId(p.folder, now);
  const label = name.trim().slice(0, 80) || `Version du ${now.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`;
  const v: VersionFile = { name: label, savedAt: now.toISOString(), ...(auto ? { auto } : {}), ...(note ? { note } : {}), project };
  await mkdir(versionsDir(p.folder), { recursive: true });
  const path = join(versionsDir(p.folder), `${id}.json`);
  await writeFile(`${path}.part`, JSON.stringify(v, null, 2) + '\n');
  await rename(`${path}.part`, path);
  return info(id, v);
}

/** Remet une version : le montage actuel est d'abord gardé comme version automatique. */
export async function restoreVersion(p: OpenProject, id: string): Promise<void> {
  const v = await readVersion(p.folder, id);
  await createVersion(p, `Avant de remettre « ${v.name} »`, { auto: true });
  await saveProject(p, v.project);
}

export async function renameVersion(folder: string, id: string, name: string): Promise<VersionInfo> {
  const v = await readVersion(folder, id);
  v.name = name.trim().slice(0, 80) || v.name;
  const path = join(versionsDir(folder), `${id}.json`);
  await writeFile(`${path}.part`, JSON.stringify(v, null, 2) + '\n');
  await rename(`${path}.part`, path);
  return info(id, v);
}

export async function deleteVersion(folder: string, id: string): Promise<void> {
  await readVersion(folder, id);
  await rm(join(versionsDir(folder), `${id}.json`));
}

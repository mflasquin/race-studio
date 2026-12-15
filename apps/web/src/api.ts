import type { Activity, AutoSyncResult, MusicBeats, ClipInfo, ExportSettings, FormatId, GradeStats, Project, ProxyState } from '@race-studio/core';

/** Réponse du calage automatique. */
export interface AutoSyncAnswer {
  result?: AutoSyncResult;
  clips: { id: string; status: 'ok' | 'no-attitude' | 'no-date' }[];
  reason?: string;
}

export interface ActivitySummary {
  sport: string;
  startMs: number;
  endMs: number;
  totalDistanceM: number;
  pointCount: number;
}

/** Forme d'onde : `rate` valeurs par seconde, de 0 à 255. */
export interface Peaks {
  rate: number;
  peaks: number[];
}

export interface ExportJob {
  id: string;
  label: string;
  settings: ExportSettings;
  file: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  etaSec?: number;
  sizeMB?: number;
  error?: string;
}

export interface ProjectView {
  folder: string;
  project: Project;
  clips: ClipInfo[];
  warnings: string[];
  /** Version du projet sur le serveur. */
  rev: number;
  activity?: ActivitySummary;
  /** Fichiers audio du dossier (les musiques possibles) et leur durée. */
  audio: { file: string; duration: number }[];
}

export interface VersionInfo {
  id: string;
  name: string;
  savedAt: string;
  auto?: boolean;
  note?: string;
  segments: number;
}

export interface ProposeJob {
  status: 'running' | 'done' | 'error' | 'cancelled';
  phase: string;
  startedAt: number;
  finishedAt?: number;
  instruction?: string;
  comment?: string;
  warnings?: string[];
  segments?: number;
  duration?: number;
  versionId?: string;
  error?: string;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  home: string;
  places: { name: string; path: string }[];
  dirs: { name: string; path: string; project: boolean }[];
  videos: number;
  fit: number;
  project: boolean;
}

export class HttpError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new HttpError(data.error ?? `Erreur ${res.status}`, res.status);
  return data;
}

export const api = {
  recent: () => call<{ folders: string[] }>('GET', '/api/recent'),
  current: () => call<ProjectView | null>('GET', '/api/project'),
  open: (folder: string) => call<ProjectView>('POST', '/api/project/open', { folder }),
  save: (project: Project, rev: number) => call<{ project: Project; rev: number }>('PUT', '/api/project', project, { 'x-project-rev': String(rev) }),
  browse: (path?: string) => call<BrowseResult>('GET', `/api/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  versions: () => call<{ versions: VersionInfo[] }>('GET', '/api/versions'),
  addVersion: (name: string) => call<{ version: VersionInfo }>('POST', '/api/versions', { name }),
  restoreVersion: (id: string) => call<ProjectView>('POST', `/api/versions/${encodeURIComponent(id)}/restore`),
  renameVersion: (id: string, name: string) => call<{ version: VersionInfo }>('PUT', `/api/versions/${encodeURIComponent(id)}`, { name }),
  deleteVersion: (id: string) => call<{ ok: boolean }>('DELETE', `/api/versions/${encodeURIComponent(id)}`),
  propose: () => call<{ job: ProposeJob | null }>('GET', '/api/propose'),
  startPropose: (instruction: string, model: string) => call<{ job: ProposeJob }>('POST', '/api/propose', { instruction, model }),
  cancelPropose: () => call<{ ok: boolean }>('POST', '/api/propose/cancel'),
  stravaImage: (t: number) => call<{ file: string }>('POST', '/api/strava/image', { t }),
  stravaVideo: (settings: ExportSettings) => call<{ jobs: ExportJob[] }>('POST', '/api/strava/video', { settings }),
  beats: () => call<{ beats: Record<string, MusicBeats> }>('GET', '/api/beats'),
  autoSync: () => call<AutoSyncAnswer>('POST', '/api/sync/auto'),
  gradeAnalyze: () => call<{ stats: Record<string, GradeStats>; missing: string[] }>('POST', '/api/grade/analyze'),
  activity: () => call<Activity>('GET', '/api/activity'),
  proxies: () =>
    call<{ states: Record<string, ProxyState>; thumbs: Record<string, { interval: number; count: number }> }>('GET', '/api/proxies'),
  /** Fabrique (ou retrouve) le son du montage ; null s'il n'y a aucun morceau. */
  mix: () => call<{ mix: { file: string; duration: number } | null }>('POST', '/api/mix'),
  mixUrl: (file: string) => `/media/mix/${encodeURIComponent(file)}`,
  peaksClip: (id: string) => call<Peaks>('GET', `/api/peaks/clip/${encodeURIComponent(id)}`),
  peaksMusic: (file: string) => call<Peaks>('GET', `/api/peaks/music?file=${encodeURIComponent(file)}`),
  exports: () => call<{ jobs: ExportJob[] }>('GET', '/api/exports'),
  addExports: (jobs: { label: string; settings: ExportSettings }[]) => call<{ jobs: ExportJob[] }>('POST', '/api/exports', { jobs }),
  cancelExport: (id: string) => call<{ ok: boolean }>('POST', `/api/exports/${encodeURIComponent(id)}/cancel`),
  clearExports: () => call<{ ok: boolean }>('POST', '/api/exports/clear'),
  reveal: (file: string) => call<{ ok: boolean }>('POST', '/api/reveal', { file }),
  cover: (t: number, format: FormatId) => call<{ file: string }>('POST', '/api/cover', { t, format }),
  logoUrl: '/media/logo',
  thumbUrl: (id: string, n: number) => `/media/thumb/${encodeURIComponent(id)}/${n}`,
  proxyUrl: (id: string) => `/media/proxy/${encodeURIComponent(id)}`,
};

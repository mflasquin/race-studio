import type { Activity, ClipInfo, Project, ProxyState } from '@race-studio/core';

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

export interface ProjectView {
  folder: string;
  project: Project;
  clips: ClipInfo[];
  warnings: string[];
  activity?: ActivitySummary;
  /** Fichiers audio du dossier (les musiques possibles) et leur durée. */
  audio: { file: string; duration: number }[];
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Erreur ${res.status}`);
  return data;
}

export const api = {
  recent: () => call<{ folders: string[] }>('GET', '/api/recent'),
  current: () => call<ProjectView | null>('GET', '/api/project'),
  open: (folder: string) => call<ProjectView>('POST', '/api/project/open', { folder }),
  save: (project: Project) => call<{ project: Project }>('PUT', '/api/project', project),
  activity: () => call<Activity>('GET', '/api/activity'),
  proxies: () =>
    call<{ states: Record<string, ProxyState>; thumbs: Record<string, { interval: number; count: number }> }>('GET', '/api/proxies'),
  /** Fabrique (ou retrouve) le son du montage ; null s'il n'y a aucun morceau. */
  mix: () => call<{ mix: { file: string; duration: number } | null }>('POST', '/api/mix'),
  mixUrl: (file: string) => `/media/mix/${encodeURIComponent(file)}`,
  peaksClip: (id: string) => call<Peaks>('GET', `/api/peaks/clip/${encodeURIComponent(id)}`),
  peaksMusic: (file: string) => call<Peaks>('GET', `/api/peaks/music?file=${encodeURIComponent(file)}`),
  thumbUrl: (id: string, n: number) => `/media/thumb/${encodeURIComponent(id)}/${n}`,
  proxyUrl: (id: string) => `/media/proxy/${encodeURIComponent(id)}`,
};

import { mkdir, rename, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClipInfo, ProxyState } from '@race-studio/core';
import { makeProxy, makeThumbnails } from './ffmpeg.ts';
import { workDir } from './project-store.ts';

/** Une vignette toutes les 5 s (servira aussi pour les planches envoyées à Claude). */
export const THUMB_INTERVAL_S = 5;

export interface ThumbInfo {
  interval: number;
  count: number;
}

interface Job {
  clip: ClipInfo;
  proxy: boolean;
}

/**
 * File d'attente des copies d'aperçu et des vignettes (un rush à la fois).
 * Rangement : <dossier>/.race-studio/proxies/<id>.mp4 (+ <id>.json, qui note la taille et la date
 * de l'original pour savoir si la copie est à jour) et <dossier>/.race-studio/thumbs/<id>/00001.jpg…
 */
export class ProxyQueue {
  private states = new Map<string, ProxyState>();
  private thumbs = new Map<string, ThumbInfo>();
  private queue: Job[] = [];
  private running = false;

  constructor(
    private folder: string,
    private log: (msg: string) => void,
  ) {}

  dir(): string {
    return join(workDir(this.folder), 'proxies');
  }

  thumbDir(id: string): string {
    return join(workDir(this.folder), 'thumbs', id);
  }

  fileName(id: string): string {
    return `${id}.mp4`;
  }

  private async sourceStamp(clip: ClipInfo): Promise<string> {
    const s = await stat(join(this.folder, clip.file));
    return `${s.size}-${Math.round(s.mtimeMs)}`;
  }

  private async readJson<T>(path: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as T;
    } catch {
      return undefined;
    }
  }

  private async isUpToDate(clip: ClipInfo): Promise<boolean> {
    if (!existsSync(join(this.dir(), this.fileName(clip.id)))) return false;
    const saved = await this.readJson<{ source: string }>(join(this.dir(), `${clip.id}.json`));
    return saved?.source === (await this.sourceStamp(clip));
  }

  private async savedThumbs(clip: ClipInfo): Promise<ThumbInfo | undefined> {
    const t = await this.readJson<ThumbInfo & { source: string }>(join(this.thumbDir(clip.id), 'thumbs.json'));
    if (!t || t.source !== (await this.sourceStamp(clip)) || t.interval !== THUMB_INTERVAL_S) return undefined;
    return { interval: t.interval, count: t.count };
  }

  /** Lance la fabrication des copies et vignettes manquantes ou périmées. */
  async ensure(clips: ClipInfo[]): Promise<void> {
    await mkdir(this.dir(), { recursive: true });
    for (const clip of clips) {
      const current = this.states.get(clip.id)?.status;
      if (current === 'queued' || current === 'running' || this.queue.some((j) => j.clip.id === clip.id)) continue;
      if (await this.isUpToDate(clip)) {
        this.states.set(clip.id, { status: 'ready' });
        const t = await this.savedThumbs(clip);
        if (t) this.thumbs.set(clip.id, t);
        else this.queue.push({ clip, proxy: false });
      } else {
        this.states.set(clip.id, { status: 'queued' });
        this.thumbs.delete(clip.id);
        this.queue.push({ clip, proxy: true });
      }
    }
    void this.next();
  }

  status(): { states: Record<string, ProxyState>; thumbs: Record<string, ThumbInfo> } {
    return { states: Object.fromEntries(this.states), thumbs: Object.fromEntries(this.thumbs) };
  }

  isReady(id: string): boolean {
    return this.states.get(id)?.status === 'ready';
  }

  hasThumbs(id: string): boolean {
    return this.thumbs.has(id);
  }

  private async buildProxy(clip: ClipInfo): Promise<void> {
    const out = join(this.dir(), this.fileName(clip.id));
    const part = join(this.dir(), `${clip.id}.part.mp4`);
    const started = Date.now();
    try {
      this.states.set(clip.id, { status: 'running', progress: 0 });
      await makeProxy(join(this.folder, clip.file), part, clip, (progress) => {
        this.states.set(clip.id, { status: 'running', progress });
      });
      await rename(part, out);
      await writeFile(join(this.dir(), `${clip.id}.json`), JSON.stringify({ source: await this.sourceStamp(clip) }));
      this.states.set(clip.id, { status: 'ready' });
      this.log(`Copie d'aperçu prête : ${clip.file} (${Math.round((Date.now() - started) / 1000)} s)`);
    } catch (e) {
      await rm(part, { force: true });
      this.states.set(clip.id, { status: 'error', message: (e as Error).message });
      this.log(`Copie d'aperçu en échec : ${clip.file} : ${(e as Error).message}`);
      throw e;
    }
  }

  private async buildThumbs(clip: ClipInfo): Promise<void> {
    const dir = this.thumbDir(clip.id);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const count = await makeThumbnails(join(this.dir(), this.fileName(clip.id)), dir, THUMB_INTERVAL_S);
    const info: ThumbInfo = { interval: THUMB_INTERVAL_S, count };
    await writeFile(join(dir, 'thumbs.json'), JSON.stringify({ ...info, source: await this.sourceStamp(clip) }));
    this.thumbs.set(clip.id, info);
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = true;
    try {
      if (job.proxy) await this.buildProxy(job.clip);
      await this.buildThumbs(job.clip);
    } catch (e) {
      if (!job.proxy) this.log(`Vignettes en échec : ${job.clip.file} : ${(e as Error).message}`);
    } finally {
      this.running = false;
      void this.next();
    }
  }

  /** Abandonne la file (changement de projet). Le travail en cours se termine quand même. */
  stop(): void {
    this.queue = [];
  }
}

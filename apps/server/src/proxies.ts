import { mkdir, rename, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ClipInfo, ProxyState } from '@race-studio/core';
import { makeProxy } from './ffmpeg.ts';
import { workDir } from './project-store.ts';

/**
 * File d'attente des copies d'aperçu (une à la fois).
 * Les copies sont rangées dans <dossier>/.race-studio/proxies/<id>.mp4, avec un petit
 * fichier <id>.json qui note la taille et la date de l'original pour savoir si elles sont à jour.
 */
export class ProxyQueue {
  private states = new Map<string, ProxyState>();
  private queue: ClipInfo[] = [];
  private running = false;

  constructor(
    private folder: string,
    private log: (msg: string) => void,
  ) {}

  dir(): string {
    return join(workDir(this.folder), 'proxies');
  }

  fileName(id: string): string {
    return `${id}.mp4`;
  }

  private async sourceStamp(clip: ClipInfo): Promise<string> {
    const s = await stat(join(this.folder, clip.file));
    return `${s.size}-${Math.round(s.mtimeMs)}`;
  }

  private async isUpToDate(clip: ClipInfo): Promise<boolean> {
    const out = join(this.dir(), this.fileName(clip.id));
    const meta = join(this.dir(), `${clip.id}.json`);
    if (!existsSync(out) || !existsSync(meta)) return false;
    try {
      const saved = JSON.parse(await readFile(meta, 'utf8')) as { source: string };
      return saved.source === (await this.sourceStamp(clip));
    } catch {
      return false;
    }
  }

  /** Lance la fabrication des copies manquantes ou périmées. */
  async ensure(clips: ClipInfo[]): Promise<void> {
    await mkdir(this.dir(), { recursive: true });
    for (const clip of clips) {
      const current = this.states.get(clip.id)?.status;
      if (current === 'queued' || current === 'running') continue;
      if (await this.isUpToDate(clip)) {
        this.states.set(clip.id, { status: 'ready' });
      } else {
        this.states.set(clip.id, { status: 'queued' });
        this.queue.push(clip);
      }
    }
    void this.next();
  }

  status(): Record<string, ProxyState> {
    return Object.fromEntries(this.states);
  }

  isReady(id: string): boolean {
    return this.states.get(id)?.status === 'ready';
  }

  private async next(): Promise<void> {
    if (this.running) return;
    const clip = this.queue.shift();
    if (!clip) return;
    this.running = true;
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
    } finally {
      this.running = false;
      void this.next();
    }
  }

  /** Abandonne la file (changement de projet). La copie en cours se termine quand même. */
  stop(): void {
    this.queue = [];
  }
}

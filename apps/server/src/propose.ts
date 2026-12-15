import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  buildProposePrompt,
  buildRaceSummary,
  finalizeProposal,
  montageBeats,
  snapCutsToBeats,
  normalizeAdjust,
  displaySize,
  OVERLAY_FONT_FAMILY,
  orientFilters,
  proposalSchema,
  raceMoment,
  raceTimeAt,
  SHEET_COLS,
  SHEET_INTERVAL_S,
  SHEET_ROWS,
  totalDuration,
  musicPlan,
  type ClipInfo,
} from '@race-studio/core';
import { runFfmpeg } from './ffmpeg.ts';
import { workDir, type OpenProject } from './project-store.ts';
import { registerOverlayFonts } from './render.ts';
import { createVersion, restoreVersion } from './versions.ts';
import { musicBeats } from './beats.ts';

// « Proposer des extraits » : le serveur prépare des planches d'images et un résumé de la course,
// puis lance Claude Code sans fenêtre (`claude -p`), avec le compte de l'utilisateur (son abonnement).
// Claude n'a le droit que de lire les fichiers de son dossier de travail.

export interface ProposeJob {
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** Ce qui se passe en ce moment, en mots simples. */
  phase: string;
  startedAt: number;
  finishedAt?: number;
  instruction?: string;
  /** Résultat. */
  comment?: string;
  warnings?: string[];
  segments?: number;
  duration?: number;
  versionId?: string;
  error?: string;
}

const CELL_W = 320;
const CELL_H = 180;
const LABEL_H = 38;
const GAP = 6;
const HEADER_H = 34;

/** Dossier de travail de Claude, dans le dossier de la course. */
function claudeDir(folder: string): string {
  return join(workDir(folder), 'claude');
}

/** Trouve la commande `claude` (le serveur n'a pas toujours le même PATH que le Terminal). */
function claudeCommand(): string {
  const candidates = [
    join(homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    join(homedir(), '.claude', 'local', 'claude'),
  ];
  return candidates.find((c) => existsSync(c)) ?? (process.platform === 'win32' ? 'claude.exe' : 'claude');
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export class Proposer {
  private job: ProposeJob | undefined;
  private child: ChildProcess | undefined;
  private cancelled = false;

  constructor(
    private current: () => OpenProject | undefined,
    private log: (msg: string) => void,
  ) {}

  status(): ProposeJob | null {
    return this.job ?? null;
  }

  /** Oublie le dernier résultat (quand on change de projet). */
  reset(): void {
    if (this.job?.status !== 'running') this.job = undefined;
  }

  cancel(): void {
    if (this.job?.status !== 'running') return;
    this.cancelled = true;
    this.child?.kill('SIGTERM');
  }

  start(instruction: string, model: string): ProposeJob {
    if (this.job?.status === 'running') throw Object.assign(new Error('Une proposition est déjà en cours.'), { statusCode: 409 });
    const p = this.current();
    if (!p) throw Object.assign(new Error('Aucun projet ouvert.'), { statusCode: 409 });
    this.cancelled = false;
    const job: ProposeJob = { status: 'running', phase: 'Préparation…', startedAt: Date.now(), instruction: instruction || undefined };
    this.job = job;
    void this.run(p, job, instruction, model).catch((e: unknown) => {
      job.status = this.cancelled ? 'cancelled' : 'error';
      job.error = this.cancelled ? undefined : (e as Error).message;
      job.finishedAt = Date.now();
      this.log(`Proposition en échec : ${(e as Error).message}`);
    });
    return job;
  }

  private async run(p: OpenProject, job: ProposeJob, instruction: string, model: string): Promise<void> {
    const dir = claudeDir(p.folder);
    await rm(dir, { recursive: true, force: true });
    await mkdir(join(dir, 'planches'), { recursive: true });

    // 1. Planches d'images, rush par rush.
    const sheets: Record<string, { file: string; from: number; to: number }[]> = {};
    for (const [n, clip] of p.clips.entries()) {
      if (this.cancelled) throw new Error('arrêté');
      job.phase = `Préparation des planches d'images (rush ${n + 1}/${p.clips.length})`;
      sheets[clip.id] = await this.makeSheets(p, clip, dir);
    }

    // 2. Résumé de la course et consigne.
    const target = musicPlan(
      (p.project.musics ?? []).flatMap((m) => p.audio.filter((a) => a.file === m.file).slice(0, 1).map((a) => a.duration)),
    ).total;
    const chronoLock = p.project.chronoLock !== false;
    const vertical = p.clips
      .filter((c) => {
        const d = displaySize(c.width, c.height, normalizeAdjust(p.project.clips.find((x) => x.id === c.id)?.adjust));
        return d.height > d.width;
      })
      .map((c) => c.id);
    const summary = buildRaceSummary({ name: p.project.name, clips: p.clips, offsetSec: p.project.sync.offsetSec, track: p.track, sheets, vertical });
    const sheetCount = Object.values(sheets).reduce((n, l) => n + l.length, 0);
    const prompt = buildProposePrompt({ target, chronoLock, instruction, current: p.project.segments, sheetCount });
    await writeFile(join(dir, 'resume.md'), summary);
    await writeFile(join(dir, 'consigne.md'), prompt);

    // 3. Claude Code, sans fenêtre.
    job.phase = 'Claude lit le résumé de la course…';
    const raw = await this.askClaude(dir, prompt, p.clips.map((c) => c.id), model, job);
    await writeFile(join(dir, 'reponse.json'), JSON.stringify(raw, null, 2));

    // 4. Vérification, puis enregistrement comme version et mise en place.
    job.phase = 'Vérification de la proposition…';
    const proposal = finalizeProposal(raw, p.clips, { target, chronoLock });
    if (proposal.segments.length === 0) throw new Error(`Claude n'a proposé aucun morceau utilisable. ${proposal.warnings.join(' ')}`);
    // Changements de plan calés sur les débuts de mesure de la musique (ou le temps le plus proche).
    if (target > 0) {
      try {
        job.phase = 'Calage des coupes sur le rythme de la musique…';
        const beats = await musicBeats(p);
        const list = (p.project.musics ?? []).flatMap((m) => p.audio.filter((a) => a.file === m.file).slice(0, 1).map((a) => ({ file: m.file, duration: a.duration })));
        const plan = musicPlan(list.map((m) => m.duration));
        const grid = montageBeats(list.map((m, i) => ({ start: plan.starts[i]!, duration: m.duration, beats: beats[m.file] })));
        const snap = snapCutsToBeats(proposal.segments, grid, Object.fromEntries(p.clips.map((c) => [c.id, c.duration])), { mode: 'bar', target });
        if (snap.snapped > 0) {
          proposal.segments = snap.segments;
          proposal.comment = `${proposal.comment ?? ''}${proposal.comment ? ' ' : ''}(Coupes calées sur le rythme de la musique : ${snap.snapped}.)`;
        }
      } catch (e) {
        this.log(`Calage sur le rythme impossible : ${(e as Error).message}`);
      }
    }
    const label = instruction.trim() ? `Proposition de Claude : ${instruction.trim()}` : 'Proposition de Claude';
    const version = await createVersion(p, label, {
      note: proposal.comment,
      project: { ...p.project, segments: proposal.segments },
    });
    await restoreVersion(p, version.id);

    Object.assign(job, {
      status: 'done',
      phase: 'Terminé',
      finishedAt: Date.now(),
      comment: proposal.comment,
      warnings: proposal.warnings,
      segments: proposal.segments.length,
      duration: totalDuration(proposal.segments),
      versionId: version.id,
    } satisfies Partial<ProposeJob>);
    this.log(`Proposition de Claude : ${proposal.segments.length} morceaux en ${Math.round((Date.now() - job.startedAt) / 1000)} s`);
  }

  /** Planches d'un rush : une image toutes les 5 s (tirée de la copie d'aperçu, rush redressé), légendée. */
  private async makeSheets(p: OpenProject, clip: ClipInfo, dir: string): Promise<{ file: string; from: number; to: number }[]> {
    const proxy = join(workDir(p.folder), 'proxies', `${clip.id}.mp4`);
    if (!existsSync(proxy)) throw new Error(`La copie d'aperçu de ${clip.file} n'est pas encore prête : attends la fin de leur préparation.`);
    const frames = join(dir, 'images', clip.id);
    await mkdir(frames, { recursive: true });
    const adjust = normalizeAdjust(p.project.clips.find((c) => c.id === clip.id)?.adjust);
    await runFfmpeg([
      '-y',
      '-skip_frame', 'nokey',
      '-i', proxy,
      '-vf', [...orientFilters(adjust), `fps=1/${SHEET_INTERVAL_S}:round=near`, `scale=${CELL_W}:${CELL_H}:force_original_aspect_ratio=decrease`].join(','),
      '-fps_mode', 'vfr',
      '-q:v', '4',
      join(frames, '%05d.jpg'),
    ]);
    const files = (await readdir(frames)).filter((f) => f.endsWith('.jpg')).sort();

    registerOverlayFonts();
    const perSheet = SHEET_COLS * SHEET_ROWS;
    const short = clip.id.match(/_(\d{4})_/)?.[1] ?? clip.id;
    const out: { file: string; from: number; to: number }[] = [];
    for (let s = 0; s * perSheet < files.length; s++) {
      const batch = files.slice(s * perSheet, (s + 1) * perSheet);
      const rows = Math.ceil(batch.length / SHEET_COLS);
      const w = SHEET_COLS * CELL_W + (SHEET_COLS + 1) * GAP;
      const h = HEADER_H + rows * (CELL_H + LABEL_H + GAP) + GAP;
      const canvas = createCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, w, h);
      const from = s * perSheet * SHEET_INTERVAL_S;
      const to = Math.min(clip.duration, (s * perSheet + batch.length - 1) * SHEET_INTERVAL_S);
      ctx.fillStyle = '#fff';
      ctx.font = `600 22px "${OVERLAY_FONT_FAMILY}"`;
      ctx.textBaseline = 'middle';
      ctx.fillText(`Rush ${clip.id} — de ${mmss(from)} à ${mmss(to)} (temps dans le rush)`, GAP + 4, HEADER_H / 2);
      for (const [i, f] of batch.entries()) {
        const t = (s * perSheet + i) * SHEET_INTERVAL_S;
        const x = GAP + (i % SHEET_COLS) * (CELL_W + GAP);
        const y = HEADER_H + Math.floor(i / SHEET_COLS) * (CELL_H + LABEL_H + GAP);
        const img = await loadImage(join(frames, f));
        ctx.fillStyle = '#000';
        ctx.fillRect(x, y, CELL_W, CELL_H);
        ctx.drawImage(img, x + (CELL_W - img.width) / 2, y + (CELL_H - img.height) / 2);
        ctx.fillStyle = '#ff7a1a';
        ctx.font = `700 20px "${OVERLAY_FONT_FAMILY}"`;
        ctx.textBaseline = 'top';
        ctx.fillText(`${short} · ${t} s (${mmss(t)})`, x + 2, y + CELL_H + 2);
        const moment = raceMoment(p.track, p.track && raceTimeAt(clip, t, p.project.sync.offsetSec, p.track));
        ctx.fillStyle = '#ddd';
        ctx.font = `500 16px "${OVERLAY_FONT_FAMILY}"`;
        ctx.fillText(moment, x + 2, y + CELL_H + 21);
      }
      const name = `planches/${short}_${String(s + 1).padStart(2, '0')}.jpg`;
      await writeFile(join(dir, name), await canvas.encode('jpeg', 82));
      out.push({ file: name, from, to });
    }
    return out;
  }

  /** Lance `claude -p` et renvoie la réponse structurée. */
  private askClaude(dir: string, prompt: string, clipIds: string[], model: string, job: ProposeJob): Promise<unknown> {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--json-schema', JSON.stringify(proposalSchema(clipIds)),
      '--model', model,
      '--tools', 'Read',
      '--allowedTools', 'Read',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--no-session-persistence',
    ];
    // Jamais de clé d'API : Claude Code doit utiliser le compte connecté (l'abonnement), sans surcoût.
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];

    return new Promise((resolve, reject) => {
      const child = spawn(claudeCommand(), args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
      this.child = child;
      let buf = '';
      let err = '';
      let result: { is_error?: boolean; result?: string; structured_output?: unknown; subtype?: string } | undefined;
      const seen = new Set<string>();
      child.stdout.on('data', (d: Buffer) => {
        buf += d.toString();
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as {
              type?: string;
              message?: { content?: { type: string; name?: string; input?: { file_path?: string } }[] };
            };
            if (msg.type === 'result') result = msg as typeof result;
            for (const c of msg.message?.content ?? []) {
              if (c.type === 'tool_use' && c.name === 'Read' && c.input?.file_path) {
                const f = c.input.file_path.split(/[\\/]/).pop()!;
                seen.add(f);
                const sheets = [...seen].filter((x) => x.endsWith('.jpg')).length;
                job.phase = sheets ? `Claude regarde les planches d'images (${sheets} vues)…` : `Claude lit ${f}…`;
              } else if (c.type === 'tool_use' && c.name === 'StructuredOutput') {
                job.phase = 'Claude écrit sa proposition…';
              }
            }
          } catch {
            // Ligne qui n'est pas du JSON : ignorée.
          }
        }
      });
      child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-3000)));
      child.on('error', (e: NodeJS.ErrnoException) =>
        reject(
          new Error(
            e.code === 'ENOENT'
              ? 'Claude Code est introuvable sur cet ordinateur. Installe-le (https://claude.com/claude-code) puis connecte-toi une fois en tapant « claude » dans un Terminal.'
              : e.message,
          ),
        ),
      );
      child.on('close', (code) => {
        this.child = undefined;
        if (this.cancelled) return reject(new Error('arrêté'));
        if (result && !result.is_error && result.structured_output) return resolve(result.structured_output);
        const text = `${result?.result ?? ''} ${err}`.trim();
        if (/log ?in|not logged|authenticat|\/login/i.test(text)) {
          return reject(new Error('Claude Code n\'est pas connecté à ton compte. Ouvre un Terminal, tape « claude » puis « /login », et réessaie.'));
        }
        if (/limit|quota|rate/i.test(text)) return reject(new Error(`Limite d'utilisation de ton abonnement atteinte pour le moment : ${text.slice(0, 300)}`));
        reject(new Error(`Claude Code n'a pas rendu de proposition (${result?.subtype ?? `code ${code}`}). ${text.slice(0, 400)}`));
      });
      child.stdin.end(prompt);
    });
  }
}

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { ClipInfo } from '@race-studio/core';

const run = promisify(execFile);

/** ffmpeg en cours, arrêtés si le serveur s'éteint (sinon ils continuent tout seuls). */
const running = new Set<ChildProcess>();
export function killRunningFfmpeg(): void {
  for (const p of running) p.kill('SIGKILL');
}

/**
 * Lance ffmpeg et attend la fin. `onStart` reçoit le processus (pour pouvoir l'arrêter).
 * Sortie standard renvoyée si `capture` (ex. échantillons audio bruts).
 */
export function runFfmpeg(args: string[], opts: { capture?: boolean; onStart?: (p: ChildProcess) => void } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-v', 'error', ...args], { stdio: ['ignore', opts.capture ? 'pipe' : 'ignore', 'pipe'] });
    running.add(p);
    opts.onStart?.(p);
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout?.on('data', (d: Buffer) => chunks.push(d));
    p.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-3000)));
    p.on('error', reject);
    p.on('close', (code, signal) => {
      running.delete(p);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(signal ? 'arrêté' : `ffmpeg : ${err.trim().split('\n').slice(-3).join(' ') || code}`));
    });
  });
}

/** Lance ffmpeg avec toutes ses entrées/sorties en tubes ; il est arrêté si le serveur s'éteint. */
export function spawnFfmpeg(args: string[]): ChildProcess {
  const p = spawn('ffmpeg', ['-hide_banner', '-v', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  running.add(p);
  p.on('close', () => running.delete(p));
  return p;
}

/** Options d'encodage vidéo selon l'encodeur disponible. */
export async function videoEncoderArgs(codec: 'h264' | 'hevc', bitrateMbps: number): Promise<string[]> {
  const enc = await detectEncoders();
  const name = codec === 'hevc' ? enc.hevc : enc.h264;
  const rate = ['-b:v', `${bitrateMbps}M`];
  const args = ['-c:v', name, ...rate];
  if (name.endsWith('_videotoolbox')) args.push(...(codec === 'h264' ? ['-profile:v', 'high'] : []), '-allow_sw', '1');
  else if (name.endsWith('_nvenc')) args.push('-preset', 'p5', '-maxrate', `${Math.round(bitrateMbps * 1.5)}M`, '-bufsize', `${bitrateMbps * 2}M`);
  else args.push('-preset', 'medium', '-maxrate', `${Math.round(bitrateMbps * 1.5)}M`, '-bufsize', `${bitrateMbps * 2}M`);
  // HEVC lisible par QuickTime / iPhone.
  if (codec === 'hevc') args.push('-tag:v', 'hvc1');
  return args;
}

/** Décodage matériel des rushs quand il existe (Mac). */
export async function decodeArgs(): Promise<string[]> {
  const enc = await detectEncoders();
  return enc.h264 === 'h264_videotoolbox' ? ['-hwaccel', 'videotoolbox'] : enc.h264 === 'h264_nvenc' ? ['-hwaccel', 'cuda'] : [];
}

export interface Encoders {
  h264: string;
  hevc: string;
  hardware: boolean;
}

let encodersCache: Promise<Encoders> | undefined;

/** Choisit les encodeurs : VideoToolbox (Mac), NVENC (PC), sinon logiciel. */
export function detectEncoders(): Promise<Encoders> {
  encodersCache ??= (async () => {
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-encoders']);
    const has = (name: string) => new RegExp(`\\s${name}\\s`).test(stdout);
    for (const hw of ['videotoolbox', 'nvenc']) {
      if (has(`h264_${hw}`)) {
        return { h264: `h264_${hw}`, hevc: has(`hevc_${hw}`) ? `hevc_${hw}` : 'libx265', hardware: true };
      }
    }
    return { h264: 'libx264', hevc: 'libx265', hardware: false };
  })();
  return encodersCache;
}

interface ProbeStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
}

/** Lit les infos d'un rush avec ffprobe. */
export async function probeClip(path: string, id: string, file: string): Promise<ClipInfo> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], {
    maxBuffer: 10 * 1024 * 1024,
  });
  const j = JSON.parse(stdout) as {
    format: { duration?: string; tags?: { creation_time?: string } };
    streams: ProbeStream[];
  };
  // DJI ajoute une vignette MJPEG en second flux vidéo : on prend le vrai flux.
  const video = j.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic && s.codec_name !== 'mjpeg');
  if (!video?.width || !video.height) throw new Error(`Pas de piste vidéo dans ${file}`);

  const rotation = Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0);
  const quarterTurn = Math.abs(rotation) % 180 === 90;
  const creation = j.format.tags?.creation_time;

  return {
    id,
    file,
    duration: Number(j.format.duration ?? 0),
    creationMs: creation ? Date.parse(creation) : undefined,
    fps: video.r_frame_rate && video.r_frame_rate !== '0/0' ? video.r_frame_rate : '30/1',
    width: quarterTurn ? video.height : video.width,
    height: quarterTurn ? video.width : video.height,
    codec: video.codec_name,
    hasAudio: j.streams.some((s) => s.codec_type === 'audio'),
    // Comme dans le skill race-overlay : image codée en hauteur, ou rotation d'un quart de tour.
    portrait: video.height > video.width || quarterTurn,
  };
}

/**
 * Fabrique la copie légère d'aperçu : 720p max, H.264, une image clé par seconde
 * (pour se déplacer vite), même cadence que l'original (-r explicite).
 */
export async function makeProxy(
  input: string,
  output: string,
  clip: ClipInfo,
  onProgress: (fraction: number) => void,
): Promise<void> {
  const enc = await detectEncoders();
  const fps = clip.fps;
  const [num, den] = fps.split('/').map(Number);
  const gop = Math.max(1, Math.round((num ?? 30) / (den || 1)));

  const args = [
    '-hide_banner', '-nostats', '-y',
    ...(enc.h264 === 'h264_videotoolbox' ? ['-hwaccel', 'videotoolbox'] : []),
    '-i', input,
    '-map', '0:v:0', ...(clip.hasAudio ? ['-map', '0:a:0'] : []),
    '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p',
    '-c:v', enc.h264,
    ...(enc.hardware ? ['-b:v', '5M'] : ['-preset', 'veryfast', '-crf', '23']),
    '-g', String(gop),
    '-r', fps,
    ...(clip.hasAudio ? ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000'] : []),
    '-movflags', '+faststart',
    '-progress', 'pipe:1',
    output,
  ];

  await new Promise<void>((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(p);
    let stderr = '';
    p.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    p.stdout.on('data', (d: Buffer) => {
      const m = /out_time_us=(\d+)/.exec(d.toString());
      if (m && clip.duration > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / clip.duration));
    });
    p.on('error', reject);
    p.on('close', (code) => {
      running.delete(p);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg a échoué (code ${code}) : ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

/** Durée d'un fichier audio ou vidéo, en secondes. */
export async function probeDuration(path: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error('durée illisible');
  return d;
}

/**
 * Vignettes de la frise : une image toutes les `interval` secondes, tirée de la copie d'aperçu
 * (on ne décode que les images clés, une par seconde : c'est très rapide).
 * Fichiers 00001.jpg (t = 0), 00002.jpg (t = interval)…
 */
export async function makeThumbnails(proxy: string, dir: string, interval: number): Promise<number> {
  const args = [
    '-hide_banner', '-v', 'error', '-y',
    '-skip_frame', 'nokey',
    '-i', proxy,
    '-vf', `fps=1/${interval}:round=near,scale=-2:90`,
    '-fps_mode', 'vfr',
    '-q:v', '5',
    `${dir}/%05d.jpg`,
  ];
  await new Promise<void>((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    running.add(p);
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    p.on('error', reject);
    p.on('close', (code) => {
      running.delete(p);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg (vignettes) : ${err.trim() || code}`));
    });
  });
  return (await readdir(dir)).filter((f) => f.endsWith('.jpg')).length;
}

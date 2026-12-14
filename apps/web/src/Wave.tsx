import { useEffect, useRef } from 'react';
import type { Peaks } from './api.ts';

/** Forme d'onde d'un passage [from, to] (en secondes), étirée sur `width` pixels. `gain` grossit ou réduit les crêtes. */
export function Wave(p: { peaks?: Peaks; from: number; to: number; width: number; height: number; gain: number; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Math.max(1, Math.min(16000, Math.round(p.width)));
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(p.height * dpr);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!p.peaks || p.gain <= 0) return;
    const { rate, peaks } = p.peaks;
    const span = Math.max(0.001, p.to - p.from);
    const mid = c.height / 2;
    ctx.fillStyle = p.color;
    const cols = c.width;
    for (let x = 0; x < cols; x++) {
      const a = Math.floor((p.from + (x / cols) * span) * rate);
      const b = Math.max(a + 1, Math.floor((p.from + ((x + 1) / cols) * span) * rate));
      let max = 0;
      for (let i = a; i < b && i < peaks.length; i++) max = Math.max(max, peaks[i]!);
      const h = Math.min(1, (max / 255) * p.gain) * mid;
      if (h > 0.3) ctx.fillRect(x, mid - h, 1, h * 2);
    }
  }, [p.peaks, p.from, p.to, w, p.height, p.gain, p.color]);
  return <canvas ref={ref} className="wave" style={{ width: w, height: p.height }} />;
}

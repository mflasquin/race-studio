import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react';
import {
  clipTimeToUtc,
  formatDuration,
  MIN_SEGMENT_S,
  type ClipInfo,
  type Segment,
  type Track,
} from '@race-studio/core';
import { api } from './api.ts';

export interface ThumbInfo {
  interval: number;
  count: number;
}

interface Props {
  clips: ClipInfo[];
  /** Début de chaque rush sur la frise (rushs mis bout à bout). */
  starts: number[];
  total: number;
  /** Position actuelle sur la frise. */
  position: number;
  playing: boolean;
  thumbs: Record<string, ThumbInfo>;
  track?: Track;
  offsetSec: number;
  segments: Segment[];
  overlapping: Set<string>;
  selectedId?: string;
  markIn?: number;
  onSeek: (position: number) => void;
  onSelect: (id: string | undefined) => void;
  /** Pendant un glisser (true à la fin, pour l'historique d'annulation). */
  onSegmentChange: (segment: Segment, done: boolean) => void;
}

const MAX_PPS = 40;
const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

interface Drag {
  id: string;
  mode: 'start' | 'end' | 'move';
  x0: number;
  seg: Segment;
  clipLen: number;
  moved: boolean;
}

/** Frise des rushs : règle, vignettes, altitude, extraits. Zoom : boutons ou Ctrl/Cmd + molette. */
export function Timeline(props: Props) {
  const { clips, starts, total, position, playing, thumbs, track, offsetSec, segments, overlapping, selectedId, markIn } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(800);
  const [pps, setPps] = useState(0); // pixels par seconde ; 0 = tout voir
  const drag = useRef<Drag | undefined>(undefined);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const fitPps = total > 0 ? (viewW - 2) / total : 1;
  const k = Math.max(fitPps, pps || fitPps);
  const width = Math.max(viewW - 2, total * k);
  const x = (t: number) => t * k;

  // Pendant la lecture, la frise suit la tête de lecture.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    const px = x(position);
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = px - el.clientWidth * 0.3;
  });

  function zoom(factor: number, anchorClientX?: number) {
    const el = scrollRef.current!;
    const rect = el.getBoundingClientRect();
    const anchorPx = anchorClientX !== undefined ? anchorClientX - rect.left : x(position) - el.scrollLeft;
    const anchorT = (el.scrollLeft + anchorPx) / k;
    const next = Math.min(MAX_PPS, Math.max(fitPps, k * factor));
    setPps(next <= fitPps * 1.001 ? 0 : next);
    requestAnimationFrame(() => {
      el.scrollLeft = anchorT * next - anchorPx;
    });
  }

  function onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoom(e.deltaY < 0 ? 1.25 : 0.8, e.clientX);
  }

  // Ctrl + molette : le navigateur zoomerait la page sans ce blocage.
  useEffect(() => {
    const el = scrollRef.current!;
    const block = (e: globalThis.WheelEvent) => (e.ctrlKey || e.metaKey) && e.preventDefault();
    el.addEventListener('wheel', block, { passive: false });
    return () => el.removeEventListener('wheel', block);
  }, []);

  function timeAt(clientX: number): number {
    const el = scrollRef.current!;
    return Math.min(total, Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft) / k));
  }

  function scrubStart(e: PointerEvent) {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    props.onSelect(undefined);
    props.onSeek(timeAt(e.clientX));
  }
  function scrubMove(e: PointerEvent) {
    if (e.buttons === 1 && !drag.current) props.onSeek(timeAt(e.clientX));
  }

  function segDown(e: PointerEvent, s: Segment, mode: Drag['mode']) {
    e.stopPropagation();
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const clip = clips.find((c) => c.id === s.clip);
    drag.current = { id: s.id, mode, x0: e.clientX, seg: s, clipLen: clip?.duration ?? s.end, moved: false };
    props.onSelect(s.id);
  }
  function segMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dt = (e.clientX - d.x0) / k;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
    d.moved = true;
    const s = { ...d.seg };
    if (d.mode === 'start') s.start = Math.min(Math.max(0, d.seg.start + dt), d.seg.end - MIN_SEGMENT_S);
    else if (d.mode === 'end') s.end = Math.max(Math.min(d.clipLen, d.seg.end + dt), d.seg.start + MIN_SEGMENT_S);
    else {
      const len = d.seg.end - d.seg.start;
      s.start = Math.min(Math.max(0, d.seg.start + dt), d.clipLen - len);
      s.end = s.start + len;
    }
    s.start = Math.round(s.start * 100) / 100;
    s.end = Math.round(s.end * 100) / 100;
    props.onSegmentChange(s, false);
    // On montre l'image du bord qu'on déplace.
    const clipStart = starts[clips.findIndex((c) => c.id === s.clip)] ?? 0;
    props.onSeek(clipStart + (d.mode === 'end' ? s.end - 0.05 : s.start));
  }
  function segUp() {
    const d = drag.current;
    drag.current = undefined;
    if (!d) return;
    if (d.moved) props.onSegmentChange(segments.find((s) => s.id === d.id) ?? d.seg, true);
    else {
      const clipStart = starts[clips.findIndex((c) => c.id === d.seg.clip)] ?? 0;
      props.onSeek(clipStart + d.seg.start);
    }
  }

  // Graduations : un intervalle qui laisse au moins 70 px entre deux repères.
  const tick = TICKS.find((t) => t * k >= 70) ?? 1200;
  const ticks = useMemo(() => Array.from({ length: Math.floor(total / tick) + 1 }, (_, i) => i * tick), [total, tick]);

  // Courbe d'altitude sous les vignettes (là où la montre couvre la vidéo).
  const altPath = useMemo(() => {
    if (!track?.hasAlt) return '';
    const span = Math.max(1, track.altMax - track.altMin);
    const step = Math.max(0.5, 3 / k);
    let d = '';
    clips.forEach((c, ci) => {
      if (c.creationMs === undefined) return;
      let pen = false;
      for (let t = 0; t <= c.duration; t += step) {
        const pos = (clipTimeToUtc(c.creationMs, t, offsetSec) - track.startMs) / 1000;
        const a = pos >= 0 && pos <= track.length - 1 ? track.alt[Math.floor(pos)]! : Number.NaN;
        if (Number.isNaN(a)) {
          pen = false;
          continue;
        }
        const px = x(starts[ci]! + t).toFixed(1);
        const py = (26 - ((a - track.altMin) / span) * 22).toFixed(1);
        d += `${pen ? 'L' : 'M'}${px} ${py} `;
        pen = true;
      }
    });
    return d;
  }, [track, clips, starts, offsetSec, k]);

  const segIndex = new Map(segments.map((s, i) => [s.id, i + 1]));

  return (
    <div className="timeline">
      <div className="timeline-tools">
        <button onClick={() => zoom(0.5)} disabled={!pps} title="Dézoomer">
          −
        </button>
        <button onClick={() => zoom(2)} disabled={k >= MAX_PPS} title="Zoomer (Ctrl/Cmd + molette)">
          +
        </button>
        <button onClick={() => setPps(0)} disabled={!pps}>
          Tout voir
        </button>
        <span className="muted small">Ctrl/Cmd + molette pour zoomer · glisser les bords d'un extrait pour l'ajuster</span>
      </div>
      <div className="timeline-scroll" ref={scrollRef} onWheel={onWheel}>
        <div className="timeline-inner" style={{ width }} onPointerDown={scrubStart} onPointerMove={scrubMove}>
          <div className="tl-ruler">
            {ticks.map((t) => (
              <span key={t} className="tl-tick" style={{ left: x(t) }}>
                {formatDuration(t)}
              </span>
            ))}
          </div>

          <div className="tl-thumbs">
            {clips.map((c, i) => (
              <ClipThumbs key={c.id} clip={c} left={x(starts[i]!)} k={k} info={thumbs[c.id]} />
            ))}
          </div>

          <svg className="tl-alt" width={width} height={28}>
            <path d={altPath} />
          </svg>

          <div className="tl-segments">
            {segments.map((s) => {
              const ci = clips.findIndex((c) => c.id === s.clip);
              if (ci < 0) return null;
              const left = x(starts[ci]! + s.start);
              const w = Math.max(3, x(s.end - s.start));
              const cls = ['tl-seg', s.id === selectedId && 'selected', s.filler && 'filler', overlapping.has(s.id) && 'overlap'].filter(Boolean).join(' ');
              return (
                <div
                  key={s.id}
                  className={cls}
                  style={{ left, width: w }}
                  title={`${s.label ?? 'Extrait'} · ${formatDuration(s.end - s.start)}`}
                  onPointerDown={(e) => segDown(e, s, 'move')}
                  onPointerMove={segMove}
                  onPointerUp={segUp}
                >
                  <span className="tl-seg-name">
                    {segIndex.get(s.id)}
                    {w > 60 && s.label ? ` ${s.label}` : ''}
                  </span>
                  <span className="tl-seg-edge start" onPointerDown={(e) => segDown(e, s, 'start')} onPointerMove={segMove} onPointerUp={segUp} />
                  <span className="tl-seg-edge end" onPointerDown={(e) => segDown(e, s, 'end')} onPointerMove={segMove} onPointerUp={segUp} />
                </div>
              );
            })}
          </div>

          {markIn !== undefined && <div className="tl-markin" style={{ left: x(markIn) }} title="Début marqué (I)" />}
          <div className="tl-head" style={{ left: x(position) }} />
        </div>
      </div>
    </div>
  );
}

/** Vignettes d'un rush : on n'en affiche qu'une sur n quand la frise est dézoomée. */
function ClipThumbs({ clip, left, k, info }: { clip: ClipInfo; left: number; k: number; info?: ThumbInfo }) {
  const width = clip.duration * k;
  const items: { n: number; t: number; w: number }[] = [];
  if (info) {
    const every = Math.max(1, Math.ceil(64 / (info.interval * k)));
    for (let n = 1; n <= info.count; n += every) {
      const t = (n - 1) * info.interval;
      items.push({ n, t, w: Math.min(every * info.interval, clip.duration - t) * k });
    }
  }
  return (
    <div className="tl-clip" style={{ left, width }}>
      {items.map((it) => (
        <img key={it.n} src={api.thumbUrl(clip.id, it.n)} style={{ left: it.t * k, width: it.w }} loading="lazy" draggable={false} alt="" />
      ))}
      <span className="tl-clip-name">{clip.file.replace(/\.[^.]+$/, '').replace(/^DJI_\d+_/, '')}</span>
    </div>
  );
}

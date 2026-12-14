import { useMemo, useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import {
  formatDuration,
  MIN_SEGMENT_S,
  previewStyle,
  type ClipAdjust,
  type ClipInfo,
  type Segment,
} from '@race-studio/core';
import { api } from './api.ts';
import { useZoom } from './useZoom.ts';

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
  /** Retouches de chaque rush (rotation, couleurs) pour les vignettes. */
  adjusts: Record<string, ClipAdjust | undefined>;
  segments: Segment[];
  overlapping: Set<string>;
  selectedId?: string;
  markIn?: number;
  /** Vrai quand la vidéo suit cette frise (dernière frise cliquée). */
  active: boolean;
  onSeek: (position: number) => void;
  onSelect: (id: string | undefined) => void;
  /** Pendant un glisser (true à la fin, pour l'historique d'annulation). */
  onSegmentChange: (segment: Segment, done: boolean) => void;
  /** Clic droit sur un morceau. */
  onMenu: (id: string, x: number, y: number) => void;
}

const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

interface Drag {
  id: string;
  mode: 'start' | 'end' | 'move';
  x0: number;
  seg: Segment;
  clipLen: number;
  moved: boolean;
}

/** Frise des rushs : règle, vignettes, et les morceaux gardés à leur place dans les rushs. */
export function Timeline(props: Props) {
  const { clips, starts, total, position, playing, thumbs, segments, overlapping, selectedId, markIn, active } = props;
  const drag = useRef<Drag | undefined>(undefined);
  const z = useZoom(total, position, playing && props.active);
  const { k, x } = z;

  function scrubStart(e: PointerEvent) {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    props.onSelect(undefined);
    props.onSeek(z.timeAt(e.clientX));
  }
  function scrubMove(e: PointerEvent) {
    if (e.buttons === 1 && !drag.current) props.onSeek(z.timeAt(e.clientX));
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

  const segIndex = new Map(segments.map((s, i) => [s.id, i + 1]));

  return (
    <div className={`timeline${active ? ' active' : ''}`}>
      <FriseHeader title="Rushs" active={active} zoom={z}>
        <kbd>I</kbd> / <kbd>O</kbd> pour garder un morceau · glisser ses bords pour l'ajuster
      </FriseHeader>
      <div className="timeline-scroll" ref={z.scrollRef} onWheel={z.onWheel}>
        <div className="timeline-inner" style={{ width: z.width }} onPointerDown={scrubStart} onPointerMove={scrubMove}>
          <div className="tl-ruler">
            {ticks.map((t) => (
              <span key={t} className="tl-tick" style={{ left: x(t) }}>
                {formatDuration(t)}
              </span>
            ))}
          </div>

          <div className="tl-thumbs">
            {clips.map((c, i) => (
              <ClipThumbs key={c.id} clip={c} left={x(starts[i]!)} k={k} info={thumbs[c.id]} adjust={props.adjusts[c.id]} />
            ))}
          </div>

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
                  onContextMenu={(e) => {
                    e.preventDefault();
                    props.onMenu(s.id, e.clientX, e.clientY);
                  }}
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

/** Titre d'une frise et ses boutons de zoom. */
export function FriseHeader(p: { title: string; active: boolean; zoom: ReturnType<typeof useZoom>; children?: ReactNode }) {
  return (
    <div className="timeline-tools">
      <span className={`frise-title${p.active ? ' active' : ''}`} title={p.active ? 'La vidéo suit cette frise' : 'Clique dans la frise pour que la vidéo la suive'}>
        {p.title}
      </span>
      <button onClick={p.zoom.zoomOut} disabled={!p.zoom.canZoomOut} title="Dézoomer">
        −
      </button>
      <button onClick={p.zoom.zoomIn} disabled={!p.zoom.canZoomIn} title="Zoomer (Ctrl/Cmd + molette)">
        +
      </button>
      <button onClick={p.zoom.fit} disabled={!p.zoom.canZoomOut}>
        Tout voir
      </button>
      <span className="muted small">{p.children}</span>
    </div>
  );
}

/** Vignettes d'un rush : on n'en affiche qu'une sur n quand la frise est dézoomée. */
export function ClipThumbs({ clip, left, k, info, adjust }: { clip: ClipInfo; left: number; k: number; info?: ThumbInfo; adjust?: ClipAdjust }) {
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
        <Thumb key={it.n} src={api.thumbUrl(clip.id, it.n)} left={it.t * k} width={it.w} height={56} adjust={adjust} />
      ))}
      <span className="tl-clip-name">{clip.file.replace(/\.[^.]+$/, '').replace(/^DJI_\d+_/, '')}</span>
    </div>
  );
}

/** Une vignette, tournée et colorée comme le rush (dans une case qui coupe ce qui dépasse). */
export function Thumb({ src, left, width, height, adjust }: { src: string; left: number; width: number; height: number; adjust?: ClipAdjust }) {
  const st = previewStyle(adjust ? { ...adjust, tilt: undefined } : undefined, width, height);
  const quarter = adjust?.rotate === 90 || adjust?.rotate === 270;
  // Un quart de tour : on agrandit pour que l'image tournée couvre toute la case.
  const zoom = quarter ? Math.max(width / height, height / width) : 1;
  const img: CSSProperties = { transform: st.transform === 'none' && zoom === 1 ? undefined : `${zoom !== 1 ? `scale(${zoom.toFixed(3)}) ` : ''}${st.transform === 'none' ? '' : st.transform}`, filter: st.filter === 'none' ? undefined : st.filter };
  return (
    <span className="thumb" style={{ left, width }}>
      <img src={src} style={img} loading="lazy" draggable={false} alt="" />
    </span>
  );
}

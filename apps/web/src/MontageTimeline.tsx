import { useRef, useState, type PointerEvent } from 'react';
import { formatDuration, MIN_SEGMENT_S, montageStarts, segmentDuration, totalDuration, type ClipAdjust, type ClipInfo, type Segment } from '@race-studio/core';
import { api, type Peaks } from './api.ts';
import { Wave } from './Wave.tsx';
import { FriseHeader, Thumb, type ThumbInfo } from './Timeline.tsx';
import { useZoom } from './useZoom.ts';

interface Props {
  segments: Segment[];
  clips: ClipInfo[];
  thumbs: Record<string, ThumbInfo>;
  adjusts: Record<string, ClipAdjust | undefined>;
  overlapping: Set<string>;
  selectedId?: string;
  /** Musiques à la suite, avec leur début dans le montage. */
  musics: { file: string; duration: number; start: number; volume: number }[];
  /** Formes d'onde : clé `clip:<id>` ou `music:<fichier>`. */
  peaks: Record<string, Peaks>;
  musicTotal: number;
  /** Temps et débuts de mesure des musiques, dans le temps du montage. */
  beats?: { beats: number[]; downbeats: number[] };
  /** Tête de lecture dans le montage (absente si la vidéo n'est pas sur un morceau gardé). */
  position?: number;
  playing: boolean;
  active: boolean;
  chronoLock: boolean;
  onSeek: (montageTime: number) => void;
  onSelect: (id: string | undefined) => void;
  /** Bord d'un morceau tiré (true à la fin du geste). */
  onTrim: (segment: Segment, edge: 'start' | 'end', done: boolean) => void;
  onMove: (from: number, to: number) => void;
  onLockedMove: () => void;
  /** Clic droit sur un morceau. */
  onMenu: (id: string, x: number, y: number) => void;
}

const TICKS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

interface Drag {
  index: number;
  mode: 'start' | 'end' | 'move';
  x0: number;
  seg: Segment;
  clipLen: number;
  moved: boolean;
}

/** Frise du montage : les morceaux gardés mis bout à bout, et les musiques dessous. */
export function MontageTimeline(p: Props) {
  const { segments, clips, thumbs, overlapping, selectedId, musics } = p;
  const total = totalDuration(segments);
  const span = Math.max(total, p.musicTotal, 10);
  const z = useZoom(span, p.position, p.playing && p.active);
  const { k, x } = z;
  const drag = useRef<Drag | undefined>(undefined);
  const [dropAt, setDropAt] = useState<number>();
  const starts = montageStarts(segments);

  function scrubStart(e: PointerEvent) {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    p.onSelect(undefined);
    p.onSeek(z.timeAt(e.clientX));
  }
  function scrubMove(e: PointerEvent) {
    if (e.buttons === 1 && !drag.current) p.onSeek(z.timeAt(e.clientX));
  }

  function segDown(e: PointerEvent, index: number, mode: Drag['mode']) {
    e.stopPropagation();
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const seg = segments[index]!;
    drag.current = { index, mode, x0: e.clientX, seg, clipLen: clips.find((c) => c.id === seg.clip)?.duration ?? seg.end, moved: false };
    p.onSelect(seg.id);
  }

  function segMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 4) return;
    if (!d.moved && d.mode === 'move' && p.chronoLock) {
      drag.current = undefined;
      p.onLockedMove();
      return;
    }
    d.moved = true;
    // Déplacement en secondes du montage, converti en secondes du rush selon la vitesse du morceau.
    const dt = ((e.clientX - d.x0) / k) * (d.seg.speed ?? 1);
    if (d.mode === 'move') {
      // Place d'arrivée : avant le premier morceau dont le milieu est après le pointeur.
      const t = z.timeAt(e.clientX);
      let to = 0;
      segments.forEach((s, i) => {
        if (i !== d.index && starts[i]! + segmentDuration(s) / 2 < t) to++;
      });
      setDropAt(to);
      return;
    }
    const s = { ...d.seg };
    if (d.mode === 'start') s.start = Math.min(Math.max(0, d.seg.start + dt), d.seg.end - MIN_SEGMENT_S);
    else s.end = Math.max(Math.min(d.clipLen, d.seg.end + dt), d.seg.start + MIN_SEGMENT_S);
    s.start = Math.round(s.start * 100) / 100;
    s.end = Math.round(s.end * 100) / 100;
    p.onTrim(s, d.mode, false);
  }

  function segUp(e: PointerEvent) {
    const d = drag.current;
    drag.current = undefined;
    const to = dropAt;
    setDropAt(undefined);
    if (!d) return;
    if (!d.moved) return p.onSeek(z.timeAt(e.clientX));
    if (d.mode === 'move') {
      if (to !== undefined && to !== d.index) p.onMove(d.index, to);
      return;
    }
    const s = segments.find((x) => x.id === d.seg.id);
    if (s) p.onTrim(s, d.mode, true);
  }

  const tick = TICKS.find((t) => t * k >= 70) ?? 1200;
  const ticks = Array.from({ length: Math.floor(span / tick) + 1 }, (_, i) => i * tick);

  // Position du trait d'insertion pendant un déplacement.
  let dropX: number | undefined;
  if (dropAt !== undefined && drag.current) {
    const others = segments.filter((_, i) => i !== drag.current!.index);
    dropX = x(others.slice(0, dropAt).reduce((a, s) => a + segmentDuration(s), 0));
  }

  return (
    <div className={`timeline${p.active ? ' active' : ''}`}>
      <FriseHeader title="Montage" active={p.active} zoom={z}>
        {p.chronoLock ? 'ordre chronologique (décoche-le à droite pour réordonner)' : 'glisser un morceau pour changer sa place'} · bords pour
        raccourcir ou allonger
      </FriseHeader>
      <div className="timeline-scroll" ref={z.scrollRef} onWheel={z.onWheel}>
        <div className="timeline-inner montage-inner" style={{ width: z.width }} onPointerDown={scrubStart} onPointerMove={scrubMove}>
          <div className="tl-ruler">
            {ticks.map((t) => (
              <span key={t} className="tl-tick" style={{ left: x(t) }}>
                {formatDuration(t)}
              </span>
            ))}
          </div>

          <div className="mt-segments">
            {segments.length === 0 && <span className="mt-empty">Les morceaux gardés dans les rushs viennent s'aligner ici, à la suite.</span>}
            {segments.map((s, i) => {
              const w = Math.max(3, x(segmentDuration(s)));
              const cls = [
                'mt-seg',
                s.id === selectedId && 'selected',
                s.filler && 'filler',
                overlapping.has(s.id) && 'overlap',
                drag.current?.mode === 'move' && drag.current.index === i && dropAt !== undefined && 'moving',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <div
                  key={s.id}
                  className={cls}
                  style={{ left: x(starts[i]!), width: w }}
                  title={`${i + 1}. ${s.label ?? 'Morceau'} · ${formatDuration(segmentDuration(s))}${s.filler ? ' · bouche-trou' : ''}`}
                  onPointerDown={(e) => segDown(e, i, 'move')}
                  onPointerMove={segMove}
                  onPointerUp={segUp}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    p.onMenu(s.id, e.clientX, e.clientY);
                  }}
                >
                  <SegThumbs seg={s} k={k} info={thumbs[s.clip]} adjust={p.adjusts[s.clip]} />
                  <span className="mt-seg-name">
                    {i + 1}
                    {w > 70 && s.label ? ` ${s.label}` : ''}
                  </span>
                  {(s.speed ?? 1) !== 1 && <span className="mt-speed">×{String(s.speed).replace('.', ',')}</span>}
                  <span className="tl-seg-edge start" onPointerDown={(e) => segDown(e, i, 'start')} onPointerMove={segMove} onPointerUp={segUp} />
                  <span className="tl-seg-edge end" onPointerDown={(e) => segDown(e, i, 'end')} onPointerMove={segMove} onPointerUp={segUp} />
                </div>
              );
            })}
            {dropX !== undefined && <div className="mt-drop" style={{ left: dropX }} />}
          </div>

          <div className="mt-orig" title="Son des rushs">
            {segments.map((s, i) => (
              <div key={s.id} className={`mt-orig-seg${(s.volume ?? 1) === 0 ? ' muted' : ''}`} style={{ left: x(starts[i]!), width: x(segmentDuration(s)) }}>
                <Wave
                  peaks={p.peaks[`clip:${s.clip}`]}
                  from={s.start}
                  to={s.end}
                  width={x(segmentDuration(s))}
                  height={22}
                  gain={s.volume ?? 1}
                  color="rgba(140, 180, 255, 0.85)"
                />
              </div>
            ))}
          </div>

          <div className="mt-music">
            {musics.length === 0 && <span className="mt-empty">Pas de musique : ajoute-en dans l'onglet Montage, à droite.</span>}
            {musics.map((m, i) => (
              <div key={`${m.file}-${i}`} className="mt-track" style={{ left: x(m.start), width: x(m.duration) }} title={`${m.file} · ${formatDuration(m.duration)}`}>
                <Wave peaks={p.peaks[`music:${m.file}`]} from={0} to={m.duration} width={x(m.duration)} height={28} gain={m.volume} color="rgba(62, 207, 142, 0.75)" />
                <span>♪ {m.file.replace(/\.[^.]+$/, '')}</span>
              </div>
            ))}
            {p.beats && x(p.beats.beats[1]! - p.beats.beats[0]!) >= 4 && (
              <div className="mt-beats" aria-hidden>
                {p.beats.beats.map((b) => (
                  <span key={b} className="mt-beat" style={{ left: x(b) }} />
                ))}
              </div>
            )}
            {p.beats && (
              <div className="mt-beats" aria-hidden title="Débuts de mesure de la musique">
                {p.beats.downbeats.map((b) => (
                  <span key={b} className="mt-beat bar" style={{ left: x(b) }} />
                ))}
              </div>
            )}
            {segments.map((s, i) =>
              s.duck ? (
                <div key={s.id} className="mt-duck" style={{ left: x(starts[i]!), width: x(segmentDuration(s)) }} title="Musique baissée pendant ce morceau" />
              ) : null,
            )}
          </div>

          {p.musicTotal > 0 && <div className="mt-end" style={{ left: x(total) }} title="Fin du montage" />}
          {p.position !== undefined && <div className="tl-head" style={{ left: x(p.position) }} />}
        </div>
      </div>
    </div>
  );
}

/** Vignettes d'un morceau, prises dans son rush entre son début et sa fin. */
function SegThumbs({ seg, k, info, adjust }: { seg: Segment; k: number; info?: ThumbInfo; adjust?: ClipAdjust }) {
  if (!info) return null;
  const dur = segmentDuration(seg);
  const step = Math.max(info.interval, 64 / k);
  const items: { n: number; left: number; w: number }[] = [];
  for (let t = 0; t < dur; t += step) {
    const n = Math.min(info.count, Math.floor((seg.start + t * (seg.speed ?? 1)) / info.interval) + 1);
    items.push({ n, left: t * k, w: Math.min(step, dur - t) * k });
  }
  return (
    <>
      {items.map((it) => (
        <Thumb key={it.left} src={api.thumbUrl(seg.clip, it.n)} left={it.left} width={it.w} height={52} adjust={adjust} />
      ))}
    </>
  );
}

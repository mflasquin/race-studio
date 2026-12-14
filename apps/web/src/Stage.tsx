import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  drawOverlay,
  drawTitle,
  FORMATS,
  OVERLAY_FONT_FAMILY,
  OVERLAY_FONT_WEIGHTS,
  WIDGET_LABELS,
  type Ctx2D,
  type FormatId,
  type Metrics,
  type TitleCard,
  type Track,
  type WidgetBox,
} from '@race-studio/core';

interface Props {
  format: FormatId;
  boxes: WidgetBox[];
  track?: Track;
  metrics?: Metrics;
  editing: boolean;
  onBoxesChange: (boxes: WidgetBox[]) => void;
  /** Titre d'ouverture et instant du montage (absent hors du montage). */
  title?: TitleCard;
  titleT?: number;
  logo?: HTMLImageElement;
  /** La vidéo (ou le message d'attente), recadrée au format. */
  children: ReactNode;
}

// La police des widgets doit être chargée avant de dessiner, sinon le navigateur en prend une autre.
const fontsLoaded = Promise.all(OVERLAY_FONT_WEIGHTS.map((w) => document.fonts.load(`${w} 20px "${OVERLAY_FONT_FAMILY}"`)));

/** Image au format d'export : la vidéo, les widgets par-dessus, et les poignées de placement. */
export function Stage({ format, boxes, track, metrics, editing, onBoxesChange, children, title, titleT, logo }: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [fontsReady, setFontsReady] = useState(false);
  const f = FORMATS[format];

  useEffect(() => {
    void fontsLoaded.then(() => setFontsReady(true));
  }, []);

  // Plus grande image au bon format qui tient dans la place disponible.
  useLayoutEffect(() => {
    const el = outerRef.current!;
    const fit = () => {
      const aw = el.clientWidth;
      const ah = el.clientHeight;
      const ratio = f.width / f.height;
      const w = Math.min(aw, ah * ratio);
      setSize({ w: Math.floor(w), h: Math.floor(w / ratio) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [f.width, f.height]);

  // Dessin des widgets (le même code que l'export).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.w) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.w * dpr);
    const h = Math.round(size.h * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);
    if (track && metrics && fontsReady) drawOverlay(ctx as unknown as Ctx2D, w, h, boxes, track, metrics);
    if (fontsReady && titleT !== undefined)
      drawTitle(ctx as unknown as Ctx2D, w, h, titleT, title, logo && logo.naturalWidth ? { img: logo, width: logo.naturalWidth, height: logo.naturalHeight } : undefined);
  }, [size, track, metrics, boxes, fontsReady, title, titleT, logo]);

  return (
    <div className="stage-outer" ref={outerRef}>
      <div className="frame" style={{ width: size.w, height: size.h }}>
        {children}
        <canvas ref={canvasRef} className="overlay" />
        {editing && <Handles boxes={boxes} frame={size} onChange={onBoxesChange} />}
      </div>
    </div>
  );
}

interface Drag {
  index: number;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  box: WidgetBox;
}

const MIN = 0.03;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Cadres déplaçables (glisser) et redimensionnables (coin en bas à droite, Maj = garder les proportions). */
function Handles({ boxes, frame, onChange }: { boxes: WidgetBox[]; frame: { w: number; h: number }; onChange: (b: WidgetBox[]) => void }) {
  const drag = useRef<Drag | undefined>(undefined);

  function start(e: PointerEvent, index: number, mode: Drag['mode']) {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { index, mode, startX: e.clientX, startY: e.clientY, box: boxes[index]! };
  }

  function move(e: PointerEvent) {
    const d = drag.current;
    if (!d || !frame.w) return;
    const dx = (e.clientX - d.startX) / frame.w;
    const dy = (e.clientY - d.startY) / frame.h;
    const b = { ...d.box };
    if (d.mode === 'move') {
      b.x = clamp(d.box.x + dx, 0, 1 - b.w);
      b.y = clamp(d.box.y + dy, 0, 1 - b.h);
    } else {
      b.w = clamp(d.box.w + dx, MIN, 1 - b.x);
      b.h = e.shiftKey ? clamp((b.w * d.box.h) / d.box.w, MIN, 1 - b.y) : clamp(d.box.h + dy, MIN, 1 - b.y);
    }
    onChange(boxes.map((x, i) => (i === d.index ? b : x)));
  }

  function end() {
    drag.current = undefined;
  }

  return (
    <div className="handles" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      {boxes.map((b, i) =>
        b.visible ? (
          <div
            key={b.kind}
            className="handle"
            style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
            onPointerDown={(e) => start(e, i, 'move')}
            onPointerMove={move}
            onPointerUp={end}
            title={`${WIDGET_LABELS[b.kind]} : glisser pour déplacer`}
          >
            <span className="handle-name">{WIDGET_LABELS[b.kind]}</span>
            <span className="handle-resize" onPointerDown={(e) => start(e, i, 'resize')} title="Redimensionner (Maj : garder les proportions)" />
          </div>
        ) : null,
      )}
    </div>
  );
}

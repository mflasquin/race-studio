import { useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from 'react';

const MAX_PPS = 40;

/**
 * Zoom d'une frise : boutons ou Ctrl/Cmd + molette, « tout voir » par défaut.
 * `position` : tête de lecture (suivie pendant la lecture), absente si elle n'est pas sur cette frise.
 */
export function useZoom(total: number, position: number | undefined, playing: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(800);
  const [pps, setPps] = useState(0); // pixels par seconde ; 0 = tout voir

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
    if (!el || !playing || position === undefined) return;
    const px = position * k;
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = px - el.clientWidth * 0.3;
  });

  function zoom(factor: number, anchorClientX?: number) {
    const el = scrollRef.current!;
    const rect = el.getBoundingClientRect();
    const anchorPx =
      anchorClientX !== undefined ? anchorClientX - rect.left : position !== undefined ? position * k - el.scrollLeft : el.clientWidth / 2;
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

  /** Instant de la frise sous le pointeur. */
  function timeAt(clientX: number): number {
    const el = scrollRef.current!;
    return Math.min(total, Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft) / k));
  }

  return {
    scrollRef,
    k,
    width,
    x,
    timeAt,
    onWheel,
    zoomIn: () => zoom(2),
    zoomOut: () => zoom(0.5),
    fit: () => setPps(0),
    canZoomIn: k < MAX_PPS,
    canZoomOut: pps > 0,
  };
}

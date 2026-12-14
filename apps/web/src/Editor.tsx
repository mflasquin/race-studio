import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  buildTrack,
  clipTimeToUtc,
  defaultLayout,
  FORMAT_IDS,
  FORMATS,
  metricsAt,
  resolveLayout,
  WIDGET_LABELS,
  type FormatId,
  type WidgetBox,
  formatDuration,
  formatOffset,
  offsetFromMarker,
  recordAt,
  type Activity,
  type ClipInfo,
  type Project,
  type ProxyState,
} from '@race-studio/core';
import { api, type ProjectView } from './api.ts';
import { Stage } from './Stage.tsx';

interface Props {
  view: ProjectView;
  onClose: () => void;
  onReload: () => Promise<void>;
}

const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const utcTimeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function Editor({ view, onClose, onReload }: Props) {
  const { clips } = view;
  const [project, setProject] = useState<Project>(view.project);
  const [activity, setActivity] = useState<Activity>();
  const [proxies, setProxies] = useState<Record<string, ProxyState>>({});
  const [clipIndex, setClipIndex] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSeek = useRef<number | undefined>(undefined);
  const wantPlay = useRef(false);

  const clip = clips[clipIndex];
  const offsetSec = project.sync.offsetSec;

  // Position de chaque rush sur la frise (les rushs sont mis bout à bout).
  const starts = useMemo(() => {
    let acc = 0;
    return clips.map((c) => {
      const s = acc;
      acc += c.duration;
      return s;
    });
  }, [clips]);
  const total = clips.reduce((s, c) => s + c.duration, 0);

  // Données de la montre.
  useEffect(() => {
    if (view.activity) api.activity().then(setActivity).catch(() => undefined);
  }, [view.activity]);

  // Valeurs des widgets seconde par seconde (même calcul que l'export).
  const track = useMemo(() => (activity ? buildTrack(activity) : undefined), [activity]);

  // Mise en page des widgets pour le format choisi.
  const format: FormatId = project.previewFormat ?? 'landscape';
  const boxes = useMemo(() => resolveLayout(project.layouts, format), [project.layouts, format]);
  const setBoxes = (next: WidgetBox[]) => setProject((p) => ({ ...p, layouts: { ...p.layouts, [format]: next } }));
  const setFormat = (f: FormatId) => setProject((p) => ({ ...p, previewFormat: f }));

  // Suivi des copies d'aperçu tant qu'elles ne sont pas toutes prêtes.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { states } = await api.proxies();
        if (stop) return;
        setProxies(states);
        const pending = Object.values(states).some((s) => s.status === 'queued' || s.status === 'running');
        if (pending) timer = setTimeout(poll, 1000);
      } catch {
        if (!stop) timer = setTimeout(poll, 3000);
      }
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  // Enregistrement du projet (calage), un peu après la dernière modification.
  const firstSave = useRef(true);
  useEffect(() => {
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const t = setTimeout(() => void api.save(project).catch(() => undefined), 400);
    return () => clearTimeout(t);
  }, [project]);

  const ready = clip ? proxies[clip.id]?.status === 'ready' : false;

  const goTo = useCallback(
    (index: number, at: number, play = wantPlay.current) => {
      const i = Math.max(0, Math.min(clips.length - 1, index));
      wantPlay.current = play;
      if (i === clipIndex && videoRef.current && ready) {
        videoRef.current.currentTime = at;
        setTime(at);
        return;
      }
      pendingSeek.current = at;
      setClipIndex(i);
      setTime(at);
    },
    [clipIndex, clips.length, ready],
  );

  const seekGlobal = useCallback(
    (t: number) => {
      const g = Math.max(0, Math.min(total - 0.01, t));
      let i = starts.findLastIndex((s) => s <= g);
      if (i < 0) i = 0;
      goTo(i, g - starts[i]!);
    },
    [goTo, starts, total],
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !ready) return;
    if (v.paused) void v.play();
    else v.pause();
  }, [ready]);

  // Raccourcis : espace = lecture/pause, flèches = ±5 s (Maj : ±1 s).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const global = (starts[clipIndex] ?? 0) + time;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        const step = (e.shiftKey ? 1 : 5) * (e.code === 'ArrowLeft' ? -1 : 1);
        seekGlobal(global + step);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clipIndex, seekGlobal, starts, time, togglePlay]);

  // Affichage fluide du temps pendant la lecture.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      if (videoRef.current) setTime(videoRef.current.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  function onLoaded() {
    const v = videoRef.current;
    if (!v) return;
    if (pendingSeek.current !== undefined) {
      v.currentTime = pendingSeek.current;
      pendingSeek.current = undefined;
    }
    if (wantPlay.current) void v.play();
  }

  function onEnded() {
    if (clipIndex < clips.length - 1) goTo(clipIndex + 1, 0, true);
    else setPlaying(false);
  }

  // --- Calage ---
  const setOffset = (offset: number, marker?: Project['sync']['marker']) =>
    setProject((p) => ({ ...p, sync: { offsetSec: Math.round(offset * 1000) / 1000, marker: marker ?? p.sync.marker } }));

  function markStart() {
    if (!clip?.creationMs || !view.activity) return;
    const at = Math.round(time * 100) / 100;
    setOffset(offsetFromMarker(clip.creationMs, at, view.activity.startMs), { clipId: clip.id, atSec: at, label: 'Départ' });
  }

  function goToMarker() {
    const m = project.sync.marker;
    if (!m) return;
    const i = clips.findIndex((c) => c.id === m.clipId);
    if (i >= 0) goTo(i, m.atSec, false);
  }

  // Ce que dit la montre à l'instant affiché.
  const camMs = clip?.creationMs !== undefined ? clip.creationMs + time * 1000 : undefined;
  const realMs = clip?.creationMs !== undefined ? clipTimeToUtc(clip.creationMs, time, offsetSec) : undefined;
  const rec = activity && realMs !== undefined ? recordAt(activity, realMs) : undefined;
  const sinceStart = view.activity && realMs !== undefined ? (realMs - view.activity.startMs) / 1000 : undefined;

  // Pendant le placement, on montre les widgets même avant le départ.
  const metrics = track && realMs !== undefined ? metricsAt(track, realMs, editing) : undefined;

  function openCheckFrame() {
    if (!clip) return;
    const q = new URLSearchParams({ clip: clip.id, t: time.toFixed(3), format });
    window.open(`/api/check-frame.png?${q}`, '_blank');
  }

  const global = (starts[clipIndex] ?? 0) + time;
  const proxyState = clip ? proxies[clip.id] : undefined;
  const readyCount = Object.values(proxies).filter((s) => s.status === 'ready').length;

  return (
    <div className="editor">
      <header className="topbar">
        <strong>{project.name}</strong>
        <span className="muted">{view.folder}</span>
        <span className="spacer" />
        {readyCount < clips.length && (
          <span className="muted">
            Copies d'aperçu : {readyCount}/{clips.length}
          </span>
        )}
        <button onClick={() => void onReload()}>Recharger</button>
        <button onClick={onClose}>Changer de projet</button>
      </header>

      <section className="stage">
        <Stage format={format} boxes={boxes} track={track} metrics={metrics} editing={editing} onBoxesChange={setBoxes}>
          {clip && ready ? (
            <video
              key={clip.id}
              ref={videoRef}
              src={api.proxyUrl(clip.id)}
              onLoadedMetadata={onLoaded}
              onPlay={() => setPlaying(true)}
              onPause={() => {
                setPlaying(false);
                if (videoRef.current) setTime(videoRef.current.currentTime);
              }}
              onSeeked={() => videoRef.current && setTime(videoRef.current.currentTime)}
              onEnded={onEnded}
              onClick={togglePlay}
              preload="auto"
            />
          ) : (
            <div className="placeholder">
              {!clip
                ? 'Aucun rush dans ce dossier.'
                : proxyState?.status === 'error'
                  ? `La copie d'aperçu a échoué : ${proxyState.message}`
                  : proxyState?.status === 'running'
                    ? `Préparation de l'aperçu de ${clip.file}… ${Math.round(proxyState.progress * 100)} %`
                    : `En attente de la copie d'aperçu de ${clip.file}…`}
            </div>
          )}
        </Stage>

        <div className="transport">
          <button onClick={togglePlay} disabled={!ready} className="play">
            {playing ? 'Pause' : 'Lecture'}
          </button>
          <span className="timecode">
            {formatDuration(global)} / {formatDuration(total)}
          </span>
          <span className="muted">
            {clip?.file} · {formatDuration(time)}
          </span>
        </div>

        <Strip
          clips={clips}
          starts={starts}
          total={total}
          global={global}
          proxies={proxies}
          activity={view.activity}
          offsetSec={offsetSec}
          marker={project.sync.marker}
          onSeek={seekGlobal}
        />
      </section>

      <aside className="side">
        <section className="panel">
          <h2>Widgets</h2>
          <div className="formats">
            {FORMAT_IDS.map((f) => (
              <button key={f} className={f === format ? 'selected' : ''} onClick={() => setFormat(f)}>
                {FORMATS[f].label}
              </button>
            ))}
          </div>
          <p className="muted small">Chaque format a sa propre mise en page. L'aperçu recadre la vidéo au centre.</p>
          <ul className="widget-list">
            {boxes.map((b, i) => (
              <li key={b.kind}>
                <label>
                  <input
                    type="checkbox"
                    checked={b.visible}
                    onChange={(e) => setBoxes(boxes.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))}
                  />
                  {WIDGET_LABELS[b.kind]}
                </label>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className={editing ? 'primary' : ''} onClick={() => setEditing((v) => !v)}>
              {editing ? 'Terminer le placement' : 'Placer les widgets'}
            </button>
            <button onClick={() => setBoxes(defaultLayout(format))}>Par défaut</button>
          </div>
          {editing && (
            <p className="muted small">Glisse un widget pour le déplacer, tire son coin en bas à droite pour le redimensionner (Maj : garder les proportions).</p>
          )}
          <button className="link small" onClick={openCheckFrame} disabled={!clip}>
            Voir l'image d'export à cet instant
          </button>
        </section>

        <section className="panel">
          <h2>À cet instant</h2>
          <dl className="facts">
            <dt>Horloge caméra</dt>
            <dd>{camMs !== undefined ? utcTimeFmt.format(camMs) : '—'}</dd>
            <dt>Heure réelle (montre)</dt>
            <dd className="big">{realMs !== undefined ? timeFmt.format(realMs) : '—'}</dd>
            <dt>Temps de course</dt>
            <dd className="big">
              {sinceStart === undefined
                ? '—'
                : sinceStart < 0
                  ? `départ dans ${formatDuration(-sinceStart)}`
                  : view.activity && realMs! > view.activity.endMs
                    ? 'après l’arrivée'
                    : formatDuration(sinceStart)}
            </dd>
            <dt>Distance</dt>
            <dd>{rec?.dist !== undefined ? `${(rec.dist / 1000).toFixed(2)} km` : '—'}</dd>
            <dt>Cardio</dt>
            <dd>{rec?.hr !== undefined ? `${rec.hr} bpm` : '—'}</dd>
            <dt>Altitude</dt>
            <dd>{rec?.alt !== undefined ? `${Math.round(rec.alt)} m` : '—'}</dd>
          </dl>
        </section>

        <section className="panel">
          <h2>Calage caméra / montre</h2>
          <p className="muted small">
            Mets la vidéo pile sur le départ, puis clique sur « Le départ est ici ». Le décalage est calculé pour que cet instant tombe au
            début de l'activité de la montre.
          </p>
          <button className="primary" onClick={markStart} disabled={!ready || !view.activity || !clip?.creationMs}>
            Le départ est ici
          </button>
          <div className="offset">
            <span>Décalage</span>
            <input
              type="number"
              step="0.1"
              value={offsetSec}
              onChange={(e) => setOffset(Number(e.target.value) || 0)}
            />
            <span className="muted">s</span>
          </div>
          <div className="nudges">
            {[-10, -1, -0.1, 0.1, 1, 10].map((d) => (
              <button key={d} onClick={() => setOffset(offsetSec + d)}>
                {d > 0 ? `+${d}` : d}
              </button>
            ))}
          </div>
          <p className="muted small">soit {formatOffset(offsetSec)} sur l'heure de la caméra</p>
          {project.sync.marker && (
            <p className="small">
              Repère : {project.sync.marker.label} à {formatDuration(project.sync.marker.atSec)} dans{' '}
              {clips.find((c) => c.id === project.sync.marker!.clipId)?.file ?? project.sync.marker.clipId}{' '}
              <button className="link" onClick={goToMarker}>
                y aller
              </button>
            </p>
          )}
        </section>

        <section className="panel">
          <h2>Montre</h2>
          {view.activity ? (
            <p className="small">
              {project.fit}
              <br />
              {dateFmt.format(view.activity.startMs)}
              <br />
              {timeFmt.format(view.activity.startMs)} → {timeFmt.format(view.activity.endMs)} ·{' '}
              {formatDuration((view.activity.endMs - view.activity.startMs) / 1000)} ·{' '}
              {(view.activity.totalDistanceM / 1000).toFixed(2)} km
            </p>
          ) : (
            <p className="small muted">Pas de .fit.</p>
          )}
        </section>

        <section className="panel">
          <h2>Rushs</h2>
          <ul className="clips">
            {clips.map((c, i) => (
              <li key={c.id} className={i === clipIndex ? 'active' : ''}>
                <button className="link" onClick={() => goTo(i, 0, false)}>
                  {c.file}
                </button>
                <span className="muted small">
                  {formatDuration(c.duration)} · {c.width}×{c.height} · {fpsLabel(c.fps)} i/s · {c.codec.toUpperCase()}
                  {c.portrait && <span className="tag">portrait</span>}
                </span>
                <ProxyBadge state={proxies[c.id]} />
              </li>
            ))}
          </ul>
          {project.music && <p className="small">Musique : {project.music}</p>}
        </section>

        {view.warnings.length > 0 && (
          <section className="panel">
            <h2>À noter</h2>
            <ul className="small warnings">
              {view.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}

function fpsLabel(fps: string): string {
  const [n, d] = fps.split('/').map(Number);
  return ((n ?? 0) / (d || 1)).toFixed(2).replace(/\.?0+$/, '');
}

function ProxyBadge({ state }: { state?: ProxyState }) {
  if (!state || state.status === 'ready') return null;
  if (state.status === 'running') return <span className="badge">aperçu {Math.round(state.progress * 100)} %</span>;
  if (state.status === 'error') return <span className="badge error">aperçu en échec</span>;
  return <span className="badge">aperçu en attente</span>;
}

interface StripProps {
  clips: ClipInfo[];
  starts: number[];
  total: number;
  global: number;
  proxies: Record<string, ProxyState>;
  activity?: { startMs: number; endMs: number };
  offsetSec: number;
  marker?: Project['sync']['marker'];
  onSeek: (t: number) => void;
}

/** Frise des rushs mis bout à bout, avec en vert les moments couverts par la montre. */
function Strip({ clips, starts, total, global, proxies, activity, offsetSec, marker, onSeek }: StripProps) {
  const ref = useRef<HTMLDivElement>(null);
  const pct = (t: number) => `${(t / (total || 1)) * 100}%`;

  function seekFromEvent(e: PointerEvent) {
    const r = ref.current!.getBoundingClientRect();
    onSeek(((e.clientX - r.left) / r.width) * total);
  }

  return (
    <div
      className="strip"
      ref={ref}
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture(e.pointerId);
        seekFromEvent(e);
      }}
      onPointerMove={(e) => e.buttons === 1 && seekFromEvent(e)}
    >
      {clips.map((c, i) => {
        const st = proxies[c.id];
        let cover: [number, number] | undefined;
        if (activity && c.creationMs !== undefined) {
          const a = (activity.startMs - clipTimeToUtc(c.creationMs, 0, offsetSec)) / 1000;
          const b = (activity.endMs - clipTimeToUtc(c.creationMs, 0, offsetSec)) / 1000;
          const from = Math.max(0, a);
          const to = Math.min(c.duration, b);
          if (to > from) cover = [from, to];
        }
        return (
          <div key={c.id} className="strip-clip" style={{ left: pct(starts[i]!), width: pct(c.duration) }} title={c.file}>
            <span className="strip-label">{c.file.replace(/\.[^.]+$/, '').slice(-6)}</span>
            {st?.status === 'running' && <div className="strip-progress" style={{ width: `${st.progress * 100}%` }} />}
            {cover && (
              <div
                className="strip-cover"
                style={{ left: `${(cover[0] / c.duration) * 100}%`, width: `${((cover[1] - cover[0]) / c.duration) * 100}%` }}
              />
            )}
          </div>
        );
      })}
      {marker && clips.findIndex((c) => c.id === marker.clipId) >= 0 && (
        <div className="strip-marker" style={{ left: pct(starts[clips.findIndex((c) => c.id === marker.clipId)]! + marker.atSec) }} />
      )}
      <div className="strip-head" style={{ left: pct(global) }} />
    </div>
  );
}

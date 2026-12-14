import { useState } from 'react';
import { formatDuration, MUSIC_CROSSFADE_S, segmentDuration, totalDuration, type ClipInfo, type Segment } from '@race-studio/core';

interface Props {
  segments: Segment[];
  clips: ClipInfo[];
  /** Fichiers audio du dossier. */
  audio: { file: string; duration: number }[];
  /** Musiques choisies, dans l'ordre. */
  musics: { file: string; duration: number }[];
  musicTotal: number;
  onMusicsChange: (files: string[]) => void;
  chronoLock: boolean;
  selectedId?: string;
  currentIndex?: number;
  overlapping: Set<string>;
  onSelect: (id: string) => void;
  onChange: (segments: Segment[]) => void;
  onChronoLock: (v: boolean) => void;
  onAdjust: () => string | undefined;
  /** Clic droit sur un morceau. */
  onMenu: (id: string, x: number, y: number) => void;
}

/** "1:23,4" : précision au dixième pour caler sur la musique. */
function fmt(sec: number): string {
  const s = Math.max(0, sec);
  const tenths = Math.round((s % 1) * 10) % 10;
  return `${formatDuration(Math.floor(s + 0.05))},${tenths}`;
}

function clipShort(clips: ClipInfo[], id: string): string {
  const c = clips.find((x) => x.id === id);
  return (c?.file ?? id).replace(/\.[^.]+$/, '').replace(/^DJI_\d+_/, '');
}

export function MontagePanel(p: Props) {
  const [message, setMessage] = useState<string>();
  const total = totalDuration(p.segments);
  const target = p.musics.length > 0 ? p.musicTotal : undefined;
  const diff = target !== undefined ? total - target : undefined;

  function update(id: string, patch: Partial<Segment>) {
    p.onChange(p.segments.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function setFiller(id: string, on: boolean) {
    // Un seul bouche-trou à la fois.
    p.onChange(p.segments.map((s) => (s.id === id ? { ...s, filler: on || undefined } : { ...s, filler: on ? undefined : s.filler })));
  }

  const musicFiles = p.musics.map((m) => m.file);
  function moveMusic(i: number, dir: -1 | 1) {
    const next = [...musicFiles];
    const j = i + dir;
    [next[i], next[j]] = [next[j]!, next[i]!];
    p.onMusicsChange(next);
  }

  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= p.segments.length) return;
    const next = [...p.segments];
    [next[i], next[j]] = [next[j]!, next[i]!];
    p.onChange(next);
  }

  return (
    <div className="montage">
      <div className="counter">
        <div>
          <span className="muted small">Montage</span>
          <strong>{fmt(total)}</strong>
        </div>
        {target !== undefined && (
          <div>
            <span className="muted small">Musique</span>
            <strong>{fmt(target)}</strong>
          </div>
        )}
        {diff !== undefined && (
          <div className={Math.abs(diff) < 0.05 ? 'ok' : 'warn'}>
            <span className="muted small">Écart</span>
            <strong>{Math.abs(diff) < 0.05 ? 'pile' : `${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}`}</strong>
          </div>
        )}
      </div>
      {target !== undefined && (
        <div className="counter-bar">
          <div style={{ width: `${Math.min(100, (total / target) * 100)}%` }} className={total > target + 0.05 ? 'over' : ''} />
        </div>
      )}

      <h2 className="sub">Musiques</h2>
      {p.musics.length > 0 ? (
        <ol className="musics">
          {p.musics.map((m, i) => (
            <li key={`${m.file}-${i}`}>
              <span className="seg-num">{i + 1}</span>
              <span className="music-name" title={m.file}>
                {m.file.replace(/\.[^.]+$/, '')}
              </span>
              <span className="muted small">{fmt(m.duration)}</span>
              <button onClick={() => moveMusic(i, -1)} disabled={i === 0} title="Jouer plus tôt">
                ↑
              </button>
              <button onClick={() => moveMusic(i, 1)} disabled={i === p.musics.length - 1} title="Jouer plus tard">
                ↓
              </button>
              <button onClick={() => p.onMusicsChange(musicFiles.filter((_, j) => j !== i))} title="Retirer">
                ✕
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted small">Pas de musique : le compteur donne juste la durée du montage.</p>
      )}
      {p.audio.length > 0 ? (
        <select
          className="add-music"
          value=""
          onChange={(e) => e.target.value && p.onMusicsChange([...musicFiles, e.target.value])}
        >
          <option value="">+ Ajouter une musique…</option>
          {p.audio.map((a) => (
            <option key={a.file} value={a.file}>
              {a.file} ({formatDuration(a.duration)})
            </option>
          ))}
        </select>
      ) : (
        <p className="muted small">Aucun fichier audio dans le dossier de la course (mp3, m4a, wav…).</p>
      )}
      {p.musics.length > 1 && <p className="muted small">Les musiques s'enchaînent avec un fondu de {MUSIC_CROSSFADE_S} s.</p>}

      <h2 className="sub">Morceaux gardés</h2>
      <div className="row">
        <button
          onClick={() => setMessage(p.onAdjust())}
          disabled={target === undefined || p.segments.length === 0}
          title="Allonge ou raccourcit l'extrait bouche-trou pour tomber pile sur la musique"
        >
          Ajuster à la musique
        </button>
        <label className="check">
          <input type="checkbox" checked={p.chronoLock} onChange={(e) => p.onChronoLock(e.target.checked)} />
          Ordre chronologique
        </label>
      </div>
      {message && <p className="small warn-text">{message}</p>}

      {p.segments.length === 0 ? (
        <p className="muted small">
          Aucun morceau. Dans la frise des rushs, place la vidéo au début d'un moment, appuie sur <kbd>I</kbd>, puis à la fin, appuie sur{' '}
          <kbd>O</kbd>.
        </p>
      ) : (
        <ol className="segments">
          {p.segments.map((s, i) => (
            <li
              key={s.id}
              className={[s.id === p.selectedId && 'selected', i === p.currentIndex && 'current', p.overlapping.has(s.id) && 'overlap'].filter(Boolean).join(' ')}
              onClick={() => p.onSelect(s.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                p.onMenu(s.id, e.clientX, e.clientY);
              }}
            >
              <span className="seg-num">{i + 1}</span>
              <div className="seg-main">
                <input
                  className="seg-label"
                  value={s.label ?? ''}
                  placeholder="Description…"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => update(s.id, { label: e.target.value || undefined })}
                />
                <span className="muted small">
                  {clipShort(p.clips, s.clip)} · {fmt(s.start)} → {fmt(s.end)} · <strong>{fmt(segmentDuration(s))}</strong>
                  {p.overlapping.has(s.id) && <span className="tag warn"> déjà utilisé</span>}
                </span>
              </div>
              <div className="seg-actions" onClick={(e) => e.stopPropagation()}>
                <label className="check small" title="Extrait qui s'allonge ou se raccourcit avec « Ajuster »">
                  <input type="checkbox" checked={!!s.filler} onChange={(e) => setFiller(s.id, e.target.checked)} />
                  bouche-trou
                </label>
                {!p.chronoLock && (
                  <>
                    <button onClick={() => move(i, -1)} disabled={i === 0} title="Monter">
                      ↑
                    </button>
                    <button onClick={() => move(i, 1)} disabled={i === p.segments.length - 1} title="Descendre">
                      ↓
                    </button>
                  </>
                )}
                <button onClick={() => p.onChange(p.segments.filter((x) => x.id !== s.id))} title="Supprimer">
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <p className="muted small keys">
        <kbd>I</kbd> début · <kbd>O</kbd> fin · <kbd>S</kbd> couper · <kbd>Suppr</kbd> supprimer · clic droit : dupliquer · <kbd>⌘Z</kbd> annuler · <kbd>M</kbd> vidéo sur les rushs ou le montage
      </p>
    </div>
  );
}

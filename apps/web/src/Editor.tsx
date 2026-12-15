import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  adjustToDuration,
  montageBeats,
  snapCutsToBeats,
  type BeatGrid,
  type MusicBeats,
  buildTrack,
  clipTimeToUtc,
  cropAxis,
  displaySize,
  normalizeAdjust,
  effectiveAdjusts,
  previewObjectPosition,
  previewStyle,
  type ClipAdjust,
  segmentFrame,
  duplicateSegment,
  defaultLayout,
  FORMAT_IDS,
  FORMATS,
  formatDuration,
  formatOffset,
  locateInMontage,
  metricsAt,
  MIN_SEGMENT_S,
  montageStarts,
  moveSegment,
  musicPlan,
  newSegmentId,
  offsetFromMarker,
  overlappingIds,
  recordAt,
  resolveMix,
  resolveLayout,
  sortChronological,
  splitSegment,
  totalDuration,
  WIDGET_LABELS,
  type Activity,
  type FormatId,
  type MixSettings,
  type Project,
  type ProjectMusic,
  type ProxyState,
  type Segment,
  type WidgetBox,
} from '@race-studio/core';
import { api, HttpError, type Peaks, type ProjectView } from './api.ts';
import { Stage } from './Stage.tsx';
import { Timeline, type ThumbInfo } from './Timeline.tsx';
import { MontagePanel } from './MontagePanel.tsx';
import { MontageTimeline } from './MontageTimeline.tsx';
import { ExportPanel } from './ExportPanel.tsx';
import { VersionsPanel } from './VersionsPanel.tsx';
import { ProposePanel } from './ProposePanel.tsx';
import { GradeDefs, GradePanel } from './GradePanel.tsx';
import { ThemeToggle } from './theme.tsx';
import { AutoSyncPanel } from './AutoSyncPanel.tsx';
import { ImagePanel } from './ImagePanel.tsx';
import type { CSSProperties } from 'react';

interface Props {
  view: ProjectView;
  onClose: () => void;
  onReload: () => Promise<void>;
  /** Le projet a été modifié ailleurs (autre onglet) : on recharge sa dernière version. */
  onStale: () => void;
}

type Tab = 'montage' | 'image' | 'widgets' | 'export' | 'calage' | 'infos';
type Mode = 'rushes' | 'montage';

const TABS: { id: Tab; label: string }[] = [
  { id: 'montage', label: 'Montage' },
  { id: 'image', label: 'Image' },
  { id: 'widgets', label: 'Widgets' },
  { id: 'export', label: 'Export' },
  { id: 'calage', label: 'Calage' },
  { id: 'infos', label: 'Infos' },
];

const timeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const utcTimeFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const dateFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function Editor({ view, onClose, onReload, onStale }: Props) {
  const { clips } = view;
  const [project, setProject] = useState<Project>(view.project);
  const [activity, setActivity] = useState<Activity>();
  const [proxies, setProxies] = useState<Record<string, ProxyState>>({});
  const [thumbs, setThumbs] = useState<Record<string, ThumbInfo>>({});
  const [clipIndex, setClipIndex] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<Tab>('montage');
  const [mode, setMode] = useState<Mode>('rushes');
  const [selectedId, setSelectedId] = useState<string>();
  const [markIn, setMarkIn] = useState<number>();
  const [notice, setNotice] = useState<string>();
  const [menu, setMenu] = useState<{ id: string; x: number; y: number }>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingSeek = useRef<number | undefined>(undefined);
  const wantPlay = useRef(false);

  const clip = clips[clipIndex];
  const offsetSec = project.sync.offsetSec;
  const clipIds = useMemo(() => clips.map((c) => c.id), [clips]);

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
  const position = (starts[clipIndex] ?? 0) + time;

  // Données de la montre, et valeurs des widgets seconde par seconde (même calcul que l'export).
  useEffect(() => {
    if (view.activity) api.activity().then(setActivity).catch(() => undefined);
  }, [view.activity]);
  const track = useMemo(() => (activity ? buildTrack(activity) : undefined), [activity]);

  // --- Widgets ---
  const format: FormatId = project.previewFormat ?? 'landscape';
  const boxes = useMemo(() => resolveLayout(project.layouts, format), [project.layouts, format]);
  const setBoxes = (next: WidgetBox[]) => setProject((p) => ({ ...p, layouts: { ...p.layouts, [format]: next } }));
  const setFormat = (f: FormatId) => setProject((p) => ({ ...p, previewFormat: f }));

  // --- Extraits ---
  const segments = useMemo(() => project.segments ?? [], [project.segments]);
  const chronoLock = project.chronoLock !== false;
  const overlapping = useMemo(() => overlappingIds(segments), [segments]);
  const history = useRef<Segment[][]>([]);

  // --- Musiques : à la suite, avec un fondu enchaîné ---
  const musics = useMemo(() => {
    const list = (project.musics ?? []).flatMap((m) =>
      view.audio.filter((a) => a.file === m.file).slice(0, 1).map((a) => ({ ...a, volume: m.volume ?? 1 })),
    );
    const plan = musicPlan(list.map((m) => m.duration));
    return { list: list.map((m, i) => ({ ...m, start: plan.starts[i]! })), total: plan.total };
  }, [project.musics, view.audio]);
  const setMusics = (next: ProjectMusic[]) => setProject((p) => ({ ...p, musics: next }));

  // Rythme des musiques (temps et débuts de mesure), calculé par le serveur, placé dans le montage.
  const [musicBeats, setMusicBeats] = useState<Record<string, MusicBeats>>({});
  const beatFiles = musics.list.map((m) => m.file).join('|');
  useEffect(() => {
    if (!beatFiles) return;
    let alive = true;
    api
      .beats()
      .then((r) => alive && setMusicBeats(r.beats))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [beatFiles]);
  const beatGrid = useMemo(() => montageBeats(musics.list.map((m) => ({ ...m, beats: musicBeats[m.file] }))), [musics.list, musicBeats]);
  const mix = resolveMix(project.mix);
  const setMix = (patch: Partial<MixSettings>) => setProject((p) => ({ ...p, mix: { ...resolveMix(p.mix), ...patch } }));

  // --- Son du montage : fabriqué par le serveur avec la recette de l'export ---
  const audioRef = useRef<HTMLAudioElement>(null);
  const [mixFile, setMixFile] = useState<string>();
  const [sound, setSound] = useState<'none' | 'busy' | 'ready' | 'waiting' | 'error'>('none');
  const mixSeq = useRef(0);

  // Formes d'onde des rushs utilisés et des musiques, chargées une fois.
  const [peaks, setPeaks] = useState<Record<string, Peaks>>({});
  const peaksAsked = useRef(new Set<string>());
  const peakKeys = [
    ...new Set([
      ...segments.filter((s) => proxies[s.clip]?.status === 'ready').map((s) => `clip:${s.clip}`),
      ...musics.list.map((m) => `music:${m.file}`),
    ]),
  ].join('|');
  useEffect(() => {
    for (const key of peakKeys ? peakKeys.split('|') : []) {
      if (peaksAsked.current.has(key)) continue;
      peaksAsked.current.add(key);
      const [kind, ...rest] = key.split(':');
      const name = rest.join(':');
      (kind === 'clip' ? api.peaksClip(name) : api.peaksMusic(name))
        .then((pk) => setPeaks((prev) => ({ ...prev, [key]: pk })))
        .catch(() => peaksAsked.current.delete(key));
    }
  }, [peakKeys]);
  const soundKey = JSON.stringify([project.segments, project.musics, project.mix]);
  const lastSoundKey = useRef<string | undefined>(undefined);

  const refreshMix = useCallback(async () => {
    const seq = ++mixSeq.current;
    setSound('busy');
    try {
      const { mix: m } = await api.mix();
      if (seq !== mixSeq.current) return;
      setMixFile(m?.file);
      setSound(m ? 'ready' : 'none');
    } catch (e) {
      if (seq !== mixSeq.current) return;
      setSound(/pas toutes prêtes/.test((e as Error).message) ? 'waiting' : 'error');
    }
  }, []);
  const dragRecorded = useRef(false);

  const setSegments = useCallback(
    (next: Segment[], opts: { record?: boolean; sort?: boolean } = {}) => {
      if (opts.record !== false) history.current = [...history.current.slice(-49), segments];
      const list = chronoLock && opts.sort !== false ? sortChronological(next, clipIds) : next;
      setProject((p) => ({ ...p, segments: list }));
    },
    [chronoLock, clipIds, segments],
  );

  function undo() {
    const prev = history.current.pop();
    if (!prev) return flash('Rien à annuler.');
    setProject((p) => ({ ...p, segments: prev }));
  }

  // Versions du montage (photos du projet), en plus de la sauvegarde automatique.
  const [versionsOpen, setVersionsOpen] = useState(false);
  // Enregistrements du projet, un à la fois : chacun part avec la version rendue par le précédent
  // (deux envois en parallèle partiraient avec la même version, et le second serait refusé).
  const rev = useRef(view.rev);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const stale = useRef(false);
  const queueSave = useCallback((p: Project): Promise<void> => {
    const job = saveQueue.current
      .catch(() => undefined)
      .then(async () => {
        // Projet modifié ailleurs : l'éditeur va être rechargé, inutile d'insister.
        if (stale.current) throw new HttpError('Le projet a été modifié ailleurs : rechargement.', 409);
        try {
          rev.current = (await api.save(p, rev.current)).rev;
        } catch (e) {
          if (e instanceof HttpError && e.status === 409) stale.current = true;
          throw e;
        }
      });
    saveQueue.current = job;
    return job;
  }, []);
  function flushSave() {
    return queueSave(project);
  }

  function flash(msg: string) {
    setNotice(msg);
  }
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(undefined), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  // Suivi des copies d'aperçu et des vignettes tant qu'elles ne sont pas toutes prêtes.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api.proxies();
        if (stop) return;
        setProxies(r.states);
        setThumbs(r.thumbs);
        const pending = Object.entries(r.states).some(([id, s]) => s.status === 'queued' || s.status === 'running' || (s.status === 'ready' && !r.thumbs[id]));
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

  // Enregistrement du projet, un peu après la dernière modification.
  const firstSave = useRef(true);
  const staleReported = useRef(false);
  useEffect(() => {
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const t = setTimeout(() => {
      queueSave(project)
        .then(() => {
          // Le son n'est refait que si un réglage qui le touche a changé.
          if (lastSoundKey.current !== soundKey) {
            lastSoundKey.current = soundKey;
            void refreshMix();
          }
        })
        .catch((e: unknown) => {
          if (!(e instanceof HttpError && e.status === 409)) flash("L'enregistrement a échoué.");
          else if (!staleReported.current) {
            // Un seul rechargement, même si d'autres enregistrements attendaient leur tour.
            staleReported.current = true;
            onStale();
          }
        });
    }, 400);
    return () => clearTimeout(t);
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  // Son au chargement, et de nouveau quand les copies d'aperçu attendues sont prêtes.
  const readyIds = Object.entries(proxies).filter(([, st]) => st.status === 'ready').length;
  useEffect(() => {
    if (lastSoundKey.current === undefined || sound === 'waiting') {
      lastSoundKey.current = soundKey;
      void refreshMix();
    }
  }, [readyIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = clip ? proxies[clip.id]?.status === 'ready' : false;

  // --- Lecture ---
  const goTo = useCallback(
    (index: number, at: number, playArg?: boolean) => {
      const i = Math.max(0, Math.min(clips.length - 1, index));
      // Sans consigne, on garde l'état actuel : la lecture continue si elle tournait, sinon on reste en pause.
      const v = videoRef.current;
      const play = playArg ?? (pendingSeek.current !== undefined ? wantPlay.current : !!v && !v.paused);
      wantPlay.current = play;
      // Rush encore en chargement : on retient juste la position voulue (sinon elle serait écrasée).
      if (i === clipIndex && pendingSeek.current !== undefined) {
        pendingSeek.current = at;
        setTime(at);
        return;
      }
      if (i === clipIndex && videoRef.current && ready) {
        videoRef.current.currentTime = at;
        setTime(at);
        if (play && videoRef.current.paused) void videoRef.current.play();
        return;
      }
      pendingSeek.current = at;
      setClipIndex(i);
      setTime(at);
    },
    [clipIndex, clips.length, ready],
  );

  const seekPosition = useCallback(
    (t: number) => {
      const g = Math.max(0, Math.min(total - 0.01, t));
      let i = starts.findLastIndex((s) => s <= g);
      if (i < 0) i = 0;
      goTo(i, g - starts[i]!);
    },
    [goTo, starts, total],
  );

  // Mode montage : on ne lit que les extraits, à la suite.
  const montageIdx = useRef(-1);
  const segmentAtPlayhead = segments.findIndex((s) => s.clip === clip?.id && time >= s.start - 0.02 && time < s.end - 0.02);
  // Morceau du montage en cours : celui qu'on lit, sinon le premier qui contient la tête de lecture.
  const known = segments[montageIdx.current];
  const curIdx =
    known && known.clip === clip?.id && time >= known.start - 0.05 && time <= known.end + 0.05 ? montageIdx.current : segmentAtPlayhead;

  const montageTotal = totalDuration(segments);
  const mStarts = montageStarts(segments);
  const curSeg = segments[curIdx];
  const montageTime = curSeg ? mStarts[curIdx]! + Math.max(0, Math.min(time, curSeg.end) - curSeg.start) / (curSeg.speed ?? 1) : undefined;

  const playSegment = useCallback(
    (idx: number) => {
      const s = segments[idx];
      if (!s) return;
      montageIdx.current = idx;
      goTo(clipIds.indexOf(s.clip), s.start, true);
    },
    [clipIds, goTo, segments],
  );

  /** Montage : le son (fabriqué d'un bloc) suit l'image ; il attend quand la vidéo charge le rush suivant. */
  const syncSound = useCallback(() => {
    const a = audioRef.current;
    const v = videoRef.current;
    if (!a) return;
    const { mode: m, segments: segs, clipId, mStarts: ms } = live.current;
    const s = segs[montageIdx.current];
    const loading = !v || pendingSeek.current !== undefined || v.readyState < 2 || v.paused;
    if (m !== 'montage' || !s || s.clip !== clipId || loading) {
      if (!a.paused) a.pause();
      return;
    }
    const target = ms[montageIdx.current]! + Math.max(0, v.currentTime - s.start) / (s.speed ?? 1);
    if (Math.abs(a.currentTime - target) > 0.12) a.currentTime = target;
    if (a.paused && a.readyState >= 2) void a.play().catch(() => undefined);
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || !ready) return;
    if (!v.paused) return v.pause();
    if (mode === 'montage') {
      if (segments.length === 0) return flash("Pas encore d'extrait : marque-en avec I et O.");
      if (curIdx >= 0) montageIdx.current = curIdx;
      else {
        // Prochain extrait après la tête de lecture, sinon le premier.
        const next = segments.findIndex((s) => (starts[clipIds.indexOf(s.clip)] ?? 0) + s.start >= position);
        return playSegment(next >= 0 ? next : 0);
      }
    }
    void v.play();
    // Lancé ici, pendant le clic : le navigateur accepte de jouer le son.
    syncSound();
  }, [clipIds, curIdx, mode, playSegment, position, ready, segments, starts, syncSound]);

  // Refs pour la boucle d'affichage (elle tourne en dehors du rendu React).
  const live = useRef({ mode, segments, clipId: clip?.id, playSegment, mStarts: [] as number[] });
  live.current = { mode, segments, clipId: clip?.id, playSegment, mStarts: montageStarts(segments) };


  /** En mode montage : passe à l'extrait suivant, ou s'arrête après le dernier. */
  const advanceIfNeeded = useCallback((ended = false) => {
    const { mode: m, segments: segs, clipId, playSegment: play } = live.current;
    const v = videoRef.current;
    if (m !== 'montage' || !v) return false;
    const s = segs[montageIdx.current];
    if (!s || s.clip !== clipId) return false;
    if (!ended && v.currentTime < s.end - 0.03) return false;
    if (montageIdx.current + 1 < segs.length) play(montageIdx.current + 1);
    else {
      v.pause();
      montageIdx.current = -1;
    }
    return true;
  }, []);

  // Affichage fluide du temps pendant la lecture.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      if (videoRef.current) setTime(videoRef.current.currentTime);
      advanceIfNeeded();
      syncSound();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      syncSound();
    };
  }, [playing, advanceIfNeeded, syncSound]);

  // En montage, le son vient du son fabriqué : la vidéo est muette.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = mode === 'montage';
  });

  // Pause, ou retour aux rushs : le son du montage s'arrête.
  useEffect(() => {
    if (!playing || mode !== 'montage') audioRef.current?.pause();
  }, [playing, mode]);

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
    if (advanceIfNeeded(true)) return;
    if (mode === 'rushes' && clipIndex < clips.length - 1) goTo(clipIndex + 1, 0, true);
    else setPlaying(false);
  }

  /** Clic dans la frise des rushs : la vidéo lit les rushs en entier. */
  function seekRush(t: number) {
    setMode('rushes');
    montageIdx.current = -1;
    seekPosition(t);
  }

  /** Clic dans la frise du montage : la vidéo ne lit que les morceaux gardés, à la suite. */
  function seekMontage(t: number) {
    setMode('montage');
    const loc = locateInMontage(segments, Math.max(0, Math.min(montageTotal - 0.01, t)));
    const s = loc && segments[loc.index];
    if (!loc || !s) return;
    montageIdx.current = loc.index;
    goTo(clipIds.indexOf(s.clip), loc.clipTime);
  }

  function toggleMode() {
    if (mode === 'montage') return seekRush(position);
    if (curIdx < 0) return flash('La vidéo n’est pas sur un morceau gardé : clique dans la frise du montage.');
    montageIdx.current = curIdx;
    setMode('montage');
  }

  // --- Découpe ---
  function markInHere() {
    setMarkIn(position);
    flash(`Début marqué à ${formatDuration(time)} dans ${shortName(clip?.file)}. Place-toi à la fin et appuie sur O.`);
  }

  function markOutHere() {
    if (markIn === undefined) return flash("Appuie d'abord sur I au début du moment voulu.");
    const ci = Math.max(0, starts.findLastIndex((s) => s <= markIn + 1e-6));
    if (ci !== clipIndex) return flash('Le début et la fin doivent être dans le même rush.');
    let start = markIn - starts[ci]!;
    let end = time;
    if (end < start) [start, end] = [end, start];
    if (end - start < MIN_SEGMENT_S) return flash('Extrait trop court.');
    const s: Segment = { id: newSegmentId(), clip: clips[ci]!.id, start: round2(start), end: round2(end) };
    setSegments([...segments, s]);
    setSelectedId(s.id);
    setMarkIn(undefined);
    flash(`Extrait ajouté : ${formatDuration(end - start)}.`);
  }

  function cutHere() {
    const target =
      segments.find((s) => s.id === selectedId && s.clip === clip?.id && time > s.start && time < s.end) ?? segments[curIdx];
    if (!target) return flash('Place la tête de lecture dans un extrait pour le couper.');
    const next = splitSegment(segments, target.id, round2(time));
    if (!next) return flash('Trop près du bord de l’extrait pour couper.');
    setSegments(next);
    flash('Extrait coupé en deux.');
  }

  // --- Menu clic droit d'un morceau ---
  function openMenu(id: string, x: number, y: number) {
    setSelectedId(id);
    setMenu({ id, x, y });
  }

  function duplicate(id: string) {
    const r = duplicateSegment(segments, id);
    if (!r) return;
    setSegments(r.segments);
    setSelectedId(r.id);
    flash('Morceau dupliqué : la copie est juste après l’original.');
  }

  function removeSegment(id: string) {
    setSegments(segments.filter((s) => s.id !== id));
    if (selectedId === id) setSelectedId(undefined);
  }

  function deleteSelected() {
    if (!selectedId) return;
    setSegments(segments.filter((s) => s.id !== selectedId));
    setSelectedId(undefined);
  }

  function selectSegment(id: string) {
    setSelectedId(id);
    const i = segments.findIndex((s) => s.id === id);
    const s = segments[i];
    if (!s) return;
    montageIdx.current = i;
    goTo(clipIds.indexOf(s.clip), s.start, false);
  }

  function onSegmentDrag(s: Segment, done: boolean) {
    if (!dragRecorded.current) {
      history.current = [...history.current.slice(-49), segments];
      dragRecorded.current = true;
    }
    const next = segments.map((x) => (x.id === s.id ? s : x));
    if (done) {
      dragRecorded.current = false;
      setSegments(next, { record: false });
    } else setProject((p) => ({ ...p, segments: next }));
  }

  function onMontageTrim(s: Segment, edge: 'start' | 'end', done: boolean) {
    onSegmentDrag(s, done);
    // On montre l'image du bord qu'on tire.
    montageIdx.current = segments.findIndex((x) => x.id === s.id);
    goTo(clipIds.indexOf(s.clip), edge === 'end' ? s.end - 0.05 : s.start, false);
  }

  function snapToBeats(mode: BeatGrid): string | undefined {
    if (musics.list.length === 0) return 'Pas de musique.';
    if (beatGrid.beats.length < 2) return 'Le rythme de la musique est encore en cours d’analyse : réessaie dans un instant.';
    const r = snapCutsToBeats(segments, beatGrid, Object.fromEntries(clips.map((c) => [c.id, c.duration])), { mode, target: musics.total });
    if (r.snapped === 0) return 'Aucune coupe n’a pu être déplacée (rushs trop courts).';
    setSegments(r.segments);
    const bpm = musics.list.map((m) => musicBeats[m.file]?.bpm).filter(Boolean).join(' / ');
    return (
      `${r.snapped} coupe${r.snapped > 1 ? 's' : ''} calée${r.snapped > 1 ? 's' : ''} sur ${mode === 'bar' ? 'les débuts de mesure (ou le temps le plus proche)' : 'les temps'}` +
      ` (${bpm} BPM), déplacement maxi ${r.maxShift.toFixed(2).replace('.', ',')} s.` +
      (r.skipped ? ` ${r.skipped} laissée${r.skipped > 1 ? 's' : ''} telle${r.skipped > 1 ? 's' : ''} (rush trop court).` : '') +
      ' ⌘Z pour annuler.'
    );
  }

  function adjust(): string | undefined {
    if (musics.list.length === 0) return 'Pas de musique.';
    const r = adjustToDuration(segments, musics.total, Object.fromEntries(clips.map((c) => [c.id, c.duration])));
    if (!r.ok) return r.reason;
    setSegments(r.segments);
    return `Bouche-trou ${r.delta >= 0 ? 'allongé' : 'raccourci'} de ${Math.abs(r.delta).toFixed(1)} s : le montage tombe pile sur la musique.`;
  }

  // Raccourcis clavier.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (versionsOpen) return;
      const el = e.target as HTMLElement;
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
        e.preventDefault();
        setVersionsOpen(true);
        return;
      }
      if ((el instanceof HTMLInputElement && el.type !== 'checkbox') || el instanceof HTMLTextAreaElement) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        const step = (e.shiftKey ? 1 : 5) * (e.code === 'ArrowLeft' ? -1 : 1);
        if (mode === 'montage' && montageTime !== undefined) seekMontage(montageTime + step);
        else seekPosition(position + step);
      } else if (mod && e.code === 'KeyZ') {
        e.preventDefault();
        undo();
      } else if (mod) {
        return;
      } else if (e.code === 'KeyI') markInHere();
      else if (e.code === 'KeyO') markOutHere();
      else if (e.code === 'KeyS') cutHere();
      else if (e.code === 'KeyM') toggleMode();
      else if (e.code === 'Delete' || e.code === 'Backspace') {
        e.preventDefault();
        deleteSelected();
      } else if (e.code === 'Escape') {
        setMenu(undefined);
        setMarkIn(undefined);
        setSelectedId(undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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

  // Cadrage du morceau affiché quand le format rogne le rush (ex. rush paysage en vertical).
  const fmt = FORMATS[format];
  // Retouches de chaque rush, étalonnage du montage compris.
  const adjusts = useMemo(() => effectiveAdjusts(project.clips, project.grade), [project.clips, project.grade]);
  const clipAdjust = clip ? adjusts[clip.id] : undefined;
  const clipRawAdjust = clip ? normalizeAdjust(project.clips.find((c) => c.id === clip.id)?.adjust) : undefined;
  const shown = clip ? displaySize(clip.width, clip.height, clipAdjust) : undefined;
  const axis = curSeg && shown ? cropAxis(shown.width, shown.height, fmt.width, fmt.height) : undefined;
  const frame = curSeg ? segmentFrame(curSeg) : { x: 0.5, y: 0.5 };
  const setFrame = (v: number) => {
    if (!curSeg || !axis) return;
    setProject((p) => ({
      ...p,
      segments: (p.segments ?? []).map((s) => (s.id === curSeg.id ? { ...s, frame: { ...s.frame, [axis]: Math.round(v * 1000) / 1000 } } : s)),
    }));
  };

  // Retouches du rush (valables pour tous ses morceaux).
  const setAdjust = (clipId: string, change: Partial<ClipAdjust> | null) =>
    setProject((p) => ({
      ...p,
      clips: p.clips.map((c) => {
        if (c.id !== clipId) return c;
        const adjust = change ? normalizeAdjust({ ...c.adjust, ...change }) : undefined;
        return adjust ? { ...c, adjust } : { id: c.id, file: c.file };
      }),
    }));
  const setSpeed = (segId: string, speed: number | undefined) =>
    setSegments(segments.map((s) => (s.id === segId ? { ...s, speed } : s)));

  // La vidéo de l'aperçu suit la vitesse du morceau lu.
  const rate = mode === 'montage' && curSeg ? (curSeg.speed ?? 1) : 1;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.defaultPlaybackRate = rate;
    v.playbackRate = rate;
  });

  // Logo du titre d'ouverture, pour l'aperçu.
  const [logo, setLogo] = useState<HTMLImageElement>();
  useEffect(() => {
    if (!project.logo) return setLogo(undefined);
    const img = new Image();
    img.onload = () => setLogo(img);
    img.src = api.logoUrl;
  }, [project.logo]);

  const proxyState = clip ? proxies[clip.id] : undefined;
  const readyCount = Object.values(proxies).filter((s) => s.status === 'ready').length;

  return (
    <div className="editor">
      <GradeDefs adjusts={adjusts} />
      {versionsOpen && (
        <VersionsPanel flush={flushSave} onRestored={onStale} onClose={() => setVersionsOpen(false)} />
      )}
      <header className="topbar">
        <strong>{project.name}</strong>
        <span className="muted">{view.folder}</span>
        <span className="spacer" />
        {readyCount < clips.length && (
          <span className="muted">
            Copies d'aperçu : {readyCount}/{clips.length}
          </span>
        )}
        <button onClick={() => setVersionsOpen(true)} title="Enregistrer ou remettre une version du montage (⌘S)">
          Versions
        </button>
        <button onClick={() => void onReload()}>Recharger</button>
        <button onClick={onClose}>Changer de projet</button>
        <ThemeToggle />
      </header>

      <section className="stage">
        <Stage
          format={format}
          boxes={boxes}
          track={track}
          metrics={metrics}
          editing={editing}
          onBoxesChange={setBoxes}
          title={project.title}
          titleT={mode === 'montage' ? montageTime : undefined}
          logo={logo}
        >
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
              muted={mode === 'montage'}
              style={videoStyle(clipAdjust, fmt.width, fmt.height, frame)}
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
        {mixFile && <audio ref={audioRef} src={api.mixUrl(mixFile)} preload="auto" />}

        <div className="transport">
          <button onClick={togglePlay} disabled={!ready} className="play">
            {playing ? 'Pause' : 'Lecture'}
          </button>
          <span className="muted small" title="M pour passer de l'un à l'autre">
            {mode === 'montage' ? 'Montage' : 'Rushs'}
          </span>
          <span className="timecode">
            {mode === 'montage'
              ? `${montageTime !== undefined ? formatDuration(montageTime) : '–:––'} / ${formatDuration(montageTotal)}`
              : `${formatDuration(position)} / ${formatDuration(total)}`}
          </span>
          <span className="muted small">
            {shortName(clip?.file)} · {formatDuration(time)}
          </span>
          <span className="spacer" />
          <button onClick={markInHere} title="Début de l'extrait (I)">
            [ Début <kbd>I</kbd>
          </button>
          <button onClick={markOutHere} title="Fin de l'extrait (O)" disabled={markIn === undefined}>
            Fin <kbd>O</kbd> ]
          </button>
          {axis && (
            <label className="framing" title="Cadrage de ce morceau dans le format (double-clic : centré)" onDoubleClick={() => setFrame(0.5)}>
              Cadrage {axis === 'x' ? '↔' : '↕'}
              <input type="range" min={0} max={1000} value={Math.round(frame[axis] * 1000)} onChange={(e) => setFrame(Number(e.target.value) / 1000)} />
            </label>
          )}
          <button onClick={cutHere} title="Couper l'extrait en deux ici (S)">
            ✂ Couper <kbd>S</kbd>
          </button>
        </div>
        {notice && <div className="notice">{notice}</div>}

        <Timeline
          clips={clips}
          adjusts={adjusts}
          starts={starts}
          total={total}
          position={position}
          playing={playing}
          thumbs={thumbs}
          segments={segments}
          overlapping={overlapping}
          selectedId={selectedId}
          markIn={markIn}
          active={mode === 'rushes'}
          onSeek={seekRush}
          onSelect={setSelectedId}
          onSegmentChange={onSegmentDrag}
          onMenu={openMenu}
        />

        <MontageTimeline
          segments={segments}
          adjusts={adjusts}
          clips={clips}
          thumbs={thumbs}
          overlapping={overlapping}
          selectedId={selectedId}
          musics={musics.list}
          musicTotal={musics.total}
          beats={beatGrid}
          peaks={peaks}
          position={montageTime}
          playing={playing}
          active={mode === 'montage'}
          chronoLock={chronoLock}
          onSeek={seekMontage}
          onSelect={setSelectedId}
          onTrim={onMontageTrim}
          onMove={(from, to) => setSegments(moveSegment(segments, from, to), { sort: false })}
          onMenu={openMenu}
          onLockedMove={() => flash('Pour changer l’ordre des morceaux, décoche « Ordre chronologique » dans l’onglet Montage.')}
        />
      </section>

      <aside className="side">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={t.id === tab ? 'selected' : ''} onClick={() => setTab(t.id)}>
              {t.label}
              {t.id === 'montage' && segments.length > 0 && <span className="count">{segments.length}</span>}
            </button>
          ))}
        </nav>

        {tab === 'montage' && (
          <section className="panel">
            <ProposePanel
              ready={readyCount === clips.length}
              flush={flushSave}
              onApplied={onStale}
              onOpenVersions={() => setVersionsOpen(true)}
            />
            <MontagePanel
              segments={segments}
              clips={clips}
              audio={view.audio}
              musics={musics.list}
              musicTotal={musics.total}
              onMusicsChange={setMusics}
              mix={mix}
              onMix={setMix}
              sound={sound}
              chronoLock={chronoLock}
              selectedId={selectedId}
              currentIndex={curIdx >= 0 ? curIdx : undefined}
              overlapping={overlapping}
              onSelect={selectSegment}
              onChange={(next) => setSegments(next, { sort: false })}
              onChronoLock={(v) => {
                setProject((p) => ({ ...p, chronoLock: v, segments: v ? sortChronological(p.segments ?? [], clipIds) : p.segments }));
              }}
              onAdjust={adjust}
              onSnap={snapToBeats}
              hasBeats={beatGrid.beats.length > 1}
              onMenu={openMenu}
            />
          </section>
        )}

        {tab === 'widgets' && (
          <section className="panel">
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
        )}

        {tab === 'image' && (
          <section className="panel">
            {clip ? (
              <>
                <GradePanel
                  grade={project.grade}
                  clipId={clip.id}
                  recipe={clipAdjust?.grade}
                  onChange={(grade) => setProject((p) => ({ ...p, grade }))}
                />
                <ImagePanel
                  clip={clip}
                  adjust={clipRawAdjust}
                  onAdjust={(change) => setAdjust(clip.id, change)}
                  onReset={() => setAdjust(clip.id, null)}
                  seg={curSeg}
                  onSpeed={(s) => curSeg && setSpeed(curSeg.id, s)}
                />
              </>
            ) : (
              <p className="muted">Aucun rush.</p>
            )}
          </section>
        )}

        {tab === 'export' && (
          <section className="panel">
            <ExportPanel
              project={project}
              setProject={setProject}
              duration={montageTotal}
              hasTrack={!!track}
              hasMusic={musics.list.length > 0}
              montageTime={montageTime}
              previewFormat={format}
            />
          </section>
        )}

        {tab === 'calage' && (
          <>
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
                <input type="number" step="0.1" value={offsetSec} onChange={(e) => setOffset(Number(e.target.value) || 0)} />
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
              <AutoSyncPanel
                offsetSec={offsetSec}
                disabled={!view.activity}
                clipName={(id) => shortName(clips.find((c) => c.id === id)?.file) || id}
                onApply={(off, start) => setOffset(off, start ? { clipId: start.clipId, atSec: start.atSec, label: 'Départ (trouvé tout seul)' } : undefined)}
                onGoTo={(id, at) => {
                  const i = clips.findIndex((c) => c.id === id);
                  if (i >= 0) goTo(i, at, false);
                }}
              />
              {project.sync.marker && (
                <p className="small">
                  Repère : {project.sync.marker.label} à {formatDuration(project.sync.marker.atSec)} dans{' '}
                  {shortName(clips.find((c) => c.id === project.sync.marker!.clipId)?.file) || project.sync.marker.clipId}{' '}
                  <button className="link" onClick={goToMarker}>
                    y aller
                  </button>
                </p>
              )}
            </section>
          </>
        )}

        {tab === 'infos' && (
          <>
            <section className="panel">
              <h2>Montre</h2>
              {view.activity ? (
                <p className="small">
                  {project.fit}
                  <br />
                  {dateFmt.format(view.activity.startMs)}
                  <br />
                  {timeFmt.format(view.activity.startMs)} → {timeFmt.format(view.activity.endMs)} ·{' '}
                  {formatDuration((view.activity.endMs - view.activity.startMs) / 1000)} · {(view.activity.totalDistanceM / 1000).toFixed(2)} km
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
              {musics.list.map((m, i) => (
                <p key={`${m.file}-${i}`} className="small">
                  Musique {i + 1} : {m.file} ({formatDuration(m.duration)})
                </p>
              ))}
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
          </>
        )}
      </aside>

      {menu && (
        <div className="menu-backdrop" onPointerDown={() => setMenu(undefined)} onContextMenu={(e) => e.preventDefault()}>
          <div className="context-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
            <button
              onClick={() => {
                duplicate(menu.id);
                setMenu(undefined);
              }}
            >
              Dupliquer
            </button>
            {(() => {
              const seg = segments.find((x) => x.id === menu.id);
              if (!seg) return null;
              const patch = (change: Partial<Segment>) => {
                setSegments(segments.map((x) => (x.id === seg.id ? { ...x, ...change } : x)));
                setMenu(undefined);
              };
              return (
                <>
                  <button onClick={() => patch({ volume: (seg.volume ?? 1) === 0 ? undefined : 0 })}>
                    {(seg.volume ?? 1) === 0 ? 'Remettre le son' : 'Couper le son'}
                  </button>
                  <button onClick={() => patch({ duck: seg.duck ? undefined : true })}>
                    {seg.duck ? 'Musique normale' : 'Baisser la musique ici'}
                  </button>
                  <button onClick={() => patch({ speed: seg.speed ? undefined : 0.5 })}>{seg.speed ? 'Vitesse normale' : 'Ralenti ×0,5'}</button>
                  <button
                    onClick={() => {
                      setAdjust(seg.clip, { rotate: ((((adjusts[seg.clip]?.rotate ?? 0) + 90) % 360) as ClipAdjust['rotate']) });
                      setMenu(undefined);
                    }}
                  >
                    Tourner le rush ↻ 90°
                  </button>
                  <button
                    onClick={() => {
                      setTab('image');
                      setMenu(undefined);
                    }}
                  >
                    Retoucher l'image…
                  </button>
                </>
              );
            })()}
            <button
              className="danger"
              onClick={() => {
                removeSegment(menu.id);
                setMenu(undefined);
              }}
            >
              Supprimer <kbd>Suppr</kbd>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Style de la vidéo de l'aperçu : rotation, miroir, horizon, couleurs et cadrage, comme à l'export.
 * Pour un quart de tour, l'élément vidéo prend la forme inverse du cadre avant d'être tourné.
 */
function videoStyle(adj: ClipAdjust | undefined, fmtW: number, fmtH: number, frame: { x: number; y: number }): CSSProperties {
  const st = previewStyle(adj, fmtW, fmtH);
  const pos = previewObjectPosition(adj, frame.x, frame.y);
  const css: CSSProperties = {
    objectPosition: `${pos.x * 100}% ${pos.y * 100}%`,
    transform: st.transform === 'none' ? undefined : st.transform,
    filter: st.filter === 'none' ? undefined : st.filter,
  };
  if (adj?.rotate === 90 || adj?.rotate === 270) {
    const a = fmtW / fmtH;
    Object.assign(css, { inset: 'auto', width: `${100 / a}%`, height: `${100 * a}%`, left: `${(100 - 100 / a) / 2}%`, top: `${(100 - 100 * a) / 2}%` });
  }
  return css;
}

function shortName(file: string | undefined): string {
  return (file ?? '').replace(/\.[^.]+$/, '').replace(/^DJI_\d+_/, '');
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


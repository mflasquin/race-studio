import { useCallback, useEffect, useState } from 'react';
import {
  bitrateForSize,
  estimateSizeMB,
  FORMAT_IDS,
  FORMATS,
  formatDuration,
  outputSize,
  PRESET_IDS,
  PRESETS,
  resolveExportSettings,
  STRAVA_VIDEO_S,
  TITLE_DEFAULT_S,
  type ExportPrefs,
  type ExportSettings,
  type FormatId,
  type PresetId,
  type Project,
} from '@race-studio/core';
import { api, type ExportJob } from './api.ts';

interface Props {
  project: Project;
  setProject: (fn: (p: Project) => Project) => void;
  /** Durée du montage, en secondes. */
  duration: number;
  hasTrack: boolean;
  hasMusic: boolean;
  /** Instant du montage affiché (pour l'image de couverture). */
  montageTime?: number;
  /** Format de l'aperçu (pour l'image de couverture). */
  previewFormat: FormatId;
}

const DEFAULT_PREFS: ExportPrefs = { presets: ['share'], overlay: true, music: true, title: true };
const SHORT_SIDES = [720, 1080, 1440, 1512, 2160];

function sizeLabel(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1).replace('.', ',')} Go` : `${Math.round(mb)} Mo`;
}

function describe(s: ExportSettings): string {
  const { width, height } = outputSize(s.format, s.shortSide);
  return `${width}×${height} · ${s.fps} i/s · ${s.codec === 'hevc' ? 'HEVC' : 'H.264'} · ${s.bitrateMbps} Mb/s`;
}

export function ExportPanel(p: Props) {
  const prefs = p.project.exportPrefs ?? DEFAULT_PREFS;
  const custom = p.project.exportPrefs?.custom;
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [message, setMessage] = useState<string>();
  const [targetMB, setTargetMB] = useState('');
  const [stravaFormat, setStravaFormat] = useState<FormatId>('portrait45');

  const setPrefs = (patch: Partial<ExportPrefs>) => p.setProject((pr) => ({ ...pr, exportPrefs: { ...(pr.exportPrefs ?? DEFAULT_PREFS), ...patch } }));
  const togglePreset = (id: PresetId, on: boolean) =>
    setPrefs({ presets: on ? [...prefs.presets.filter((x) => x !== id), id] : prefs.presets.filter((x) => x !== id) });
  const setCustom = (patch: Partial<ExportSettings> | undefined) =>
    setPrefs({ custom: patch === undefined ? undefined : resolveExportSettings({ ...(custom ?? PRESETS.share.settings), ...patch }) });

  const title = p.project.title;
  const setTitle = (patch: Partial<NonNullable<Project['title']>>) =>
    p.setProject((pr) => ({ ...pr, title: { text: '', ...pr.title, ...patch } }));

  // Suivi des exports en cours.
  const refresh = useCallback(async () => {
    try {
      setJobs((await api.exports()).jobs);
    } catch {
      // serveur indisponible : on réessaiera
    }
  }, []);
  const active = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void refresh(), 1000);
    return () => clearInterval(t);
  }, [active, refresh]);

  const withOptions = (s: ExportSettings): ExportSettings => ({ ...s, overlay: prefs.overlay, music: prefs.music, title: prefs.title });
  const chosen: { label: string; settings: ExportSettings }[] = [
    ...PRESET_IDS.filter((id) => prefs.presets.includes(id)).map((id) => ({ label: PRESETS[id].label, settings: withOptions(PRESETS[id].settings) })),
    ...(custom ? [{ label: 'Personnalisé', settings: withOptions(custom) }] : []),
  ];
  const totalMB = chosen.reduce((a, c) => a + estimateSizeMB(c.settings, p.duration), 0);

  async function start() {
    setMessage(undefined);
    try {
      await api.addExports(chosen);
      await refresh();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  async function cover() {
    if (p.montageTime === undefined) return setMessage('Clique dans la frise du montage à l’instant voulu.');
    try {
      const { file } = await api.cover(p.montageTime, p.previewFormat);
      setMessage(`Image enregistrée : ${file}`);
      await api.reveal(file);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  // Strava : fichiers à joindre soi-même à l'activité (aucune connexion au compte Strava).
  async function stravaImage() {
    if (p.montageTime === undefined) return setMessage("Clique dans la frise du montage sur l'image à mettre en fond.");
    try {
      const { file } = await api.stravaImage(p.montageTime);
      setMessage(`Image Strava enregistrée : ${file}`);
      await api.reveal(file);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  async function stravaVideo() {
    setMessage(undefined);
    try {
      // Strava recompresse la vidéo : 1080p à 30 i/s suffit, le fichier reste léger à envoyer.
      await api.stravaVideo({ format: stravaFormat, shortSide: 1080, fps: 30, codec: 'h264', bitrateMbps: 10, overlay: prefs.overlay, music: prefs.music, title: false });
      await refresh();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  return (
    <div className="export">
      <h2>Formats</h2>
      <ul className="presets">
        {PRESET_IDS.map((id) => {
          const pr = PRESETS[id];
          return (
            <li key={id}>
              <label className="check">
                <input type="checkbox" checked={prefs.presets.includes(id)} onChange={(e) => togglePreset(id, e.target.checked)} />
                <span>
                  <strong>{pr.label}</strong> <span className="muted small">{pr.hint}</span>
                  <br />
                  <span className="muted small">
                    {describe(pr.settings)} · ≈ {sizeLabel(estimateSizeMB(pr.settings, p.duration))}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
        <li>
          <label className="check">
            <input type="checkbox" checked={!!custom} onChange={(e) => setCustom(e.target.checked ? {} : undefined)} />
            <span>
              <strong>Personnalisé</strong>
              {custom && (
                <>
                  <br />
                  <span className="muted small">
                    {describe(custom)} · ≈ {sizeLabel(estimateSizeMB(custom, p.duration))}
                  </span>
                </>
              )}
            </span>
          </label>
          {custom && (
            <div className="custom">
              <select value={custom.format} onChange={(e) => setCustom({ format: e.target.value as FormatId })}>
                {FORMAT_IDS.map((f) => (
                  <option key={f} value={f}>
                    {FORMATS[f].label}
                  </option>
                ))}
              </select>
              <select value={custom.shortSide} onChange={(e) => setCustom({ shortSide: Number(e.target.value) })}>
                {SHORT_SIDES.map((v) => (
                  <option key={v} value={v}>
                    {v === 1512 ? '1512p (2,7K)' : v === 2160 ? '2160p (4K)' : `${v}p`}
                  </option>
                ))}
              </select>
              <select value={custom.fps} onChange={(e) => setCustom({ fps: Number(e.target.value) as 30 | 60 })}>
                <option value={60}>60 i/s</option>
                <option value={30}>30 i/s</option>
              </select>
              <select value={custom.codec} onChange={(e) => setCustom({ codec: e.target.value as 'h264' | 'hevc' })}>
                <option value="h264">H.264 (se lit partout)</option>
                <option value="hevc">HEVC (plus léger)</option>
              </select>
              <label>
                Débit
                <input type="number" min={0.5} step={0.5} value={custom.bitrateMbps} onChange={(e) => setCustom({ bitrateMbps: Number(e.target.value) })} />
                Mb/s
              </label>
              <label>
                ou taille visée
                <input type="number" min={1} placeholder="Mo" value={targetMB} onChange={(e) => setTargetMB(e.target.value)} />
                <button disabled={!Number(targetMB) || p.duration <= 0} onClick={() => setCustom({ bitrateMbps: bitrateForSize(Number(targetMB), p.duration) })}>
                  Calculer
                </button>
              </label>
            </div>
          )}
        </li>
      </ul>

      <h2 className="sub">Options</h2>
      <div className="options">
        <label className="check">
          <input type="checkbox" checked={prefs.overlay} onChange={(e) => setPrefs({ overlay: e.target.checked })} disabled={!p.hasTrack} />
          Widgets de la montre
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.music} onChange={(e) => setPrefs({ music: e.target.checked })} disabled={!p.hasMusic} />
          Musique <span className="muted small">(sinon : son original seul)</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={prefs.title} onChange={(e) => setPrefs({ title: e.target.checked })} />
          Titre d'ouverture
        </label>
      </div>

      <h2 className="sub">Titre d'ouverture</h2>
      <div className="title-form">
        <input value={title?.text ?? ''} placeholder="Nom de la course (vide : pas de titre)" onChange={(e) => setTitle({ text: e.target.value })} />
        <input value={title?.sub ?? ''} placeholder="Deuxième ligne : date, distance…" onChange={(e) => setTitle({ sub: e.target.value || undefined })} />
        <label className="small">
          Durée
          <input
            type="number"
            min={1}
            max={15}
            step={0.5}
            value={title?.duration ?? TITLE_DEFAULT_S}
            onChange={(e) => setTitle({ duration: Number(e.target.value) || TITLE_DEFAULT_S })}
          />
          s · {p.project.logo ? `logo : ${p.project.logo}` : 'pas de logo (mets un .png dans le dossier de la course)'}
        </label>
        <p className="muted small">Visible dans l'aperçu au début du montage.</p>
      </div>

      <div className="export-go">
        <button className="primary" onClick={() => void start()} disabled={chosen.length === 0 || p.duration <= 0}>
          Exporter {chosen.length > 1 ? `${chosen.length} vidéos` : 'la vidéo'}
        </button>
        <span className="muted small">
          {formatDuration(p.duration)} de montage{chosen.length > 0 ? ` · ≈ ${sizeLabel(totalMB)} en tout` : ''}
        </span>
      </div>
      <button className="link small" onClick={() => void cover()}>
        Image de couverture à cet instant ({FORMATS[p.previewFormat].label})
      </button>
      <h2 className="sub">Strava</h2>
      <div className="strava">
        <p className="muted small">
          Deux fichiers à joindre toi-même à ton activité Strava (rien n'est envoyé) : une image avec le parcours et tes chiffres, et une
          vidéo courte (Strava coupe après 30 s).
        </p>
        <button onClick={() => void stravaImage()} disabled={!p.hasTrack}>
          Image récap (fond : l'image à cet instant)
        </button>
        <div className="strava-video">
          <button onClick={() => void stravaVideo()} disabled={p.duration <= 0}>
            Vidéo de {Math.round(STRAVA_VIDEO_S)} s
          </button>
          <select value={stravaFormat} onChange={(e) => setStravaFormat(e.target.value as FormatId)}>
            {FORMAT_IDS.map((f) => (
              <option key={f} value={f}>
                {FORMATS[f].label}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small">Vidéo : le départ, quelques morceaux pris dans tout le montage, et l'arrivée. Widgets et musique selon les options ci-dessus.</p>
      </div>
      {message && <p className="small warn-text">{message}</p>}

      {jobs.length > 0 && (
        <>
          <h2 className="sub">Exports</h2>
          <ul className="jobs">
            {jobs.map((j) => (
              <li key={j.id} className={j.status}>
                <div className="job-head">
                  <strong>{j.label}</strong>
                  <span className="muted small">{STATUS[j.status]}</span>
                  <span className="spacer" />
                  {(j.status === 'queued' || j.status === 'running') && <button onClick={() => void api.cancelExport(j.id).then(refresh)}>Annuler</button>}
                  {j.status === 'done' && <button onClick={() => void api.reveal(j.file)}>Voir le fichier</button>}
                </div>
                {j.status === 'running' && (
                  <>
                    <div className="counter-bar">
                      <div style={{ width: `${Math.round(j.progress * 100)}%` }} />
                    </div>
                    <span className="muted small">
                      {Math.round(j.progress * 100)} %{j.etaSec !== undefined ? ` · encore ${formatDuration(j.etaSec)}` : ''}
                    </span>
                  </>
                )}
                <span className="muted small">
                  {j.file}
                  {j.sizeMB !== undefined ? ` · ${sizeLabel(j.sizeMB)}` : ''}
                </span>
                {j.error && <span className="small error">{j.error}</span>}
              </li>
            ))}
          </ul>
          {!active && (
            <button className="link small" onClick={() => void api.clearExports().then(refresh)}>
              Vider la liste
            </button>
          )}
        </>
      )}
    </div>
  );
}

const STATUS: Record<ExportJob['status'], string> = {
  queued: 'en attente',
  running: 'en cours',
  done: 'terminé',
  error: 'échec',
  cancelled: 'annulé',
};

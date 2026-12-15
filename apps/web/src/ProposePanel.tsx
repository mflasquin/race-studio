import { useEffect, useRef, useState } from 'react';
import { api, type ProposeJob } from './api.ts';

const HIDDEN_KEY = 'race-studio:propose-hidden';

function elapsed(job: ProposeJob, now: number): string {
  const s = Math.round(((job.finishedAt ?? now) - job.startedAt) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`;
}

/**
 * « Proposer des extraits » : Claude regarde les rushs et propose un montage.
 * Il tourne en coulisses (Claude Code avec l'abonnement) ; le résultat devient une version.
 */
export function ProposePanel({
  ready,
  flush,
  onApplied,
  onOpenVersions,
}: {
  /** Les copies d'aperçu sont prêtes (les planches en sont tirées). */
  ready: boolean;
  flush: () => Promise<void>;
  /** La proposition est en place : recharger le projet. */
  onApplied: () => void;
  onOpenVersions: () => void;
}) {
  const [job, setJob] = useState<ProposeJob | null>(null);
  const [instruction, setInstruction] = useState('');
  const [model, setModel] = useState<'opus' | 'sonnet'>('opus');
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(Date.now());
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(HIDDEN_KEY));
  // Vu en cours pendant cet affichage : à la fin, on recharge le projet (une seule fois).
  const sawRunning = useRef(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api.propose();
        if (stop) return;
        setJob(r.job);
        if (r.job?.status === 'running') sawRunning.current = true;
        else if (sawRunning.current) {
          sawRunning.current = false;
          if (r.job?.status === 'done') onApplied();
        }
      } catch {
        // Serveur momentanément absent : on réessaie.
      }
      if (!stop) timer = setTimeout(poll, sawRunning.current ? 1000 : 4000);
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const running = job?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  async function start() {
    setError(undefined);
    try {
      await flush();
      const r = await api.startPropose(instruction, model);
      sawRunning.current = true;
      setJob(r.job);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function hide() {
    if (!job) return;
    const key = String(job.startedAt);
    sessionStorage.setItem(HIDDEN_KEY, key);
    setHidden(key);
  }

  const showResult = job && !running && hidden !== String(job.startedAt);

  return (
    <div className="propose">
      <h2>Proposer des extraits</h2>
      {!running && (
        <>
          <p className="muted small">
            Claude regarde tes rushs (une image toutes les 5 s) et les données de la montre, puis propose un montage calé sur la musique. Ton montage actuel est
            gardé dans les versions.
          </p>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Consigne (facultatif) : « plus de plans de l'arrivée », « évite le rush 0004 »…"
            rows={2}
            maxLength={500}
          />
          <div className="propose-row">
            <select value={model} onChange={(e) => setModel(e.target.value as 'opus' | 'sonnet')} title="Modèle de Claude">
              <option value="opus">Opus (meilleur)</option>
              <option value="sonnet">Sonnet (plus rapide)</option>
            </select>
            <button className="primary" disabled={!ready} onClick={() => void start()}>
              Proposer des extraits
            </button>
          </div>
          {!ready && <p className="muted small">Attends que les copies d'aperçu soient prêtes.</p>}
        </>
      )}
      {running && job && (
        <div className="propose-running">
          <span className="spinner" />
          <div>
            <strong>{job.phase}</strong>
            <span className="muted small"> {elapsed(job, now)} · en général une à deux minutes</span>
          </div>
          <button onClick={() => void api.cancelPropose()}>Arrêter</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {showResult && job.status === 'error' && (
        <div className="propose-result error-box">
          <p className="error">{job.error}</p>
          <button onClick={hide}>OK</button>
        </div>
      )}
      {showResult && job.status === 'done' && (
        <div className="propose-result">
          <p>
            <strong>
              Proposition en place : {job.segments} morceaux, {job.duration?.toFixed(1).replace('.', ',')} s
            </strong>{' '}
            <span className="muted small">({elapsed(job, now)})</span>
          </p>
          {job.comment && <p className="small">{job.comment}</p>}
          {job.warnings?.map((w) => (
            <p key={w} className="badge error">
              {w}
            </p>
          ))}
          <p className="muted small">Relis chaque morceau avant d'exporter. Ton montage d'avant est dans « Versions ».</p>
          <div className="propose-row">
            <button onClick={onOpenVersions}>Versions…</button>
            <button onClick={hide}>OK</button>
          </div>
        </div>
      )}
    </div>
  );
}

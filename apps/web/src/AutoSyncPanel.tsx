import { useState } from 'react';
import { formatDuration, formatOffset, type AutoSyncResult } from '@race-studio/core';
import { api, type AutoSyncAnswer } from './api.ts';

// Calage automatique : le serveur compare l'orientation enregistrée par la caméra (foulées, départ)
// à la cadence de la montre et propose un décalage. Rien n'est changé avant « Appliquer ».

const CONFIDENCE: Record<AutoSyncResult['confidence'], string> = {
  high: 'sûr : la cadence et le départ concordent',
  medium: 'probable : à vérifier sur la vidéo',
  low: 'incertain : vérifie bien avant de garder',
};

export function AutoSyncPanel(p: {
  offsetSec: number;
  disabled: boolean;
  clipName: (id: string) => string;
  onApply: (offsetSec: number, start?: { clipId: string; atSec: number }) => void;
  onGoTo: (clipId: string, atSec: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<AutoSyncAnswer>();
  const [error, setError] = useState<string>();

  async function run() {
    setBusy(true);
    setError(undefined);
    setAnswer(undefined);
    try {
      setAnswer(await api.autoSync());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const r = answer?.result;
  const gap = r ? r.offsetSec - p.offsetSec : 0;
  const skipped = answer?.clips.filter((c) => c.status !== 'ok') ?? [];

  return (
    <div className="autosync">
      <button onClick={run} disabled={p.disabled || busy}>
        {busy ? 'Recherche…' : 'Trouver le décalage tout seul'}
      </button>
      {busy && <p className="muted small">Lecture des mouvements de la caméra dans chaque rush (quelques secondes par rush la première fois).</p>}
      {error && <p className="error small">{error}</p>}
      {answer && !r && <p className="warn-text small">{answer.reason}</p>}
      {r && (
        <div className="autosync-result">
          <p>
            Décalage trouvé : <strong>{r.offsetSec.toLocaleString('fr-FR')} s</strong>{' '}
            <span className="muted small">({formatOffset(r.offsetSec)})</span>
          </p>
          <p className="small">
            {Math.abs(gap) < 0.05 ? 'Identique au décalage actuel.' : `Écart avec l'actuel : ${gap > 0 ? '+' : '−'}${Math.abs(gap).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s.`}{' '}
            <span className={r.confidence === 'high' ? 'ok-text' : 'warn-text'}>{CONFIDENCE[r.confidence]}</span>
          </p>
          {r.start ? (
            <p className="small muted">
              Départ repéré à {formatDuration(r.start.atSec)}
              {(r.start.atSec % 1).toFixed(1).slice(1).replace('.', ',')} dans {p.clipName(r.start.clipId)}{' '}
              <button className="link" onClick={() => p.onGoTo(r.start!.clipId, r.start!.atSec)}>
                y aller
              </button>
            </p>
          ) : (
            <p className="small muted">Pas de départ dans les rushs : calage par la cadence seule ({r.compared} s de course comparées), précis à quelques secondes.</p>
          )}
          {skipped.length > 0 && (
            <p className="small muted">Sans mesure de mouvement : {skipped.map((c) => p.clipName(c.id)).join(', ')}.</p>
          )}
          <div className="autosync-actions">
            <button className="primary" onClick={() => (p.onApply(r.offsetSec, r.start), setAnswer(undefined))}>
              Appliquer
            </button>
            <button onClick={() => setAnswer(undefined)}>Ignorer</button>
          </div>
        </div>
      )}
    </div>
  );
}

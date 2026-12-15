import { useEffect, useState, type FormEvent } from 'react';
import { api, type VersionInfo } from './api.ts';

function when(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * Versions du montage : photos du projet qu'on peut remettre plus tard.
 * La sauvegarde automatique continue à côté.
 */
export function VersionsPanel({
  flush,
  onRestored,
  onClose,
}: {
  /** Enregistre tout de suite le montage en cours (avant de prendre la photo). */
  flush: () => Promise<void>;
  onRestored: () => void;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<VersionInfo[]>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<{ id: string; action: 'restore' | 'delete' }>();
  const [editing, setEditing] = useState<{ id: string; name: string }>();

  const refresh = () =>
    api
      .versions()
      .then((r) => setVersions(r.versions))
      .catch((e: unknown) => setError((e as Error).message));

  useEffect(() => void refresh(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editing) setEditing(undefined);
      else if (confirm) setConfirm(undefined);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirm, editing]);

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await flush();
      await api.addVersion(name);
      setName('');
      await refresh();
    });
  }

  function restore(id: string) {
    void run(async () => {
      await flush();
      await api.restoreVersion(id);
      onRestored();
    });
  }

  function remove(id: string) {
    void run(async () => {
      await api.deleteVersion(id);
      setConfirm(undefined);
      await refresh();
    });
  }

  function rename(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const { id, name: n } = editing;
    void run(async () => {
      await api.renameVersion(id, n);
      setEditing(undefined);
      await refresh();
    });
  }

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal versions" role="dialog" aria-label="Versions du montage">
        <header className="modal-head">
          <h2>Versions du montage</h2>
          <button className="close" onClick={onClose} aria-label="Fermer">
            ×
          </button>
        </header>
        <p className="muted small">
          Ton montage est enregistré automatiquement à chaque changement. Une version est une photo que tu peux remettre plus tard.
        </p>
        <form className="version-new" onSubmit={save}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nom de la version (ex. « avant de couper la fin »)"
            maxLength={80}
            autoFocus
          />
          <button type="submit" className="primary" disabled={busy}>
            Enregistrer une version
          </button>
        </form>
        {error && <p className="error">{error}</p>}
        <ul className="version-list">
          {versions?.length === 0 && <li className="muted empty">Aucune version pour l'instant.</li>}
          {versions?.map((v) => (
            <li key={v.id} className={v.auto ? 'auto' : ''}>
              {editing?.id === v.id ? (
                <form className="version-rename" onSubmit={rename}>
                  <input value={editing.name} onChange={(e) => setEditing({ id: v.id, name: e.target.value })} maxLength={80} autoFocus />
                  <button type="submit" disabled={busy}>
                    OK
                  </button>
                </form>
              ) : (
                <div className="version-info">
                  <strong onDoubleClick={() => setEditing({ id: v.id, name: v.name })} title="Double-clic pour renommer">
                    {v.name}
                  </strong>
                  <span className="muted small">
                    {when(v.savedAt)} · {v.segments} morceau{v.segments > 1 ? 'x' : ''}
                    {v.auto && ' · faite automatiquement'}
                  </span>
                  {v.note && <span className="version-note small">{v.note}</span>}
                </div>
              )}
              {confirm?.id === v.id ? (
                <div className="version-confirm">
                  <span>{confirm.action === 'restore' ? 'Remplacer le montage actuel ?' : 'Supprimer cette version ?'}</span>
                  <button
                    className={confirm.action === 'delete' ? 'danger' : 'primary'}
                    disabled={busy}
                    onClick={() => (confirm.action === 'restore' ? restore(v.id) : remove(v.id))}
                  >
                    Oui
                  </button>
                  <button onClick={() => setConfirm(undefined)}>Non</button>
                </div>
              ) : (
                <div className="version-actions">
                  <button disabled={busy} onClick={() => setConfirm({ id: v.id, action: 'restore' })}>
                    Remettre
                  </button>
                  <button disabled={busy} onClick={() => setEditing({ id: v.id, name: v.name })} title="Renommer">
                    ✎
                  </button>
                  <button disabled={busy} onClick={() => setConfirm({ id: v.id, action: 'delete' })} title="Supprimer">
                    🗑
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <p className="muted small">Avant de remettre une version, le montage actuel est gardé dans la liste : rien n'est perdu.</p>
      </div>
    </div>
  );
}

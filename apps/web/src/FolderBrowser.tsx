import { useEffect, useState } from 'react';
import { api, type BrowseResult } from './api.ts';

/** Fenêtre pour choisir le dossier d'une course en naviguant dans les dossiers du disque. */
export function FolderBrowser({
  start,
  onChoose,
  onCancel,
}: {
  start?: string;
  onChoose: (path: string) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useState<BrowseResult>();
  const [error, setError] = useState<string>();

  function go(path?: string) {
    setError(undefined);
    api
      .browse(path)
      .then(setData)
      .catch((e: unknown) => {
        // Dossier de départ disparu : on repart du dossier perso.
        if (!data && path) go();
        else setError((e as Error).message);
      });
  }

  useEffect(() => go(start), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const looksLikeRace = data && (data.project || (data.videos > 0 && data.fit > 0));
  const content = data && [
    data.videos > 0 && `${data.videos} vidéo${data.videos > 1 ? 's' : ''}`,
    data.fit > 0 && `${data.fit} fichier${data.fit > 1 ? 's' : ''} .fit`,
    data.project && 'projet race-studio',
  ].filter(Boolean);

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal browser" role="dialog" aria-label="Choisir le dossier de la course">
        <header className="modal-head">
          <h2>Choisir le dossier de la course</h2>
          <button className="close" onClick={onCancel} aria-label="Fermer">
            ×
          </button>
        </header>
        <div className="browser-body">
          <nav className="browser-places">
            {data?.places.map((p) => (
              <button key={p.path} className={data.path === p.path ? 'selected' : ''} onClick={() => go(p.path)}>
                {p.name}
              </button>
            ))}
          </nav>
          <div className="browser-main">
            <div className="browser-path">
              <button disabled={!data?.parent} onClick={() => data?.parent && go(data.parent)} title="Dossier parent">
                ↑
              </button>
              <span title={data?.path}>
                <bdi>{data?.path}</bdi>
              </span>
            </div>
            <ul className="browser-list">
              {data?.dirs.map((d) => (
                <li key={d.path}>
                  <button onClick={() => go(d.path)} onDoubleClick={() => onChoose(d.path)}>
                    <span className="folder-icon">📁</span>
                    {d.name}
                    {d.project && <span className="badge">projet</span>}
                  </button>
                </li>
              ))}
              {data && data.dirs.length === 0 && <li className="muted empty">Aucun sous-dossier.</li>}
            </ul>
            {error && <p className="error">{error}</p>}
          </div>
        </div>
        <footer className="modal-foot">
          <span className={looksLikeRace ? 'ok' : 'muted'}>
            {content && content.length > 0 ? `Ce dossier contient : ${content.join(', ')}.` : 'Ni vidéo ni .fit dans ce dossier.'}
          </span>
          <span className="spacer" />
          <button onClick={onCancel}>Annuler</button>
          <button className="primary" disabled={!data} onClick={() => data && onChoose(data.path)}>
            Ouvrir ce dossier
          </button>
        </footer>
      </div>
    </div>
  );
}

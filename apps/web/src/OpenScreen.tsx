import { useEffect, useState, type FormEvent } from 'react';
import { api, type ProjectView } from './api.ts';
import { FolderBrowser } from './FolderBrowser.tsx';
import { ThemeToggle } from './theme.tsx';

export function OpenScreen({ onOpened }: { onOpened: (v: ProjectView) => void }) {
  const [folder, setFolder] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [browsing, setBrowsing] = useState(false);

  useEffect(() => {
    api
      .recent()
      .then((r) => {
        setRecent(r.folders);
        if (r.folders[0]) setFolder(r.folders[0]);
      })
      .catch(() => setError('Le serveur ne répond pas. Lance « npm run dev ».'));
  }, []);

  async function open(path: string) {
    setBusy(true);
    setError(undefined);
    try {
      onOpened(await api.open(path));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void open(folder);
  }

  return (
    <main className="open-screen">
      <div className="open-head">
        <h1>race-studio</h1>
        <ThemeToggle />
      </div>
      <p className="muted">
        Ouvre le dossier d'une course : il doit contenir les rushs, le fichier .fit de la montre et, si tu veux, la musique et le logo.
      </p>
      <form onSubmit={submit} className="open-form">
        <input
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="/Users/…/Documents/courses/cross-nuille"
          spellCheck={false}
          autoFocus
        />
        <button type="button" disabled={busy} onClick={() => setBrowsing(true)}>
          Parcourir…
        </button>
        <button type="submit" className="primary" disabled={busy || !folder.trim()}>
          {busy ? 'Ouverture…' : 'Ouvrir'}
        </button>
      </form>
      {browsing && (
        <FolderBrowser
          start={folder.trim() || undefined}
          onCancel={() => setBrowsing(false)}
          onChoose={(path) => {
            setBrowsing(false);
            setFolder(path);
            void open(path);
          }}
        />
      )}
      {busy && <p className="muted">Lecture des rushs et du .fit…</p>}
      {error && <p className="error">{error}</p>}
      {recent.length > 0 && (
        <section>
          <h2>Récents</h2>
          <ul className="recent">
            {recent.map((f) => (
              <li key={f}>
                <button className="link" disabled={busy} onClick={() => void open(f)}>
                  {f}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

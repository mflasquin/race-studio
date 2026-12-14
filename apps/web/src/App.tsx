import { useEffect, useState } from 'react';
import { api, type ProjectView } from './api.ts';
import { OpenScreen } from './OpenScreen.tsx';
import { Editor } from './Editor.tsx';

export function App() {
  const [view, setView] = useState<ProjectView>();
  const [checked, setChecked] = useState(false);

  // Si le serveur a déjà un projet ouvert, on y retourne directement.
  useEffect(() => {
    api
      .current()
      .then((v) => v && setView(v))
      .catch(() => undefined)
      .finally(() => setChecked(true));
  }, []);

  if (!checked) return null;
  if (!view) return <OpenScreen onOpened={setView} />;
  return <Editor key={view.folder} view={view} onClose={() => setView(undefined)} onReload={() => api.open(view.folder).then(setView)} />;
}

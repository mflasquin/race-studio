import { useEffect, useState } from 'react';

export function App() {
  const [server, setServer] = useState<'…' | 'ok' | 'injoignable'>('…');

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? setServer('ok') : setServer('injoignable')))
      .catch(() => setServer('injoignable'));
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>race-studio</h1>
      <p>Serveur : {server}</p>
    </main>
  );
}

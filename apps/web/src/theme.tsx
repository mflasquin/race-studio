import { useState } from 'react';

// Thème de l'interface : sombre par défaut, clair au choix (gardé dans le navigateur).

export type Theme = 'light' | 'dark';
const KEY = 'race-studio:theme';

export function savedTheme(): Theme {
  return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
}

export function applyTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
}

/** Bouton pour passer du thème clair au sombre et inversement. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const toggle = () => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    localStorage.setItem(KEY, next);
    applyTheme(next);
    setTheme(next);
  };
  return (
    <button className="theme-toggle" onClick={toggle} title={theme === 'light' ? 'Passer en thème sombre' : 'Passer en thème clair'} aria-label="Changer de thème">
      {theme === 'light' ? '☾' : '☀'}
    </button>
  );
}

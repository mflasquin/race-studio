import { useState } from 'react';
import {
  describeGrade,
  GRADE_LOOKS,
  GRADE_STRENGTH_DEFAULT,
  gradeFilterId,
  type ClipAdjust,
  type GradeLook,
  type GradeRecipe,
  type GradeSettings,
} from '@race-studio/core';
import { api } from './api.ts';

/**
 * Étalonnage du montage : correction automatique de chaque rush (même lumière, blancs justes)
 * et style pour tout le montage. Bouton « maintenir pour voir sans » pour comparer.
 */
export function GradePanel({
  grade,
  clipIds,
  clipId,
  recipe,
  onChange,
  onCompare,
}: {
  grade: GradeSettings | undefined;
  clipIds: string[];
  /** Rush affiché, pour dire ce que la correction lui fait. */
  clipId?: string;
  recipe?: GradeRecipe;
  onChange: (next: GradeSettings | undefined) => void;
  /** Vrai tant qu'on maintient le bouton de comparaison. */
  onCompare: (off: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const g = grade ?? {};
  const strength = g.strength ?? GRADE_STRENGTH_DEFAULT;
  const look = g.look ?? 'naturel';
  const missing = clipIds.filter((id) => !g.stats?.[id]);

  const set = (patch: Partial<GradeSettings>) => {
    const next = { ...g, ...patch };
    if (!next.auto) delete next.auto;
    if (next.look === 'naturel') delete next.look;
    onChange(Object.keys(next).length ? next : undefined);
  };

  async function analyze(enable: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.gradeAnalyze();
      set({ ...(enable ? { auto: true } : {}), stats: { ...g.stats, ...r.stats } });
      if (r.missing.length) setError(`${r.missing.length} rush(s) sans copie d'aperçu : pas encore mesurés.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function toggleAuto(on: boolean) {
    if (on && missing.length) void analyze(true);
    else set({ auto: on || undefined });
  }

  const active = !!g.auto || look !== 'naturel';

  return (
    <div className="grade-panel">
      <h3>Étalonnage du montage</h3>
      <p className="muted small">Pour tous les rushs, dans l'aperçu comme à l'export.</p>
      <label className="check">
        <input type="checkbox" checked={!!g.auto} disabled={busy} onChange={(e) => toggleAuto(e.target.checked)} />
        <span>
          Étalonnage automatique
          <span className="muted small"> : même lumière d'un rush à l'autre, blancs justes, noirs et blancs bien placés.</span>
        </span>
      </label>
      {busy && <p className="muted small">Mesure des rushs… (une dizaine de secondes la première fois)</p>}
      {g.auto && (
        <div className="adj-slider">
          <span className="adj-label">Force</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={strength}
            onChange={(e) => set({ strength: Number(e.target.value) })}
            onDoubleClick={() => set({ strength: undefined })}
            title="Double-clic : valeur par défaut"
          />
          <span className="adj-value">{Math.round(strength * 100)} %</span>
        </div>
      )}
      <div className="adj-group">
        <span className="adj-label">Style</span>
        <div className="adj-buttons">
          {GRADE_LOOKS.map((l) => (
            <button key={l.id} className={look === l.id ? 'active' : ''} onClick={() => set({ look: l.id as GradeLook })}>
              {l.label}
            </button>
          ))}
        </div>
      </div>
      {g.auto && clipId && (
        <p className="muted small">
          Ce rush : {g.stats?.[clipId] ? describeGrade(g.stats[clipId], recipe).toLowerCase() : 'pas encore mesuré'}.
        </p>
      )}
      <div className="adj-buttons">
        <button
          disabled={!active}
          onPointerDown={() => onCompare(true)}
          onPointerUp={() => onCompare(false)}
          onPointerLeave={() => onCompare(false)}
          title="Maintiens le bouton enfoncé pour voir l'image sans étalonnage"
        >
          Maintenir pour voir sans
        </button>
        {g.auto && (
          <button disabled={busy} onClick={() => void analyze(false)} title="À refaire si des rushs ont été ajoutés ou remplacés">
            Mesurer à nouveau
          </button>
        )}
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** Filtres SVG de l'aperçu, un par correction (même calcul que les filtres ffmpeg de l'export). */
export function GradeDefs({ adjusts }: { adjusts: Record<string, ClipAdjust | undefined> }) {
  const recipes = new Map<string, GradeRecipe>();
  for (const a of Object.values(adjusts)) if (a?.grade) recipes.set(gradeFilterId(a.grade), a.grade);
  if (recipes.size === 0) return null;
  return (
    <svg aria-hidden style={{ position: 'absolute', width: 0, height: 0 }}>
      <defs>
        {[...recipes].map(([id, r]) => (
          <filter key={id} id={id} colorInterpolationFilters="sRGB">
            <feComponentTransfer>
              <feFuncR type="linear" slope={r.slope[0]} intercept={r.offset[0]} />
              <feFuncG type="linear" slope={r.slope[1]} intercept={r.offset[1]} />
              <feFuncB type="linear" slope={r.slope[2]} intercept={r.offset[2]} />
            </feComponentTransfer>
            {r.gamma !== 1 && (
              <feComponentTransfer>
                <feFuncR type="gamma" amplitude={1} exponent={r.gamma} offset={0} />
                <feFuncG type="gamma" amplitude={1} exponent={r.gamma} offset={0} />
                <feFuncB type="gamma" amplitude={1} exponent={r.gamma} offset={0} />
              </feComponentTransfer>
            )}
            {r.saturation !== 1 && <feColorMatrix type="saturate" values={String(r.saturation)} />}
          </filter>
        ))}
      </defs>
    </svg>
  );
}

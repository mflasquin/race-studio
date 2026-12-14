import { SPEEDS, TILT_MAX, type ClipAdjust, type ClipInfo, type Segment } from '@race-studio/core';

interface Props {
  clip: ClipInfo;
  adjust: ClipAdjust | undefined;
  onAdjust: (change: Partial<ClipAdjust>) => void;
  onReset: () => void;
  /** Morceau du montage sous la tête de lecture (pour sa vitesse). */
  seg?: Segment;
  onSpeed: (speed: number | undefined) => void;
}

const speedLabel = (s: number) => `×${String(s).replace('.', ',')}`;

/** Retouches du rush affiché (valables pour tous ses morceaux) et vitesse du morceau en cours. */
export function ImagePanel({ clip, adjust, onAdjust, onReset, seg, onSpeed }: Props) {
  const a = adjust ?? {};
  const rot = a.rotate ?? 0;
  const turn = (d: number) => onAdjust({ rotate: ((((rot + d) % 360) + 360) % 360) as ClipAdjust['rotate'] });

  return (
    <div className="image-panel">
      <h3>Rush {clip.file.replace(/\.[^.]+$/, '').replace(/^DJI_\d+_/, '')}</h3>
      <p className="muted small">Ces retouches valent pour tous les morceaux pris dans ce rush, dans l'aperçu comme à l'export.</p>

      <div className="adj-group">
        <span className="adj-label">Rotation</span>
        <div className="adj-buttons">
          <button onClick={() => turn(-90)} title="Tourner d'un quart de tour vers la gauche">
            ↺ 90°
          </button>
          <button onClick={() => turn(90)} title="Tourner d'un quart de tour vers la droite">
            ↻ 90°
          </button>
          <button onClick={() => turn(180)}>180°</button>
          <label className="check">
            <input type="checkbox" checked={!!a.flip} onChange={(e) => onAdjust({ flip: e.target.checked || undefined })} />
            Miroir
          </label>
        </div>
        {rot !== 0 && <span className="muted small">Tourné de {rot}°</span>}
      </div>

      <Slider
        label="Horizon"
        hint="Redresse une image penchée (zoom léger pour cacher les coins)"
        min={-TILT_MAX}
        max={TILT_MAX}
        step={0.5}
        value={a.tilt ?? 0}
        neutral={0}
        show={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')}°`}
        onChange={(v) => onAdjust({ tilt: v || undefined })}
      />
      <Slider
        label="Luminosité"
        min={-0.5}
        max={0.5}
        step={0.01}
        value={a.brightness ?? 0}
        neutral={0}
        show={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`}
        onChange={(v) => onAdjust({ brightness: v || undefined })}
      />
      <Slider
        label="Contraste"
        min={0.5}
        max={2}
        step={0.01}
        value={a.contrast ?? 1}
        neutral={1}
        show={(v) => `${Math.round(v * 100)} %`}
        onChange={(v) => onAdjust({ contrast: v === 1 ? undefined : v })}
      />
      <Slider
        label="Couleurs"
        hint="Saturation : 0 = noir et blanc"
        min={0}
        max={2}
        step={0.01}
        value={a.saturation ?? 1}
        neutral={1}
        show={(v) => `${Math.round(v * 100)} %`}
        onChange={(v) => onAdjust({ saturation: v === 1 ? undefined : v })}
      />

      <label className="check adj-stab">
        <input type="checkbox" checked={!!a.stabilize} onChange={(e) => onAdjust({ stabilize: e.target.checked || undefined })} />
        <span>
          Stabiliser
          <span className="muted small"> : calculée à l'export (un peu plus long), pas visible dans l'aperçu. Zoome légèrement l'image.</span>
        </span>
      </label>

      <button onClick={onReset} disabled={!adjust}>
        Tout remettre à zéro
      </button>

      <h3>Vitesse du morceau</h3>
      {seg ? (
        <>
          <div className="adj-buttons speeds">
            {SPEEDS.map((s) => (
              <button key={s} className={(seg.speed ?? 1) === s ? 'active' : ''} onClick={() => onSpeed(s === 1 ? undefined : s)}>
                {s === 1 ? 'Normale' : speedLabel(s)}
              </button>
            ))}
          </div>
          <p className="muted small">
            {(seg.speed ?? 1) < 1 ? 'Ralenti' : (seg.speed ?? 1) > 1 ? 'Accéléré' : 'Vitesse normale'} · {seg.label ?? 'morceau'}. Le son original suit la vitesse (sans changer
            la hauteur des voix) ; la musique, elle, ne change pas.
          </p>
        </>
      ) : (
        <p className="muted small">Place la tête de lecture sur un morceau du montage pour régler sa vitesse.</p>
      )}
    </div>
  );
}

function Slider(props: {
  label: string;
  hint?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  neutral: number;
  show: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="adj-slider" title={`${props.hint ? `${props.hint}. ` : ''}Double-clic : valeur normale`} onDoubleClick={() => props.onChange(props.neutral)}>
      <span className="adj-label">{props.label}</span>
      <input type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
      <span className={`adj-value${props.value === props.neutral ? ' muted' : ''}`}>{props.show(props.value)}</span>
    </label>
  );
}

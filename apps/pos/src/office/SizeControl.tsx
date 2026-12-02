// − 100% + : the screen size of the whole software on this PC (also Ctrl + / Ctrl − / Ctrl 0).
import { useEffect, useState } from 'react';
import { getZoom, SIZES, SIZE_NAMES, setZoom, showSizeNote, stepZoom } from '../zoom.ts';

export function SizeControl(props: { full?: boolean }) {
  const [z, setZ] = useState(getZoom);
  useEffect(() => {
    const on = (e: Event) => setZ((e as CustomEvent<number>).detail);
    window.addEventListener('nuskha:zoom', on);
    return () => window.removeEventListener('nuskha:zoom', on);
  }, []);
  if (props.full) {
    return (
      <div className="size-picks" role="radiogroup" aria-label="Screen size">
        {SIZES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={z === s} className={`size-pick${z === s ? ' on' : ''}`} onClick={() => setZoom(s)}>
            <span className="size-aa" style={{ fontSize: `${Math.round(13 * s)}px` }}>Aa</span>
            <strong>{SIZE_NAMES[s]}</strong><span className="muted small">{Math.round(s * 100)}%</span>
          </button>
        ))}
      </div>
    );
  }
  const step = (d: 1 | -1) => showSizeNote(stepZoom(d));
  return (
    <div className="size-ctl" role="group" aria-label="Screen size" title="Screen size · Ctrl + bigger · Ctrl − smaller · Ctrl 0 normal">
      <button type="button" aria-label="Smaller" disabled={z <= SIZES[0]!} onClick={() => step(-1)}>−</button>
      <button type="button" className="size-now" aria-label="Normal size" onClick={() => { setZoom(1); showSizeNote(1); }}>{Math.round(z * 100)}%</button>
      <button type="button" aria-label="Bigger" disabled={z >= SIZES[SIZES.length - 1]!} onClick={() => step(1)}>+</button>
    </div>
  );
}

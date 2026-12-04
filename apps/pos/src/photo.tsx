// Profile pictures: everyone who signs in can put up their own photo. Nuskha shrinks it to a small
// square JPEG on this PC (about 10 KB) before saving, so it syncs quickly and works offline.
import { useState } from 'react';

export const initials = (name: string) => name.split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

/** A face: the person's photo, or their initials. */
export function Face(props: { name: string; photo?: string | null | undefined; className?: string }) {
  return (
    <span className={`face ${props.className ?? ''}`} aria-hidden>
      {props.photo ? <img src={props.photo} alt="" draggable={false} /> : initials(props.name)}
    </span>
  );
}

/** Opens the file picker and returns the chosen picture as a 160 px square JPEG, or null if cancelled. */
export function pickPhoto(size = 160): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) { resolve(null); return; }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const g = canvas.getContext('2d');
        if (!g) { reject(new Error('This PC cannot read pictures')); return; }
        g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture')); };
      img.src = url;
    };
    input.click();
  });
}

/** A face you can click to add a photo; with a photo, it offers Change or Remove. `save` stores it ('' removes it). */
export function PhotoButton(props: { name: string; photo?: string | null | undefined; className?: string; save: (photo: string) => Promise<void> }) {
  const [photo, setPhoto] = useState(props.photo ?? null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const store = async (p: string) => {
    setBusy(true);
    try { await props.save(p); setPhoto(p || null); } catch (e) { window.alert((e as Error).message); } finally { setBusy(false); }
  };
  const change = async () => {
    setMenu(false);
    try { const p = await pickPhoto(); if (p !== null) await store(p); } catch (e) { window.alert((e as Error).message); }
  };
  return (
    <span className="face-wrap">
      <button type="button" className={`face-btn ${props.className ?? ''}`} disabled={busy}
              onClick={() => (photo ? setMenu((m) => !m) : void change())}
              title={photo ? 'Change your profile picture' : 'Add a profile picture'} aria-haspopup={photo ? 'menu' : undefined}
              aria-label={photo ? `Change profile picture of ${props.name}` : `Add profile picture for ${props.name}`}>
        <Face name={props.name} photo={photo} />
        <span className="face-cam" aria-hidden>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
        </span>
      </button>
      {menu && (
        <span className="face-menu" role="menu" onMouseLeave={() => setMenu(false)}>
          <button type="button" role="menuitem" onClick={() => void change()}>Change picture</button>
          <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(false); void store(''); }}>Remove picture</button>
        </span>
      )}
    </span>
  );
}

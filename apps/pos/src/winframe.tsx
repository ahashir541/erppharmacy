// Inside Nuskha.exe (WebView2) there is no Windows title bar. Nuskha.exe puts its own strip on top
// of every page; Nuskha hides that strip and shows − □ × inside its own top bar instead (the Office
// top bar, the counter's header), so the screen starts right at the top. Dragging a top bar moves
// the window, a double-click maximizes. In a browser or on the cloud nothing of this shows.
import { useEffect, useState } from 'react';

interface WebViewBridge { postMessage(m: string): void; addEventListener(t: 'message', f: (e: { data: unknown }) => void): void;
                          removeEventListener(t: 'message', f: (e: { data: unknown }) => void): void }
const bridge = (): WebViewBridge | null => (window as unknown as { chrome?: { webview?: WebViewBridge } }).chrome?.webview ?? null;

export const inNuskhaWindow = () => !!bridge();

let inline = 0;
const mark = () => document.documentElement.classList.toggle('nk-inline', inline > 0);
if (inNuskhaWindow()) document.documentElement.classList.add('nk-own');

/** Minimize, maximize / restore and close. `inline`: sits inside a top bar; otherwise in the window's corner
 *  (sign-in and other screens without a top bar). */
export function WindowControls(props: { inline?: boolean }) {
  const [max, setMax] = useState(true);
  useEffect(() => {
    const b = bridge();
    if (!b) return;
    const on = (e: { data: unknown }) => { if (e.data === 'maximized' || e.data === 'normal') setMax(e.data === 'maximized'); };
    b.addEventListener('message', on);
    if (props.inline) { inline++; mark(); }
    return () => { b.removeEventListener('message', on); if (props.inline) { inline--; mark(); } };
  }, [props.inline]);
  const b = bridge();
  if (!b) return null;
  const post = (m: string) => { try { b.postMessage(m); } catch { /* window gone */ } };
  return (
    <div className={`winctl${props.inline ? ' inline' : ''}`} role="group" aria-label="Window">
      <button type="button" title="Minimize" aria-label="Minimize" onClick={() => post('min')}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M0 5h10" stroke="currentColor" /></svg></button>
      <button type="button" title={max ? 'Restore' : 'Maximize'} aria-label={max ? 'Restore' : 'Maximize'} onClick={() => { post('max'); setMax((m) => !m); }}>
        {max
          ? <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><rect x=".5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" /><path d="M2.5 2.5v-2h7v7h-2" fill="none" stroke="currentColor" /></svg>
          : <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><rect x=".5" y=".5" width="9" height="9" fill="none" stroke="currentColor" /></svg>}
      </button>
      <button type="button" className="x" title="Close" aria-label="Close" onClick={() => post('close')}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M0 0l10 10M10 0L0 10" stroke="currentColor" /></svg></button>
    </div>
  );
}

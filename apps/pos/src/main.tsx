import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { isViewRoute, OwnerView } from './screens/OwnerView.tsx';
import { serverMode } from './backend/server.ts';
import { softwareMode } from './desktop.ts';
import { applyDisplayPrefs } from './office/admin.tsx';
import { installZoomKeys } from './zoom.ts';
import './tokens.css';
import './styles.css';
import './office/office.css';
import './theme-dark-auto.css';
import './theme-dark.css';

applyDisplayPrefs();
installZoomKeys();
// Nuskha Local on the shop PCs is always software; Nuskha Cloud only in an app window.
softwareMode(serverMode);

/** Sends a screen error to the Nuskha PC's log (nuskha.log), so it can be read later. Never throws. */
function report(kind: string, e: unknown) {
  try {
    const err = e as { message?: string; stack?: string };
    void fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, message: String(err?.message ?? e).slice(0, 500), stack: String(err?.stack ?? '').slice(0, 1500), page: location.pathname }) }).catch(() => {});
  } catch { /* nothing */ }
}
window.addEventListener('error', (ev) => report('error', ev.error ?? ev.message));
window.addEventListener('unhandledrejection', (ev) => report('promise', ev.reason));

/** If a screen breaks, show a way back instead of a blank white window. */
class Guard extends React.Component<{ children: React.ReactNode }, { failed: string | null }> {
  override state = { failed: null as string | null };
  static getDerivedStateFromError(e: Error) { return { failed: e?.message ?? 'Unknown error' }; }
  override componentDidCatch(e: Error) { report('screen', e); }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="boot"><div className="boot-card setup-card">
        <h1>Something went wrong on this screen</h1>
        <p className="muted">Your data is safe. Press Reload to continue. The problem was saved in Nuskha's log so it can be fixed.</p>
        <p className="muted small">{this.state.failed}</p>
        <div className="row-actions"><button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button></div>
      </div></div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Guard>{isViewRoute() ? <OwnerView /> : <App />}</Guard>
  </React.StrictMode>,
);

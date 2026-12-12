import React from 'react';
import { reportError } from '../report.ts';

/** If the same problem comes back, the kept bill may be the cause: let the person start fresh. */
function clearBills() {
  try { for (const k of Object.keys(sessionStorage)) if (k.startsWith('nuskha.cart.')) sessionStorage.removeItem(k); } catch { /* nothing */ }
}

/**
 * Catches a screen error without leaving the counter: the person stays signed in and the open bill is
 * kept (it is saved as it changes). "Continue" draws the screen again.
 */
export class ScreenGuard extends React.Component<{ children: React.ReactNode }, { failed: string | null; tries: number }> {
  override state = { failed: null as string | null, tries: 0 };
  static getDerivedStateFromError(e: Error) { return { failed: e?.message ?? 'Unknown error' }; }
  override componentDidCatch(e: Error) { reportError('screen', e); }
  override render() {
    if (!this.state.failed) return <React.Fragment key={this.state.tries}>{this.props.children}</React.Fragment>;
    return (
      <div className="boot"><div className="boot-card setup-card" role="alert">
        <h1>This screen had a problem</h1>
        <p className="muted">You are still signed in and the open bill is kept. Press Continue. The problem was sent to Nuskha support to be fixed.</p>
        <p className="muted small">{this.state.failed}</p>
        <div className="row-actions">
          {this.state.tries > 0
            ? <button type="button" className="btn ghost" onClick={() => { clearBills(); this.setState((s) => ({ failed: null, tries: s.tries + 1 })); }}>Start a new bill</button>
            : <button type="button" className="btn ghost" onClick={() => window.location.reload()}>Reload</button>}
          <button type="button" className="btn primary" autoFocus onClick={() => this.setState((s) => ({ failed: null, tries: s.tries + 1 }))}>Continue</button>
        </div>
      </div></div>
    );
  }
}

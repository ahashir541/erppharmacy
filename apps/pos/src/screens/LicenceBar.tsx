// A thin bar at the bottom of every screen on Nuskha Local when the licence needs attention:
// trial days left, payment late, read-only, no key yet, or news from Nuskha. The owner acts on it
// in Settings → Nuskha licence and billing.
import { useEffect, useState } from 'react';
import { serverStatus, type LicenceStatus } from '../backend/server.ts';

const SEEN = 'medflow.announcements.seen';

export function LicenceBar() {
  const [lic, setLic] = useState<LicenceStatus | null>(null);
  const [updated, setUpdated] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(SEEN) ?? '[]') as string[]; } catch { return []; } });
  useEffect(() => {
    let first: string | null = null;
    const load = () => serverStatus().then((s) => {
      setLic(s.licence);
      first ??= s.version;
      if (s.version !== first) setUpdated(s.version);
    }).catch(() => {});
    void load();
    const t = window.setInterval(load, 3 * 60_000);
    // A key entered or checked in Settings, or coming back to the window, refreshes it at once.
    const now = () => void load();
    window.addEventListener('nuskha:licence', now);
    window.addEventListener('focus', now);
    return () => { window.clearInterval(t); window.removeEventListener('nuskha:licence', now); window.removeEventListener('focus', now); };
  }, []);
  if (updated) {
    return <div className="licence-bar" role="status"><div className="licence-line info"><strong>Nuskha was updated to {updated}.</strong>
      <button type="button" className="btn small-btn primary" onClick={() => window.location.reload()}>Reload now</button></div></div>;
  }
  if (!lic || lic.state === 'off' || lic.state === 'demo') return null;
  const hide = (id: string) => {
    const next = [...hidden, id];
    setHidden(next);
    try { localStorage.setItem(SEEN, JSON.stringify(next.slice(-50))); } catch { /* ignore */ }
  };
  const news = lic.announcements.filter((a) => !hidden.includes(a.id));
  const tone = !lic.may_sell ? 'bad' : lic.status === 'grace' || lic.state === 'none' || lic.state === 'expired' ? 'warn' : 'info';
  // A trial with a valid key is only mentioned in its last 7 days (Settings always shows it).
  const trialDays = lic.trial_ends_at ? Math.ceil((Date.parse(lic.trial_ends_at) - Date.now()) / 86_400_000) : null;
  const quietTrial = lic.state === 'ok' && lic.status === 'trial' && trialDays !== null && trialDays > 7;
  const snoozed = (() => { try { return Number(localStorage.getItem('nuskha.licence.later') ?? 0) > Date.now(); } catch { return false; } })();
  const show = lic.message && (lic.state !== 'ok' || lic.status !== 'active') && !quietTrial && (!snoozed || !lic.may_sell);
  if (!show && !news.length) return null;
  return (
    <div className="licence-bar" role="status">
      {show && (
        <div className={`licence-line ${tone}`}><strong>Nuskha:</strong> {lic.message}
          <button type="button" className="btn small-btn primary" onClick={() => {
            try { sessionStorage.setItem('nuskha.settings.sec', 'licence'); } catch { /* ignore */ }
            window.dispatchEvent(new CustomEvent('nuskha:go', { detail: 'settings' }));
          }}>Enter key</button>
          {lic.may_sell && <button type="button" className="link-btn" onClick={() => {
            try { localStorage.setItem('nuskha.licence.later', String(Date.now() + 86_400_000)); } catch { /* ignore */ }
            setHidden((h) => [...h]);
          }}>Later</button>}
        </div>
      )}
      {news.slice(0, 2).map((a) => (
        <div key={a.id} className={`licence-line ${a.severity === 'info' ? 'info' : 'warn'}`}>
          <strong>{a.title}</strong> {a.body}
          <button type="button" className="link-btn" onClick={() => hide(a.id)} aria-label="Hide this message">OK</button>
        </div>
      ))}
    </div>
  );
}

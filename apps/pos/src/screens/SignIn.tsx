import { useEffect, useState } from 'react';
import type { AppProps, Session } from '../App.tsx';
import type { Staff } from '../backend/types.ts';
import { Face } from '../photo.tsx';
import { errorText, uuid } from '../util.ts';
import { PinPad } from './PinPad.tsx';

const ROLE = (s: Staff) => (s.kind === 'owner' ? 'Owner' : s.roles.join(', ') || 'Staff');

/** Sign-in (design S11): big faces with each person's photo; the chosen one comes forward and asks for the PIN. */
export function SignIn(props: AppProps & { onSignedIn: (s: Session) => void; onToggleLang: () => void }) {
  const { ctx, t, backend } = props;
  const [who, setWho] = useState<Staff | null>(ctx.staff.length === 1 ? ctx.staff[0]! : null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = window.setInterval(() => setNow(new Date()), 30_000); return () => window.clearInterval(id); }, []);
  const many = ctx.staff.length > 5;

  return (
    <div className="signin11">
      <header className="signin11-head">
        <span className="signin11-logo" aria-hidden />
        <span className="signin11-brand">Nuskha</span>
        <span className="signin11-place">{ctx.pharmacy} · {ctx.branch.name}</span>
        <span className="signin11-clock">
          {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })} · {now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
        </span>
      </header>
      <h1>{t('pos.who')}</h1>
      <div className={`signin11-row${many ? ' many' : ''}`} role="list">
        {ctx.staff.map((s) => (
          <button key={s.id} type="button" role="listitem" className={`signin11-card${who?.id === s.id ? ' on' : ''}`}
                  onClick={() => { setWho(s); setError(null); }} aria-pressed={who?.id === s.id}>
            <Face name={s.name} photo={s.photo} className="signin11-face" />
            <strong>{s.name}</strong>
            <small>{ROLE(s)}</small>
          </button>
        ))}
      </div>
      <div className="signin11-pin">
        {who ? (
          <PinPad
            key={who.id}
            staff={who}
            title={t('pos.pin_for', { name: who.name })}
            wrongText={t('pos.wrong_pin')}
            submitText={t('pos.sign_in')}
            onWrong={async () => { await backend.pinFailure(who.id).catch(() => {}); }}
            onOk={async () => {
              const sessionId = uuid();
              try {
                await backend.startSession(who.id, sessionId);
                props.onSignedIn({ staff: who, sessionId });
              } catch (err) {
                setError(errorText(err));
              }
            }}
          />
        ) : (
          <div className="pin-placeholder">Select your profile, then enter your PIN</div>
        )}
        {error && <div className="form-error">{error}</div>}
      </div>
      <p className="signin11-foot">{ctx.device.name}</p>
    </div>
  );
}

// Problems from the pharmacies' Nuskha: screen errors, server errors and slow screens, sent by each
// shop automatically. A new one emails you (Email alerts below); repeats only count up.
import { useState } from 'react';
import { Modal, PageHead, Stat, Table, timeOf, useLoad, useSubmit } from '../../pos/src/office/ui.tsx';
import { getAlerts, getProblems, notify, saveAlerts, type Problem } from './api.ts';

const KIND: Record<string, [string, string]> = { slow: ['Slow', 'warn'], server: ['Server error', 'bad'], 'server crash': ['Server crash', 'bad'] };
const kindPill = (k: string) => { const [t, c] = KIND[k] ?? (k.startsWith('screen') ? ['Screen error', 'bad'] : [k, '']); return <span className={`pill ${c}`}>{t}</span>; };

export function Problems(props: { onCount?: (n: number) => void }) {
  const list = useLoad(async () => { const r = await getProblems(); props.onCount?.(r.open); return r; }, []);
  const [open, setOpen] = useState<Problem | null>(null);
  const [alerts, setAlerts] = useState(false);
  const fix = async (id?: string) => { const r = await getProblems(id ? 'fixed' : 'fixed_all', id); props.onCount?.(r.open); list.reload(); setOpen(null); notify(id ? 'Marked as fixed' : 'All marked as fixed'); };
  const rows = list.data?.rows ?? [];
  const openRows = rows.filter((r) => r.status === 'open');
  return (
    <>
      <PageHead title="Problems" sub="Errors and slow screens at the pharmacies, sent by their Nuskha automatically">
        <button type="button" className="btn ghost" onClick={() => setAlerts(true)}>Email alerts</button>
        {openRows.length > 0 && <button type="button" className="btn" onClick={() => void fix()}>Mark all fixed</button>}
      </PageHead>
      <div className="stats">
        <Stat label="Open problems" value={String(openRows.length)} tone={openRows.length ? 'bad' : 'good'} />
        <Stat label="Pharmacies affected" value={String(new Set(openRows.map((r) => r.tenant_id)).size)} />
        <Stat label="Times it happened" value={String(openRows.reduce((a, r) => a + r.count, 0))} />
      </div>
      {list.error && <div className="form-error">{list.error}</div>}
      <Table rows={list.data ? rows : null} empty="No problems. Every pharmacy's Nuskha is running fine." onRow={(r) => setOpen(r)} cols={[
        { label: 'Pharmacy', value: (r) => <><strong>{r.pharmacy ?? '—'}</strong><div className="muted small">{r.machine ?? ''}{r.version ? ` · v${r.version}` : ''}</div></> },
        { label: 'What', value: (r) => kindPill(r.kind) },
        { label: 'Message', value: (r) => <span className="problem-msg">{r.message}</span> },
        { label: 'Times', value: (r) => r.count, num: true },
        { label: 'Last seen', value: (r) => timeOf(r.last_seen) },
        { label: 'Status', value: (r) => (r.status === 'open' ? <span className="pill bad">Open</span> : <span className="pill good">Fixed</span>) },
      ]} />
      {open && (
        <Modal title={`Problem at ${open.pharmacy ?? 'a pharmacy'}`} onClose={() => setOpen(null)} wide>
          <dl className="facts">
            <dt>What</dt><dd>{kindPill(open.kind)}</dd>
            <dt>Message</dt><dd>{open.message}</dd>
            <dt>Times</dt><dd>{open.count} (first {timeOf(open.first_seen)}, last {timeOf(open.last_seen)})</dd>
            <dt>Computer</dt><dd>{open.machine ?? '—'} · Nuskha v{open.version ?? '—'}</dd>
            <dt>Screen</dt><dd>{open.page || '—'}</dd>
            <dt>Email</dt><dd>{open.emailed_at ? `Sent ${timeOf(open.emailed_at)}` : open.email_error ? <span className="bad-text">{open.email_error}</span> : 'Not sent (email alerts are off)'}</dd>
          </dl>
          {open.stack && <pre className="problem-stack">{open.stack}</pre>}
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => setOpen(null)}>Close</button>
            {open.status === 'open' && <button type="button" className="btn primary" onClick={() => void fix(open.id)}>Mark as fixed</button>}
          </div>
        </Modal>
      )}
      {alerts && <EmailAlerts onClose={() => setAlerts(false)} />}
    </>
  );
}

function EmailAlerts(props: { onClose: () => void }) {
  const cur = useLoad(getAlerts, []);
  const [f, setF] = useState<{ to: string; user: string; password: string } | null>(null);
  if (cur.data && !f) setF({ to: cur.data.to ?? '', user: cur.data.user ?? '', password: '' });
  const { busy, error, submit } = useSubmit(async () => { if (f) await saveAlerts(f); }, () => { notify('Email alerts saved. A test email was sent.'); props.onClose(); });
  return (
    <Modal title="Email alerts" onClose={props.onClose}>
      {!f ? <p className="muted">{cur.error ?? 'Loading…'}</p> : (
        <form className="stack" onSubmit={submit}>
          <p className="muted small">When a pharmacy's Nuskha has a new problem, an email goes to you. It is sent free through a Gmail account with an app password
            (Google Account → Security → 2-Step Verification on → App passwords → create one named "Nuskha HQ").</p>
          <label className="field"><span>Send alerts to (your email)</span><input type="email" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value.trim() })} placeholder="you@gmail.com" /></label>
          <label className="field"><span>Gmail that sends them</span><input type="email" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value.trim() })} placeholder="you@gmail.com" /></label>
          <label className="field"><span>Gmail app password (16 letters){cur.data?.on ? ' · leave blank to keep the saved one' : ''}</span>
            <input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="abcd efgh ijkl mnop" /></label>
          {cur.data && cur.data.this_pc === false && <div className="message info">Change this on the HQ computer itself.</div>}
          {error && <div className="form-error">{error}</div>}
          <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Sending a test email…' : 'Save and send a test'}</button></div>
        </form>
      )}
    </Modal>
  );
}

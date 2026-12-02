// Munshi: the owner's assistant.
//   * Ask Munshi (Nuskha AI, premium): questions about today's business, answered from the shop's own numbers.
//   * Monthly reminders (every plan): each regular customer's medicines due this week, in ONE WhatsApp message.
//   * Munshi found these regulars (every plan): customers who bought the same medicine 3+ months running,
//     made regular in one click so their reminders start by themselves.
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../util.ts';
import { dateOf, Info, PageHead, Table, useLoad, type PageProps } from './ui.tsx';
import { messages, sendWa, useWaSettings, WaIcon } from './whatsapp.tsx';
import { MUNSHI_WHATSAPP, waPhone } from '../wa.ts';
import { NavIcon } from './icons.tsx';
import type { MirrorStatus, ServerBackend } from '../backend/server.ts';

interface Msg { role: 'owner' | 'munshi'; text: string }
interface Refill { id: string; customer_id: string; name: string; phone: string | null; medicine: string; next_due: string; days_left: number; reminded_at: string | null }
interface Suggestion { customer_id: string; name: string; phone: string | null; product_id: string; medicine: string; months: number; usual_day: number; last_bought: string; next_due: string }

const STARTERS = ['Aaj kitni sale aur kitna profit hua?', 'Kaunsi dawaiyan khatam hone wali hain?', 'Sab se zyada udhaar kis par hai?',
  'Agle 30 din mein kya expire ho raha hai?', 'Is hafte sab se zyada kya bika?'];

export function Munshi(props: PageProps) {
  return (
    <>
      <PageHead title="Munshi" sub="Your assistant: answers about your business, and reminds your regular customers every month" />
      <div className="munshi-grid">
        <div className="stack">
          <AskMunshi {...props} />
          <MunshiOnWhatsApp {...props} />
        </div>
        <div className="stack">
          <MonthlyReminders {...props} />
          <FoundRegulars {...props} />
        </div>
      </div>
    </>
  );
}

function AskMunshi(props: PageProps) {
  const [chat, setChat] = useState<Msg[]>([{ role: 'munshi', text: 'Assalam-o-Alaikum! Main Munshi hoon. Aaj ki sale, stock, expiry ya udhaar ke baare mein kuch bhi poochhein.' }]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    const history = chat.slice(1);
    setChat((c) => [...c, { role: 'owner', text: question }]);
    setQ(''); setBusy(true);
    try {
      const r = await props.db.ai<{ answer: string }>('munshi', { question, history });
      setChat((c) => [...c, { role: 'munshi', text: r.result.answer }]);
      if (r.limit) setLeft(`${Math.max(0, r.limit - (r.used ?? 0))} of ${r.limit} Nuskha AI uses left this month`);
    } catch (e) {
      const m = errorText(e);
      setChat((c) => [...c, { role: 'munshi', text: /Premium/.test(m) ? 'Munshi se baat Nuskha Premium plan mein hai. Upgrade ke liye Nuskha se rabta karein.' : m }]);
    } finally {
      setBusy(false);
      window.setTimeout(() => end.current?.scrollIntoView({ block: 'end' }), 50);
    }
  };
  return (
    <div className="panel munshi-chat">
      <div className="munshi-head">
        <span className="munshi-avatar" aria-hidden><NavIcon name="munshi" /></span>
        <div className="dash-title">Ask Munshi <Info text="Answers from your own shop's numbers. Roman Urdu, Urdu or English." /></div>
        <span className="pill">Nuskha AI</span>
      </div>
      <div className={`munshi-msgs${chat.length === 1 && !busy ? ' empty' : ''}`}>
        {chat.length === 1 && !busy ? (
          <div className="munshi-hello">
            <span className="munshi-avatar big" aria-hidden><NavIcon name="munshi" /></span>
            <strong>Assalam-o-Alaikum!</strong>
            <span className="muted">Sale, stock, expiry ya udhaar: kuch bhi poochhein.</span>
          </div>
        ) : chat.map((m, i) => <div key={i} className={`munshi-msg ${m.role}`}>{m.text}</div>)}
        {busy && <div className="munshi-msg munshi muted">Munshi hisaab dekh raha hai…</div>}
        <div ref={end} />
      </div>
      <div className="munshi-starters">{STARTERS.map((s) => <button key={s} type="button" className="chip" disabled={busy} onClick={() => void ask(s)}>{s}</button>)}</div>
      <form className="munshi-ask" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Munshi se poochhein… (Roman Urdu, Urdu ya English)" maxLength={500} />
        <button className="btn primary" disabled={busy || !q.trim()}>Poochho</button>
      </form>
      {left && <p className="muted small">{left}</p>}
    </div>
  );
}

/** One message per customer with all their medicines that run out this week. */
function MonthlyReminders(props: PageProps) {
  const settings = useWaSettings(props);
  const list = useLoad(() => props.db.office<Refill[]>('refills_due', props.today, 7), []);
  const [sent, setSent] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const people = useMemo(() => {
    const by = new Map<string, { customer_id: string; name: string; phone: string | null; meds: Refill[] }>();
    for (const r of list.data ?? []) {
      const p = by.get(r.customer_id) ?? { customer_id: r.customer_id, name: r.name, phone: r.phone, meds: [] };
      p.meds.push(r); by.set(r.customer_id, p);
    }
    return [...by.values()].sort((a, b) => Math.min(...a.meds.map((m) => m.days_left)) - Math.min(...b.meds.map((m) => m.days_left)));
  }, [list.data]);
  const send = async (p: (typeof people)[number]) => {
    if (!settings.data) return;
    setMsg(null);
    try {
      const body = messages(settings.data).refill({ name: p.name, medicine: p.meds.map((m) => m.medicine).join(', ') });
      await sendWa(props, 'refill_reminder', p.phone, body, { related_type: 'customer', related_id: p.customer_id });
      setSent((x) => ({ ...x, [p.customer_id]: true }));
    } catch (e) { setMsg(errorText(e)); }
  };
  return (
    <div className="panel">
      <div className="panel-title">Monthly reminders this week</div>
      {msg && <div className="form-error">{msg}</div>}
      <Table rows={list.data ? people : null} error={list.error} empty="No regular customer's medicines run out this week." cols={[
        { label: 'Customer', value: (p) => <><strong>{p.name}</strong><div className="muted small">{p.phone ?? 'no mobile'}</div></> },
        { label: 'Medicines', value: (p) => <>{p.meds.map((m) => m.medicine).join(', ')}<div className="muted small">runs out {dateOf(p.meds[0]!.next_due)}</div></> },
        { label: '', value: (p) => (sent[p.customer_id] || p.meds.every((m) => m.reminded_at) ? <span className="pill good">Reminded</span>
          : <button type="button" className="btn small-btn wa-btn" disabled={!waPhone(p.phone)} onClick={() => void send(p)}><WaIcon /> Send</button>) },
      ]} />
    </div>
  );
}

/** Regulars Munshi spotted in the sales: one click makes their monthly reminder start. */
function FoundRegulars(props: PageProps) {
  const list = useLoad(() => props.db.office<Suggestion[]>('regular_suggestions', props.today), []);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const add = async (s: Suggestion) => {
    setMsg(null);
    try {
      await props.db.ownerCall('save_regular_medicine', { customer_id: s.customer_id, product_id: s.product_id, interval_days: 30 });
      setDone((x) => ({ ...x, [`${s.customer_id}:${s.product_id}`]: true }));
    } catch (e) { setMsg(errorText(e)); }
  };
  return (
    <div className="panel">
      <div className="panel-title">Regular customers found <Info text="They bought the same medicine in 3 or more of the last 6 months. Make it regular and Munshi reminds them every month." /></div>
      {msg && <div className="form-error">{msg}</div>}
      <Table rows={list.data} error={list.error} empty="Nothing new yet. Munshi checks your sales every day." cols={[
        { label: 'Customer', value: (s) => <strong>{s.name}</strong> },
        { label: 'Medicine', value: (s) => <>{s.medicine}<div className="muted small">{s.months} months · usually around the {s.usual_day}th</div></> },
        { label: '', value: (s) => (done[`${s.customer_id}:${s.product_id}`] ? <span className="pill good">Regular</span>
          : <button type="button" className="btn small-btn" onClick={() => void add(s)}>Make regular</button>) },
      ]} />
    </div>
  );
}

/** Munshi on the owner's own WhatsApp: link once with the live view code, then just ask. */
function MunshiOnWhatsApp(props: PageProps) {
  const db = props.db as unknown as Partial<ServerBackend>;
  const [st, setSt] = useState<MirrorStatus | null>(null);
  useEffect(() => { if (db.mirrorStatus) void db.mirrorStatus().then(setSt).catch(() => {}); }, []);
  const code = st?.view_code ?? null;
  return (
    <div className="panel">
      <div className="panel-title">Munshi on your WhatsApp <span className="pill">Nuskha AI</span></div>
      <ol className="small munshi-steps">
        <li>Settings → <b>Owner's laptop</b> → Turn on</li>
        <li>From your own WhatsApp, send <b>LINK {code ?? 'NSK-…'}</b> to {MUNSHI_WHATSAPP ? <b>+{MUNSHI_WHATSAPP}</b> : "Nuskha's Munshi number"}.</li>
        <li>Ask anything. <b>STOP</b> to disconnect.</li>
      </ol>
      {MUNSHI_WHATSAPP && code && (
        <a className="btn small-btn wa-btn" target="_blank" rel="noreferrer" href={`https://wa.me/${MUNSHI_WHATSAPP}?text=${encodeURIComponent(`LINK ${code}`)}`}><WaIcon /> Connect my WhatsApp</a>
      )}
    </div>
  );
}

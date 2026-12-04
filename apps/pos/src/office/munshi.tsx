// Munshi: the owner's assistant.
//   * Ask Munshi (Nuskha AI, premium): questions about today's business, answered from the shop's own numbers.
//   * Monthly reminders (every plan): each regular customer's medicines due this week, in ONE WhatsApp message.
//   * Munshi found these regulars (every plan): customers who bought the same medicine 3+ months running,
//     made regular in one click so their reminders start by themselves.
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../util.ts';
import { dateOf, Info, Table, useLoad, type PageProps } from './ui.tsx';
import { messages, sendWa, useWaSettings, WaIcon } from './whatsapp.tsx';
import { MUNSHI_WHATSAPP, waPhone } from '../wa.ts';
import { NavIcon } from './icons.tsx';
import { localAnswer, OFFLINE_HELP_EN, type Answer } from './munshi-local.ts';
import { loadTodos } from './todo.tsx';
import type { MirrorStatus, ServerBackend } from '../backend/server.ts';

interface Msg extends Partial<Omit<Answer, 'text'>> { role: 'owner' | 'munshi'; text: string }
interface Refill { id: string; customer_id: string; name: string; phone: string | null; medicine: string; next_due: string; days_left: number; reminded_at: string | null }
interface Suggestion { customer_id: string; name: string; phone: string | null; product_id: string; medicine: string; months: number; usual_day: number; last_bought: string; next_due: string }

const STARTERS = ['Sales and profit today', 'What is running low?', 'Who owes the most credit?', 'What expires in the next 30 days?', 'Best sellers this week'];

export function Munshi(props: PageProps) {
  return (
    <div className="munshi-a">
      <AskMunshi {...props} />
      <aside className="munshi-side" aria-label="To do today">
        <TodoToday {...props} />
        <MonthlyReminders {...props} />
        <FoundRegulars {...props} />
        <MunshiOnWhatsApp {...props} />
      </aside>
    </div>
  );
}

// Speech to text in the browser (Chrome / Edge / Nuskha window). It needs internet; typed questions don't.
type Recognition = { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: (e: { error: string }) => void; start(): void; stop(): void };
const SpeechCtor = (): (new () => Recognition) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

function MicIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>;
}

function AnswerCard(props: { m: Msg; go: (page: string) => void }) {
  const { m } = props;
  return (
    <div className="munshi-msg munshi">
      <div className="munshi-text">{m.text}</div>
      {m.nums && <div className="munshi-nums">{m.nums.map(([k, v]) => <div key={k}><small>{k}</small><b>{v}</b></div>)}</div>}
      {m.bars && <div className="munshi-bars">{m.bars.map(([k, v, f]) => (
        <div key={k} className="munshi-bar"><span className="nm">{k}</span><span className="track"><i style={{ width: `${Math.max(4, f * 100)}%` }} /></span><span className="v">{v}</span></div>
      ))}</div>}
      {m.link && <div className="munshi-acts"><button type="button" className="chip" onClick={() => props.go(m.link!.page)}>{m.link.label} →</button></div>}
    </div>
  );
}

function AskMunshi(props: PageProps) {
  const [chat, setChat] = useState<Msg[]>([{ role: 'munshi', text: 'Ask about sales, stock, expiry or credit.' }]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  const rec = useRef<Recognition | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on); window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  // Scroll the chat itself to the newest message (never the whole page).
  const scroll = () => window.setTimeout(() => { const box = end.current?.parentElement; if (box) box.scrollTop = box.scrollHeight; }, 50);
  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    const history = chat.slice(1).map((m) => ({ role: m.role, text: m.text }));
    setChat((c) => [...c, { role: 'owner', text: question }]);
    setQ(''); setBusy(true);
    try {
      // Everyday questions: answered on this PC from the shop's own data, at once, no internet needed.
      const here = await localAnswer({ db: props.db, branchId: props.branchId, today: props.today }, question).catch(() => null);
      if (here) { setChat((c) => [...c, { role: 'munshi', ...here }]); return; }
      const r = await props.db.ai<{ answer: string }>('munshi', { question, history });
      setChat((c) => [...c, { role: 'munshi', text: r.result.answer }]);
      if (r.limit) setLeft(`${Math.max(0, r.limit - (r.used ?? 0))} of ${r.limit} Nuskha AI uses left this month`);
    } catch (e) {
      const m = errorText(e);
      const help = OFFLINE_HELP_EN;
      setChat((c) => [...c, { role: 'munshi', text: /Premium/.test(m) ? 'Nuskha AI is part of the Premium plan. Contact Nuskha to upgrade.'
        : /internet|could not answer|busy|limit|demo/i.test(m) ? `Nuskha AI could not answer this question. ${help}` : m }]);
    } finally {
      setBusy(false); scroll();
    }
  };
  const mic = () => {
    if (listening) { rec.current?.stop(); return; }
    const Ctor = SpeechCtor();
    if (!Ctor || !navigator.onLine) {
      setChat((c) => [...c, { role: 'munshi', text: 'Speaking a question needs internet. Type the question instead; typed questions are answered without internet.' }]); scroll();
      return;
    }
    const r = new Ctor();
    r.lang = 'en-IN'; r.interimResults = false;   // en-IN understands English mixed with Urdu words
    r.onresult = (e) => { const t = e.results[0]?.[0]?.transcript ?? ''; if (t.trim()) void ask(t); };
    r.onerror = () => setListening(false);
    r.onend = () => setListening(false);
    rec.current = r; setListening(true);
    try { r.start(); } catch { setListening(false); }
  };
  return (
    <div className="panel munshi-chat">
      <div className="munshi-head">
        <span className="munshi-avatar" aria-hidden><NavIcon name="munshi" /></span>
        <div className="dash-title">Nuskha AI <Info text="Sale, stock, expiry, udhaar and staff questions are answered on this PC from your own data, without internet. " /></div>
        <span className={`pill ${online ? 'good' : ''}`}>{online ? 'Online' : 'Offline · answers still work'}</span>
      </div>
      <div className={`munshi-msgs${chat.length === 1 && !busy ? ' empty' : ''}`}>
        {chat.length === 1 && !busy ? (
          <div className="munshi-hello">
            <span className="munshi-avatar big" aria-hidden><NavIcon name="munshi" /></span>
            <strong>Ask Nuskha AI</strong>
            <span className="muted">Sales, profit, stock, expiry, credit and staff. Answers come from your own data, even without internet.</span>
          </div>
        ) : chat.map((m, i) => (m.role === 'owner' ? <div key={i} className="munshi-msg owner">{m.text}</div> : <AnswerCard key={i} m={m} go={props.go} />))}
        {busy && <div className="munshi-msg munshi muted">Checking your numbers…</div>}
        <div ref={end} />
      </div>
      <div className="munshi-starters">{STARTERS.map((s) => <button key={s} type="button" className="chip" disabled={busy} onClick={() => void ask(s)}>{s}</button>)}</div>
      <form className="munshi-ask" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <button type="button" className={`munshi-mic${listening ? ' live' : ''}`} onClick={mic} aria-label={listening ? 'Stop listening' : 'Speak the question'} title={listening ? 'Stop' : 'Speak the question'}>
          {listening ? <span className="munshi-stop" aria-hidden /> : <MicIcon />}
        </button>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask a question about your business" maxLength={500} aria-label="Ask Nuskha AI" />
        <button className="btn primary" disabled={busy || !q.trim()}>Ask</button>
      </form>
      {left && <p className="muted small">{left}</p>}
    </div>
  );
}

/** The top of the To do list, so the owner sees what needs doing right beside the chat. */
function TodoToday(props: PageProps) {
  const list = useLoad(() => loadTodos(props), []);
  const items = (list.data ?? []).slice(0, 5);
  return (
    <div className="panel">
      <div className="panel-title">To do today</div>
      {list.data === null || list.data === undefined ? <p className="muted small">Checking…</p>
        : !items.length ? <p className="muted small">Nothing needs you right now.</p>
        : <ul className="todo-list mini">{items.map((t) => (
          <li key={t.id} className={`todo-row tone-${t.tone}`}>
            <span className="todo-ico" aria-hidden><NavIcon name={t.icon} /></span>
            <span className="todo-text"><strong>{t.title}</strong><span className="muted">{t.detail}</span></span>
            <button type="button" className="btn small-btn" onClick={() => props.go(t.page)}>{t.action}</button>
          </li>))}</ul>}
      {(list.data?.length ?? 0) > 5 && <button type="button" className="link-btn small" onClick={() => props.go('todo')}>All {list.data!.length} to do →</button>}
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
      <div className="panel-title">Regular customers found <Info text="They bought the same medicine in 3 or more of the last 6 months. Make it regular and Nuskha reminds them every month." /></div>
      {msg && <div className="form-error">{msg}</div>}
      <Table rows={list.data} error={list.error} empty="Nothing new yet. Nuskha checks your sales every day." cols={[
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
      <div className="panel-title">Nuskha AI on your WhatsApp</div>
      <ol className="small munshi-steps">
        <li>Settings → <b>Owner's laptop</b> → Turn on</li>
        <li>From your own WhatsApp, send <b>LINK {code ?? 'NSK-…'}</b> to {MUNSHI_WHATSAPP ? <b>+{MUNSHI_WHATSAPP}</b> : "Nuskha AI's number"}.</li>
        <li>Ask anything. <b>STOP</b> to disconnect.</li>
      </ol>
      {MUNSHI_WHATSAPP && code && (
        <a className="btn small-btn wa-btn" target="_blank" rel="noreferrer" href={`https://wa.me/${MUNSHI_WHATSAPP}?text=${encodeURIComponent(`LINK ${code}`)}`}><WaIcon /> Connect my WhatsApp</a>
      )}
    </div>
  );
}

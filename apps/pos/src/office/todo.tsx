// To do: one list of what needs the owner today, made from the shop's own data (no internet):
// udhaar reminders that are due, regular customers whose medicine runs out, suppliers to pay,
// stock running low, batches about to expire, approvals waiting. Each line has the one button that does it.
import { useEffect, useState } from 'react';
import { rsShort } from '../util.ts';
import { NavIcon } from './icons.tsx';
import { PageHead, type PageProps } from './ui.tsx';

export interface Todo { id: string; tone: 'red' | 'amber' | 'navy' | 'green'; icon: string; title: string; detail: string; action: string; page: string }

const DONE_KEY = 'nuskha.todo.done';
const doneToday = (today: string): Set<string> => {
  try { const j = JSON.parse(localStorage.getItem(DONE_KEY) ?? '{}') as { day?: string; ids?: string[] }; return new Set(j.day === today ? j.ids : []); } catch { return new Set(); }
};
const saveDone = (today: string, ids: Set<string>) => { try { localStorage.setItem(DONE_KEY, JSON.stringify({ day: today, ids: [...ids] })); } catch { /* private window */ } };

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p; } catch { return null; } };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Everything that needs doing, most urgent first. */
export async function loadTodos(p: Pick<PageProps, 'db' | 'branchId' | 'today'>): Promise<Todo[]> {
  const [udhaar, refills, suppliers, reorder, expiry, approvals] = await Promise.all([
    settle(p.db.office<Array<{ name: string; balance: number; days: number; due: boolean; phone: string | null; reminders_on: boolean }>>('udhaar_reminders', p.today)),
    settle(p.db.office<Array<{ id: string; name: string; medicine: string; days_left: number; reminded_at: string | null }>>('refills_due', p.today, 3)),
    settle(p.db.office<Array<{ id: string; name: string; balance: number; payment_terms_days: number | null }>>('suppliers')),
    settle(p.db.office<Array<{ name: string; stock: number }>>('reorder_list', p.branchId)),
    settle(p.db.office<Array<{ brand_name: string; days_left: number; qty_base: number; batch_id: string }>>('expiry', p.branchId)),
    settle(p.db.office<Array<{ id: string; details: { summary?: string }; who: string }>>('approvals')),
  ]);
  const out: Todo[] = [];
  for (const a of approvals ?? []) {
    out.push({ id: `appr-${a.id}`, tone: 'red', icon: 'approvals', title: `${a.who} is waiting for your OK`, detail: a.details?.summary ?? 'Approval request', action: 'Review', page: 'approvals' });
  }
  const dueU = (udhaar ?? []).filter((u) => u.due && Number(u.balance) > 0).sort((a, b) => Number(b.balance) - Number(a.balance));
  for (const u of dueU.slice(0, 6)) {
    out.push({ id: `udh-${u.name}-${u.balance}`, tone: 'amber', icon: 'whatsapp', title: `Remind ${u.name} about udhaar`, detail: `${rsShort(Number(u.balance))} · ${u.days} days old${u.phone ? '' : ' · no phone number'}`, action: 'Send reminder', page: 'whatsapp' });
  }
  if (dueU.length > 6) out.push({ id: 'udh-more', tone: 'amber', icon: 'whatsapp', title: `${dueU.length - 6} more udhaar reminders are due`, detail: 'All in one place', action: 'Open', page: 'whatsapp' });
  for (const r of (refills ?? []).filter((x) => !x.reminded_at).slice(0, 5)) {
    out.push({ id: `ref-${r.id}`, tone: 'navy', icon: 'customers', title: `${r.name}'s ${r.medicine} runs out ${r.days_left <= 0 ? 'today' : `in ${plural(r.days_left, 'day', 'days')}`}`, detail: 'Regular customer: send the monthly reminder', action: 'Remind', page: 'munshi' });
  }
  const owe = (suppliers ?? []).filter((s) => Number(s.balance) > 0).sort((a, b) => Number(b.balance) - Number(a.balance));
  for (const s of owe.slice(0, 4)) {
    out.push({ id: `sup-${s.id}-${s.balance}`, tone: 'navy', icon: 'suppliers', title: `Payment due to ${s.name}`, detail: `${rsShort(Number(s.balance))}${s.payment_terms_days ? ` · ${s.payment_terms_days}-day terms` : ''}`, action: 'Pay', page: 'suppliers' });
  }
  if (reorder?.length) {
    out.push({ id: `low-${reorder.length}`, tone: 'amber', icon: 'purchases', title: `${plural(reorder.length, 'item is', 'items are')} running low`, detail: reorder.slice(0, 3).map((r) => r.name).join(', ') + (reorder.length > 3 ? '…' : ''), action: 'Make order', page: 'purchases' });
  }
  const exp = (expiry ?? []).filter((e) => Number(e.qty_base) > 0 && e.days_left <= 30);
  const gone = exp.filter((e) => e.days_left < 0);
  if (gone.length) out.push({ id: `expd-${gone.length}`, tone: 'red', icon: 'expiry', title: `${plural(gone.length, 'expired batch is', 'expired batches are')} still on the shelf`, detail: gone.slice(0, 3).map((e) => e.brand_name).join(', '), action: 'Remove', page: 'expiry' });
  const soon = exp.filter((e) => e.days_left >= 0);
  if (soon.length) out.push({ id: `exps-${soon.length}`, tone: 'amber', icon: 'expiry', title: `${plural(soon.length, 'batch expires', 'batches expire')} within 30 days`, detail: 'Sell first, or return to the supplier', action: 'See batches', page: 'expiry' });
  const rank = { red: 0, amber: 1, navy: 2, green: 3 } as const;
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

/** The count for the menu and the top bar, refreshed every few minutes. */
export function useTodoCount(p: Pick<PageProps, 'db' | 'branchId' | 'today'>) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const run = () => void loadTodos(p).then((t) => { if (live) { const done = doneToday(p.today); setN(t.filter((x) => !done.has(x.id)).length); } });
    run();
    const id = window.setInterval(run, 180_000);
    const on = () => run();
    window.addEventListener('nuskha-todo', on);
    return () => { live = false; window.clearInterval(id); window.removeEventListener('nuskha-todo', on); };
  }, [p.db, p.branchId, p.today]);
  return n;
}

export function TodoPage(props: PageProps) {
  const [items, setItems] = useState<Todo[] | null>(null);
  const [done, setDone] = useState(() => doneToday(props.today));
  useEffect(() => { let live = true; void loadTodos(props).then((t) => live && setItems(t)); return () => { live = false; }; }, [props.db, props.branchId, props.today]);
  const tick = (id: string) => {
    const next = new Set(done); if (next.has(id)) next.delete(id); else next.add(id);
    setDone(next); saveDone(props.today, next); window.dispatchEvent(new Event('nuskha-todo'));
  };
  const open = (items ?? []).filter((t) => !done.has(t.id));
  const closed = (items ?? []).filter((t) => done.has(t.id));
  return (
    <>
      <PageHead title="To do" sub="What needs you today, from your own shop's data. Tick a line when it is done." />
      <div className="panel todo-panel">
        {items === null ? <div className="muted todo-empty">Checking udhaar, stock, expiry and payments…</div>
          : !open.length ? <div className="todo-empty"><strong>All done for today.</strong><span className="muted">Nuskha checks again every few minutes.</span></div>
          : <ul className="todo-list">{open.map((t) => <TodoRow key={t.id} t={t} onTick={() => tick(t.id)} onGo={() => props.go(t.page)} />)}</ul>}
        {closed.length > 0 && <>
          <div className="todo-done-head muted small">Done today · {closed.length}</div>
          <ul className="todo-list done">{closed.map((t) => <TodoRow key={t.id} t={t} done onTick={() => tick(t.id)} onGo={() => props.go(t.page)} />)}</ul>
        </>}
      </div>
    </>
  );
}

function TodoRow(props: { t: Todo; done?: boolean; onTick: () => void; onGo: () => void }) {
  const { t } = props;
  return (
    <li className={`todo-row tone-${t.tone}`}>
      <button type="button" className={`todo-tick${props.done ? ' on' : ''}`} onClick={props.onTick} aria-label={props.done ? `Mark not done: ${t.title}` : `Mark done: ${t.title}`}>
        {props.done && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden><path d="M5 12l5 5 9-10" /></svg>}
      </button>
      <span className="todo-ico" aria-hidden><NavIcon name={t.icon} /></span>
      <span className="todo-text"><strong>{t.title}</strong><span className="muted">{t.detail}</span></span>
      {!props.done && <button type="button" className="btn todo-go" onClick={props.onGo}>{t.action}</button>}
    </li>
  );
}

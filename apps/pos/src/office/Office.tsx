// The owner's back office: a collapsible sidebar, a top bar (branch, search / command palette,
// sync status) and the pages. The POS is one click (or Ctrl+K → "POS") away.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppProps, Session } from '../App.tsx';
import { PhotoButton } from '../photo.tsx';
import { Approvals, Settings, Team } from './admin.tsx';
import { Accounts, Expenses, Reports } from './money.tsx';
import { Customers, Suppliers } from './parties.tsx';
import { Purchases } from './purchases.tsx';
import { Dashboard, Invoices, Shifts } from './sales.tsx';
import { StockCounts } from './counts.tsx';
import { Munshi } from './munshi.tsx';
import { WhatsApp } from './whatsapp.tsx';
import { TodoPage, useTodoCount } from './todo.tsx';
import { ModeSwitch } from '../modeswitch.tsx';
import { WindowControls } from '../winframe.tsx';
import { Expiry, Movements, Products } from './stock.tsx';
import type { PageProps } from './ui.tsx';
import { NavIcon } from './icons.tsx';
import { SizeControl } from './SizeControl.tsx';

const LABEL_UR: Record<string, string> = {"dashboard": "ڈیش بورڈ", "todo": "کرنے کے کام", "pos": "نئی فروخت", "munshi": "نسخہ AI", "invoices": "فروخت اور بل", "customers": "گاہک اور ادھار", "whatsapp": "واٹس ایپ یاد دہانیاں", "shifts": "شفٹیں", "products": "ادویات اور اسٹاک", "expiry": "میعاد", "counts": "اسٹاک گنتی", "movements": "اسٹاک کی آمد و رفت", "suppliers": "سپلائرز", "purchases": "خریداری", "expenses": "اخراجات", "accounts": "حسابات", "reports": "رپورٹس", "approvals": "منظوریاں اور الرٹس", "team": "عملہ", "settings": "ترتیبات"};
const GROUP_LABEL_UR: Record<string, string> = {"Overview": "جائزہ", "Sales": "فروخت", "Inventory": "اسٹاک", "Purchasing": "خریداری", "Money": "رقم", "Admin": "انتظام"};

interface NavItem { key: string; label: string; icon: string; group: string; render?: (p: PageProps) => ReactNode; soon?: boolean }

const NAV: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: '▦', group: 'Overview', render: (p) => <Dashboard {...p} /> },
  { key: 'todo', label: 'To do', icon: '☑', group: 'Overview', render: (p) => <TodoPage {...p} /> },
  { key: 'pos', label: 'POS / New sale', icon: '⌁', group: 'Overview' },
  { key: 'munshi', label: 'Nuskha AI', icon: '✦', group: 'Overview', render: (p) => <Munshi {...p} /> },
  { key: 'invoices', label: 'Sales & invoices', icon: '≡', group: 'Sales', render: (p) => <Invoices {...p} /> },
  { key: 'customers', label: 'Customers & udhaar', icon: '☺', group: 'Sales', render: (p) => <Customers {...p} /> },
  { key: 'whatsapp', label: 'WhatsApp & reminders', icon: '✆', group: 'Sales', render: (p) => <WhatsApp {...p} /> },
  { key: 'shifts', label: 'Shifts', icon: '◷', group: 'Sales', render: (p) => <Shifts {...p} /> },
  { key: 'products', label: 'Products & stock', icon: '▤', group: 'Inventory', render: (p) => <Products {...p} /> },
  { key: 'expiry', label: 'Expiry', icon: '⚠', group: 'Inventory', render: (p) => <Expiry {...p} /> },
  { key: 'counts', label: 'Shelf check', icon: '☑', group: 'Inventory', render: (p) => <StockCounts {...p} /> },
  { key: 'movements', label: 'Stock movements', icon: '⇅', group: 'Inventory', render: (p) => <Movements {...p} /> },
  { key: 'suppliers', label: 'Suppliers', icon: '⛟', group: 'Purchasing', render: (p) => <Suppliers {...p} /> },
  { key: 'purchases', label: 'Purchases', icon: '⊕', group: 'Purchasing', render: (p) => <Purchases {...p} /> },
  { key: 'expenses', label: 'Expenses', icon: '−', group: 'Money', render: (p) => <Expenses {...p} /> },
  { key: 'accounts', label: 'Accounts & books', icon: '₨', group: 'Money', render: (p) => <Accounts {...p} /> },
  { key: 'reports', label: 'Reports', icon: '◔', group: 'Money', render: (p) => <Reports {...p} /> },
  { key: 'approvals', label: 'Approvals & alerts', icon: '✓', group: 'Admin', render: (p) => <Approvals {...p} /> },
  { key: 'team', label: 'Team', icon: '☷', group: 'Admin', render: (p) => <Team {...p} /> },
  { key: 'settings', label: 'Settings', icon: '⚙', group: 'Admin', render: (p) => <Settings {...p} /> },
];

const MENU_KEY = 'nuskha.office.menu';
/** The rail shows the pages used every day; the rest are one click away (open the menu, or Ctrl+K). */
const RAIL = new Set(['dashboard', 'todo', 'pos', 'invoices', 'customers', 'products', 'purchases', 'reports', 'settings']);

// Pages the owner's live view (read-only copy from the shop PC) can show.
import { PAGE_PERM } from './pages.ts';
const VIEW_PAGES = new Set(['dashboard', 'invoices', 'customers', 'shifts', 'products', 'expiry', 'movements', 'suppliers', 'purchases']);

export function Office(props: AppProps & { session: Session; onOpenPos: () => void; onSignOut: () => void; onToggleLang: () => void;
                                           viewOnly?: { banner: ReactNode; readOnly?: boolean }; perms?: string[] | null }) {
  // Owner laptop: read-only shows a few pages; signed in with the PIN, everything but the counter.
  // A manager (perms given) sees only the pages their role allows.
  const allowed = (key: string) => !props.perms || key === 'pos' || (PAGE_PERM[key] ?? []).some((p) => props.perms!.includes(p));
  const NAV_HERE = (props.viewOnly ? NAV.filter((n) => (props.viewOnly!.readOnly === false ? n.key !== 'pos' && n.key !== 'counts' : VIEW_PAGES.has(n.key))) : NAV).filter((n) => allowed(n.key));
  const [page, setPage] = useState(() => NAV_HERE.find((n) => n.key !== 'pos')?.key ?? 'dashboard');
  // The menu is a slim rail of icons that opens while the pointer is over it (no button). Automated tests
  // can pin it open with MENU_KEY = 'open'.
  const [collapsed] = useState(() => { try { return localStorage.getItem(MENU_KEY) !== 'open'; } catch { return true; } });
  // Slim menu: pointing at it opens the full menu over the page (a "peek"); moving away closes it.
  // 'open' glides out; 'closing' glides back (labels fade first), then the rail returns.
  const [peekState, setPeekState] = useState<'no' | 'open' | 'closing'>('no');
  const peek = peekState !== 'no';
  const setPeek = (open: boolean) => setPeekState(open ? 'open' : 'no');
  const peekTimer = useRef<number | undefined>(undefined);
  const peekSoon = (open: boolean) => {
    window.clearTimeout(peekTimer.current);
    if (!collapsed) return;
    if (open) { peekTimer.current = window.setTimeout(() => setPeekState('open'), 90); return; }
    peekTimer.current = window.setTimeout(() => {
      setPeekState((st) => (st === 'open' ? 'closing' : st));
      peekTimer.current = window.setTimeout(() => setPeekState('no'), 230);
    }, 160);
  };
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);
  const slim = collapsed && !peek;
  const [palette, setPalette] = useState(false);
  const [keysHelp, setKeysHelp] = useState(false);
  // The owner's own photo (the counter list has it; on Nuskha Cloud it is read once here).
  const [myPhoto, setMyPhoto] = useState<string | null>(props.session.staff.photo ?? null);
  useEffect(() => {
    if (props.session.staff.photo !== undefined) return;
    props.backend.office<{ photo: string | null } | null>('me').then((m) => { if (m?.photo) setMyPhoto(m.photo); }, () => {});
  }, [props.backend, props.session.staff.photo]);
  const pageProps: PageProps = useMemo(() => ({ db: props.backend, branchId: props.ctx.branch.id, today: props.ctx.today, go: (k) => setPage(k) }),
    [props.backend, props.ctx]);
  const todos = useTodoCount(pageProps);

  const go = (key: string) => {
    if (key === 'pos') { props.onOpenPos(); return; }
    setPage(key);
    window.clearTimeout(peekTimer.current); setPeek(false);
    setPalette(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setPalette((p) => !p); return; }
      // Whole office without a mouse: F2 new sale, Ctrl+P purchases, Alt+1…9 the pages in order, ? the list of keys.
      if (e.key === 'F2' && !props.viewOnly) { e.preventDefault(); props.onOpenPos(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); setPage('purchases'); return; }
      if (e.altKey && /^[1-9]$/.test(e.key)) {
        const pages = NAV_HERE.filter((n) => n.key !== 'pos');
        const n = pages[Number(e.key) - 1];
        if (n) { e.preventDefault(); setPage(n.key); }
        return;
      }
      const typing = e.target instanceof HTMLElement && (e.target.closest('input, textarea, select, [contenteditable="true"]') !== null);
      if (!typing && e.key === '?') { e.preventDefault(); setKeysHelp((v) => !v); }
      if (e.key === 'Escape') setKeysHelp(false);
    };
    window.addEventListener('keydown', onKey);
    const onGo = (e: Event) => setPage((e as CustomEvent<string>).detail);
    window.addEventListener('nuskha:go', onGo);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('nuskha:go', onGo); };
  }, []);

  const ur = props.lang === 'ur';
  const L = (n: NavItem) => (ur ? LABEL_UR[n.key] ?? n.label : n.label);
  const G = (g: string) => (ur ? GROUP_LABEL_UR[g] ?? g : g);
  const current = NAV_HERE.find((n) => n.key === page) ?? NAV_HERE[0]!;
  const SIDE = NAV_HERE.filter((n) => n.key !== 'pos'); // New sale lives in the top bar (and F2)
  const groups = [...new Set(SIDE.map((n) => n.group))];
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('nuskha.office.folded') ?? '{}'); } catch { return {}; }
  });
  const fold = (g: string) => setFolded((f) => {
    const next = { ...f, [g]: !f[g] };
    try { localStorage.setItem('nuskha.office.folded', JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  return (
    <div className={`office${slim ? ' collapsed' : ''}${collapsed && peek ? ' peek' : ''}${peekState === 'closing' ? ' closing' : ''}${props.viewOnly ? (props.viewOnly.readOnly === false ? ' remote' : ' view-only') : ''}`}>
      <aside className="sidebar" aria-label="Main menu" onMouseEnter={() => peekSoon(true)} onMouseLeave={() => peekSoon(false)}>
        <div className="sidebar-head">
          <button type="button" className="brand-home" title="Dashboard" onClick={() => go('dashboard')}>
            <span className="brand-mark">N</span>
            {!slim && <span className="brand-name">Nuskha</span>}
          </button>
        </div>
        <nav>
          {groups.map((g) => (
            <div key={g} className="nav-group">
              {!slim && (
                <button type="button" className="nav-group-label" aria-expanded={!folded[g] || current.group === g} onClick={() => fold(g)}>
                  {G(g)}<span className="nav-chevron" aria-hidden>›</span>
                </button>
              )}
              {(slim || !folded[g] || current.group === g) && SIDE.filter((n) => n.group === g && (!slim || RAIL.has(n.key) || page === n.key)).map((n) => (
                <button key={n.key} type="button" title={L(n)} className={`nav-item${page === n.key ? ' on' : ''}${n.soon ? ' soon' : ''}`} onClick={() => go(n.key)}>
                  <span className="nav-icon" aria-hidden><NavIcon name={n.key} /></span>
                  {!slim && <span className="nav-label">{L(n)}</span>}
                  {!slim && n.soon && <span className="nav-soon">next</span>}
                  {n.key === 'todo' && todos > 0 && <span className="nav-badge" aria-label={`${todos} to do`}>{todos}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <PhotoButton key={myPhoto ?? ''} className="who-face" name={props.session.staff.name} photo={myPhoto}
                       save={async (p) => { await props.backend.ownerCall('set_user_photo', props.session.staff.id, p); props.session.staff.photo = p; setMyPhoto(p || null); }} />
          {!slim && <div className="who-block"><strong>{props.session.staff.name}</strong><span className="muted small">Owner</span></div>}
          <button type="button" className="link-btn" onClick={props.onSignOut} title="Sign out" aria-label="Sign out">{slim
            ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0" /></svg>
            : 'Sign out'}</button>
        </div>
      </aside>
      <div className="office-main">
        <header className="office-top">
          <div className="branch-switch" title="Branch">{props.ctx.pharmacy} · <strong>{props.ctx.branch.name}</strong></div>
          {!props.viewOnly && <ModeSwitch mode="office" onOffice={() => {}} onCounter={props.onOpenPos} />}
          <button type="button" className="global-search" onClick={() => setPalette(true)}>
            <span aria-hidden>⌕</span> Search or jump to… <kbd>Ctrl K</kbd>
          </button>
          {todos > 0 && <button type="button" className="todo-pill" onClick={() => go('todo')} title="What needs you today"><NavIcon name="todo" /> To do <b>{todos}</b></button>}
          <SizeControl />

          <WindowControls inline />
        </header>
        <main className="office-content">
          {props.viewOnly?.banner}
          {current.render ? current.render(pageProps) : <ComingNext label={current.label} />}
        </main>
      </div>
      {palette && <CommandPalette onPick={go} onClose={() => setPalette(false)} />}
      {keysHelp && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onMouseDown={() => setKeysHelp(false)}>
          <div className="card keys-help">
            <div className="modal-head"><h2>Keyboard shortcuts</h2></div>
            <table className="table"><tbody>
              {[['Ctrl+K', 'Jump to any page'], ['F2', 'New sale (POS)'], ['Ctrl+P', 'Purchases'], ['Alt+1 … Alt+9', 'Pages in the sidebar, top to bottom'],
                ['Tab / Shift+Tab', 'Next / previous field'], ['Enter', 'Save the form · pick the highlighted result'], ['↑ ↓', 'Move through search results'],
                ['Esc', 'Close a window'], ['Ctrl+S', 'Save a delivery'],
                ['POS: F3 · F4 · F7 · F10 · Ctrl+M', 'Search · customer · bill discount · cash received · payment method'], ['?', 'Show or hide this list']]
                .map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}
            </tbody></table>
          </div>
        </div>
      )}
      <div id="print-area" aria-hidden />
    </div>
  );
}

function ComingNext(props: { label: string }) {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden>◌</div>
      <h2>{props.label}</h2>
      <p className="muted">This screen is next. Its rules already work in Nuskha's database (tested); the screen is being built on the new design system.</p>
    </div>
  );
}

/** Ctrl+K: type to jump to any page. */
function CommandPalette(props: { onPick: (key: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const hits = NAV.filter((n) => n.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <input autoFocus placeholder="Jump to… (e.g. expiry, customers, new sale)" value={q}
               onChange={(e) => { setQ(e.target.value); setI(0); }}
               onKeyDown={(e) => {
                 if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(hits.length - 1, x + 1)); }
                 if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
                 if (e.key === 'Enter' && hits[i]) props.onPick(hits[i]!.key);
                 if (e.key === 'Escape') props.onClose();
               }} />
        <ul>
          {hits.map((n, j) => (
            <li key={n.key} className={j === i ? 'on' : ''} onMouseEnter={() => setI(j)} onMouseDown={() => props.onPick(n.key)}>
              <span className="nav-icon" aria-hidden><NavIcon name={n.key} /></span>{n.label}<span className="muted small palette-group">{n.group}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

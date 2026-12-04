import { checkPin, hashPin } from '@medflow/core';
import { useState } from 'react';
import { toPaisa } from '../util.ts';
import { isServer, LicencePanel, LocalServerPanel, OwnerViewPanel } from './localserver.tsx';
import { RolePermissions } from './roles.tsx';
import { SizeControl } from './SizeControl.tsx';
import { Modal, money, PageHead, Stat, Table, timeOf, useLoad, useSubmit, type PageProps, Skel } from './ui.tsx';
import { Info } from './ui.tsx';
import { isStore, shopType } from '../shop.ts';
import { PhotoButton } from '../photo.tsx';

// ---- Approvals & alerts ----------------------------------------------------------------------
interface Approval { id: string; kind: string; permission_code: string; amount: number | null; details: { summary?: string }; created_at: string; who: string; expires_at: string | null }
interface Note { id: string; kind: string; title: string; body: string; created_at: string; read_at: string | null }

export function Approvals(props: PageProps) {
  const approvals = useLoad(() => props.db.office<Approval[]>('approvals'), []);
  const notes = useLoad(() => props.db.office<Note[]>('notifications'), []);
  const decide = async (id: string, ok: boolean) => {
    await props.db.ownerCall('decide_approval', id, ok, null);
    approvals.reload();
    notes.reload();
  };
  const unread = (notes.data ?? []).filter((n) => !n.read_at).length;
  const ICON: Record<string, string> = { approval: '✓', large_discount: '%', void: '⊘', cash_short: '₨', controlled_sale: '℞', sync_flag: '⚠', udhaar_over_limit: '⚠',
    recall: '⛔', expiring_batches: '⏳', low_stock: '▾', licence_expiry: '📄', device_offline: '⚡', billing: '₨', account: 'ⓘ' };
  return (
    <>
      <PageHead title="Approvals & alerts" sub="Requests from the counter, and everything Nuskha wants you to know">
        <button type="button" className="btn" disabled={!unread} onClick={async () => { await props.db.ownerCall('mark_notifications_read', null); notes.reload(); }}>Mark all read</button>
      </PageHead>
      <div className="stats">
        <Stat label="Waiting for your approval" value={approvals.data?.length ?? <Skel />} tone={approvals.data?.length ? 'warn' : undefined} />
        <Stat label="Unread alerts" value={unread} />
      </div>
      <div className="panel-title">Waiting for approval</div>
      <Table rows={approvals.data} error={approvals.error} empty="Nothing waiting. Requests from the counter appear here at once." cols={[
        { label: 'Asked', value: (r) => timeOf(r.created_at) },
        { label: 'By', value: (r) => r.who },
        { label: 'For', value: (r) => <><strong>{r.kind.replace(/_/g, ' ')}</strong><div className="muted small">{r.details?.summary}</div></> },
        { label: 'Amount', value: (r) => (r.amount === null ? '' : r.permission_code === 'sales.discount' ? `${(r.amount / 100).toFixed(1)}%` : money(r.amount)), num: true },
        { label: '', value: (r) => <div className="row-actions"><button type="button" className="btn small-btn danger" onClick={() => void decide(r.id, false)}>Reject</button><button type="button" className="btn small-btn primary" onClick={() => void decide(r.id, true)}>Approve</button></div> },
      ]} />
      <div className="panel-title" style={{ marginTop: 8 }}>Alerts</div>
      <Table rows={notes.data} error={notes.error} empty="No alerts yet." cols={[
        { label: '', value: (r) => <span className="alert-icon" aria-hidden>{ICON[r.kind] ?? '•'}</span> },
        { label: 'When', value: (r) => timeOf(r.created_at) },
        { label: 'Alert', value: (r) => <><strong className={r.read_at ? '' : 'unread'}>{r.title}</strong><div className="muted small">{r.body}</div></> },
      ]} />
    </>
  );
}

// ---- Team ------------------------------------------------------------------------------------
interface Member { id: string; full_name: string; photo?: string | null; kind: string; status: string; phone: string | null; roles: string | null; has_pin: boolean; last_seen: string | null; role_id?: string | null; all_branches?: boolean | null }

export function Team(props: PageProps) {
  const [adding, setAdding] = useState(false);
  const [pinFor, setPinFor] = useState<Member | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [tab, setTab] = useState<'staff' | 'roles'>('staff');
  const { data, error, reload } = useLoad(() => props.db.office<Member[]>('team'), []);
  const toggle = async (m: Member) => {
    if (m.status === 'active') await props.db.ownerCall('disable_user', m.id, 'Disabled by the owner');
    else await props.db.ownerCall('enable_user', m.id);
    reload();
  };
  return (
    <>
      <PageHead title="Team" sub="Staff, their roles and counter PINs. Staff work only on the shop's PCs.">
        <button type="button" className="btn primary" onClick={() => setAdding(true)}>+ Add staff</button>
      </PageHead>
      <div className="tabs">
        <button type="button" className={`tab${tab === 'staff' ? ' on' : ''}`} onClick={() => setTab('staff')}>Staff</button>
        <button type="button" className={`tab${tab === 'roles' ? ' on' : ''}`} onClick={() => setTab('roles')}>What each role can do</button>
      </div>
      {tab === 'roles' ? <RolePermissions {...props} /> : <Table rows={data} error={error} cols={[
        { label: 'Name', value: (r) => (
          <div className="team-who">
            <PhotoButton key={`${r.id}${r.photo ? 1 : 0}`} className="team-face" name={r.full_name} photo={r.photo}
                         save={async (p) => { await props.db.ownerCall('set_user_photo', r.id, p); }} />
            <span><strong>{r.full_name}</strong><div className="muted small">{r.phone}</div></span>
          </div>) },
        { label: 'Role', value: (r) => r.roles ?? '—' },
        { label: 'PIN', value: (r) => (r.has_pin ? <span className="pill good">Set</span> : <span className="pill warn">Not set</span>) },
        { label: 'Last active', value: (r) => timeOf(r.last_seen) },
        { label: 'Status', value: (r) => (r.status === 'active' ? <span className="pill good">Active</span> : <span className="pill bad">Disabled</span>) },
        { label: '', value: (r) => (
          <div className="row-actions">
            {/* The owner needs a PIN too, to sell at a counter; only staff can be disabled. */}
            {r.kind !== 'owner' && <button type="button" className="btn small-btn" onClick={() => setEditing(r)}>Edit</button>}
            <button type="button" className="btn small-btn" onClick={() => setPinFor(r)}>{r.has_pin ? 'Change PIN' : 'Set PIN'}</button>
            {r.kind !== 'owner' && <button type="button" className={`btn small-btn${r.status === 'active' ? ' danger' : ''}`} onClick={() => void toggle(r)}>{r.status === 'active' ? 'Disable' : 'Enable'}</button>}
          </div>) },
      ]} />}
      {adding && <AddStaff {...props} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
      {editing && <EditStaff {...props} member={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {pinFor && <SetPin {...props} member={pinFor} onClose={() => setPinFor(null)} onSaved={() => { setPinFor(null); reload(); }} />}
    </>
  );
}

function AddStaff(props: PageProps & { onClose: () => void; onSaved: () => void }) {
  // Staff work on the counter screen: only roles that can sell are offered (Salesman first).
  const roles = useLoad(async () => (await props.db.office<{ id: string; name: string; counter?: boolean }[]>('roles')).filter((r) => r.counter !== false), []);
  const [f, setF] = useState({ name: '', phone: '', role: '', allBranches: false, pin: '' });
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const { busy, error, submit } = useSubmit(async () => {
    const check = checkPin(f.pin);
    if (!check.ok) throw new Error(check.problem === 'format' ? 'PIN must be 4 to 6 digits' : 'PIN is too easy (no 1234 or 1111)');
    const uid = await props.db.ownerCall<string>('create_staff', f.name, f.phone || null, null, 'ur');
    await props.db.ownerCall('assign_role', uid, f.role || roles.data?.[0]?.id, f.allBranches ? null : props.branchId);
    await props.db.ownerCall('set_staff_pin', uid, await hashPin(f.pin));
  }, props.onSaved);
  return (
    <Modal title="Add staff" onClose={props.onClose}>
      <form className="form-grid" onSubmit={submit}>
        <label className="field"><span>Name *</span><input required autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field"><span>Mobile</span><input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></label>
        <label className="field"><span>Role</span><select value={f.role || roles.data?.[0]?.id || ''} onChange={(e) => set('role', e.target.value)}>{(roles.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <p className="muted small span-2">Salesman: sells, udhaar within the limit you set. Pharmacist: also prescriptions and controlled drugs. Manager: sells and gives discounts within your limits. Returns and voids always ask you first.</p>
        <label className="field"><span>Counter PIN (4–6 digits) *</span><input required inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => set('pin', e.target.value.replace(/\D/g, ''))} /></label>
        <label className="check span-2"><input type="checkbox" checked={f.allBranches} onChange={(e) => set('allBranches', e.target.checked)} /> Works at every branch</label>
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add staff'}</button></div>
      </form>
    </Modal>
  );
}

/** Change a staff member's name, mobile and role (one role each; the new one replaces the old). */
function EditStaff(props: PageProps & { member: Member; onClose: () => void; onSaved: () => void }) {
  const m = props.member;
  const roles = useLoad(async () => (await props.db.office<{ id: string; name: string; counter?: boolean }[]>('roles')).filter((r) => r.counter !== false), []);
  const [f, setF] = useState({ name: m.full_name, phone: m.phone ?? '', role: m.role_id ?? '', allBranches: !!m.all_branches });
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const role = f.role || roles.data?.[0]?.id || '';
  const { busy, error, submit } = useSubmit(async () => {
    if (!f.name.trim()) throw new Error('Name is required');
    await props.db.ownerCall('update_staff', m.id, f.name.trim(), f.phone.trim() || null);
    if (role) await props.db.ownerCall('set_staff_role', m.id, role, f.allBranches ? null : props.branchId);
  }, props.onSaved);
  return (
    <Modal title={`Edit · ${m.full_name}`} onClose={props.onClose}>
      <form className="form-grid" onSubmit={submit}>
        <label className="field"><span>Name *</span><input required autoFocus value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field"><span>Mobile</span><input value={f.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" /></label>
        <label className="field span-2"><span>Role</span><select value={role} onChange={(e) => set('role', e.target.value)}>
          {(roles.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label className="check span-2"><input type="checkbox" checked={f.allBranches} onChange={(e) => set('allBranches', e.target.checked)} /> Works at every branch</label>
        <p className="muted small span-2">One role per person: the new role replaces the old one. See "What each role can do" for what it allows.</p>
        {error && <div className="form-error span-2">{error}</div>}
        <div className="row-actions span-2"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </Modal>
  );
}

function SetPin(props: PageProps & { member: Member; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const { busy, error, submit } = useSubmit(async () => {
    const check = checkPin(pin);
    if (!check.ok) throw new Error(check.problem === 'format' ? 'PIN must be 4 to 6 digits' : 'PIN is too easy (no 1234 or 1111)');
    await props.db.ownerCall('set_staff_pin', props.member.id, await hashPin(pin));
  }, props.onSaved);
  return (
    <Modal title={`New PIN · ${props.member.full_name}`} onClose={props.onClose}>
      <form className="stack" onSubmit={submit}>
        <input autoFocus inputMode="numeric" maxLength={6} className="pin-input" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        {error && <div className="form-error">{error}</div>}
        <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save PIN'}</button></div>
      </form>
    </Modal>
  );
}

// ---- Settings --------------------------------------------------------------------------------
// Display on this PC: light, dark or like Windows (1.1.1), and contrast. Kept in this PC's browser storage.
const LS = { theme: 'nuskha.theme', contrast: 'medflow.contrast' };
export type ThemeChoice = 'light' | 'dark' | 'system';
const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null);
let followingSystem = false;
export function themeChoice(): ThemeChoice {
  try { const t = localStorage.getItem(LS.theme); return t === 'dark' || t === 'system' ? t : 'light'; } catch { return 'light'; }
}
export function applyDisplayPrefs() {
  try {
    const choice = themeChoice();
    const dark = choice === 'dark' || (choice === 'system' && !!darkQuery()?.matches);
    if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
    // "Like Windows" follows Windows when it switches between light and dark.
    if (choice === 'system' && !followingSystem) { followingSystem = true; darkQuery()?.addEventListener('change', () => { if (themeChoice() === 'system') applyDisplayPrefs(); }); }
    const contrast = localStorage.getItem(LS.contrast);
    if (contrast === 'high') document.documentElement.dataset.contrast = 'high'; else delete document.documentElement.dataset.contrast;
  } catch { /* private window */ }
}

const HOTKEYS: Array<[string, string]> = [
  ['F2', 'Search medicine / scan'], ['F3', 'Quantity of the selected line'], ['F4', 'Customer'], ['F5', 'Price'], ['F6', 'Discount %'], ['F7', 'Bill discount'],
  ['F8', 'Hold bill'], ['F9', 'Held bills'], ['F10', 'Cash received'], ['F12', 'Complete sale'], ['Ctrl+U', 'Next pack size'], ['Ctrl+M', 'Next payment method'],
  ['Ctrl+Delete', 'Remove line'], ['↑ ↓', 'Move between lines'], ['Esc', 'Clear search / new sale'], ['Ctrl+K', 'Back office: jump to any page'],
];
const ALERTS: Array<[string, string, string | null]> = [
  ['large_discount', 'Large discount on one bill', 'Rs'], ['void', 'A bill is voided', null], ['cash_short', 'Cash drawer short', 'Rs'],
  ['controlled_sale', 'Controlled drug sold', null], ['expiring_batches', 'Batches expiring soon', 'days'], ['low_stock', 'Low stock', null],
  ['device_offline', 'Counter PC offline', 'hours'], ['udhaar_over_limit', 'Udhaar over limit', null],
];

export function Settings(props: PageProps) {
  const biz = useLoad(() => props.db.office<{ business: { name: string; owner_name: string; owner_phone: string; city: string; status: string; trial_ends_at: string | null;
    branch: string; address: string; phone: string | null; footer: string | null; width: number | null; rounding: number | null; default_discount: number | null }; rules: Array<{ kind: string; enabled: boolean; threshold: number | null }>; devices: Array<{ name: string; last_seen_at: string | null; last_sync_at: string | null; app_version: string | null; status: string }> }>('settings', props.branchId), []);
  const [contrast, setContrast] = useState(() => { try { return localStorage.getItem(LS.contrast) ?? 'normal'; } catch { return 'normal'; } });
  const [theme, setTheme] = useState<ThemeChoice>(() => themeChoice());
  const pickTheme = (t: ThemeChoice) => { try { localStorage.setItem(LS.theme, t); } catch { /* ignore */ } setTheme(t); applyDisplayPrefs(); };
  const b = biz.data?.business;
  const rules = { data: biz.data?.rules ?? null, reload: biz.reload };
  const devices = { data: biz.data?.devices ?? null };
  const [footer, setFooter] = useState<string | null>(null);
  const [width, setWidth] = useState<string | null>(null);
  const [rounding, setRounding] = useState<string | null>(null);
  const [disc, setDisc] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const [editShop, setEditShop] = useState(false);
  const save = useSubmit(async () => {
    if (footer !== null) await props.db.ownerCall('set_setting', 'pos.receipt_footer', JSON.stringify(footer), null);
    if (width !== null) await props.db.ownerCall('set_setting', 'pos.receipt_width', width, null);
    if (rounding !== null) await props.db.ownerCall('set_setting', 'pos.bill_rounding_minor', String(rounding === '0' ? 0 : 100), null);
    if (disc !== null) {
      const pct = Number(disc.trim() || '0');
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error('Discount must be between 0 and 100 %.');
      await props.db.ownerCall('set_setting', 'pos.default_discount_pct', String(Math.round(pct * 100) / 100), null);
    }
  }, () => { setSaved('Saved. New bills use these settings.'); biz.reload(); });
  const pref = (k: 'contrast', v: string) => {
    try { localStorage.setItem(LS[k], v); } catch { /* ignore */ }
    setContrast(v);
    applyDisplayPrefs();
  };
  const setRule = async (kind: string, enabled: boolean, threshold: number | null) => {
    await props.db.ownerCall('set_alert_rule', kind, enabled, threshold);
    rules.reload();
  };
  const local = isServer(props.db);
  type Sec = 'pharmacy' | 'bills' | 'licence' | 'backups' | 'counters' | 'owner' | 'alerts' | 'display';
  const SECTIONS: Array<[Sec, string, string, boolean]> = [
    ['pharmacy', isStore() ? 'Shop' : 'Pharmacy', 'Your shop, owner and plan', true],
    ['bills', 'Bills & receipts', 'What prints on every bill', true],
    ['licence', 'Licence & updates', 'Nuskha licence, invoices and version', local],
    ['backups', 'Backups', 'Nightly backup, second copy, backup key', local],
    ['counters', 'Counter PCs', 'Other PCs of the shop and their sync', true],
    ['owner', "Owner's laptop", 'See and run the shop from home', local],
    ['alerts', 'Alerts', 'What Nuskha tells you about', true],
    ['display', 'Display & keys', 'Screen size, contrast and keyboard shortcuts', true],
  ];
  const shown = SECTIONS.filter((x) => x[3]);
  const [sec, setSec] = useState<Sec>(() => { try { return (sessionStorage.getItem('nuskha.settings.sec') as Sec) || 'pharmacy'; } catch { return 'pharmacy'; } });
  const pick = (k: Sec) => { setSec(k); try { sessionStorage.setItem('nuskha.settings.sec', k); } catch { /* ignore */ } };
  const cur = shown.find((x) => x[0] === sec) ?? shown[0]!;
  return (
    <>
      <PageHead title="Settings" sub="Everything about your pharmacy's Nuskha, in one place" />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {shown.map(([k, label]) => (
            <button key={k} type="button" className={`settings-tab${cur[0] === k ? ' on' : ''}`} onClick={() => pick(k)}>
              <strong>{label}</strong>
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <header className="settings-head"><h2>{cur[1]}</h2></header>
          {cur[0] === 'pharmacy' && editShop && b && <ShopEditor {...props} b={b} onClose={() => setEditShop(false)} onSaved={() => { setEditShop(false); biz.reload(); }} />}
          {cur[0] === 'pharmacy' && !editShop && (
            <section className="panel">
              <div className="panel-title">Business {b && <button type="button" className="btn small-btn" onClick={() => setEditShop(true)}>Edit</button>}</div>
              {b ? (
                <dl className="facts">
                  <dt>Pharmacy</dt><dd><strong>{b.name}</strong></dd><dt>Owner</dt><dd>{[b.owner_name, b.owner_phone].filter(Boolean).join(' · ') || '—'}</dd>
                  <dt>Branch</dt><dd>{[b.branch, b.address].filter(Boolean).join(', ') || '—'}</dd><dt>Shop phone</dt><dd>{b.phone || '—'}</dd>
                  <dt>Plan</dt><dd>{b.status === 'trial' ? `Free trial until ${timeOf(b.trial_ends_at)}` : b.status === 'active' ? 'Active' : b.status}</dd>
                </dl>
              ) : <div className="loading-row"><span className="spinner small" /></div>}
            </section>
          )}
          {cur[0] === 'pharmacy' && !editShop && <ShopTypePanel {...props} />}
          {cur[0] === 'pharmacy' && !editShop && local && b && <StartFreshPanel {...props} shopName={b.name} />}
          {cur[0] === 'bills' && (
            <section className="panel">
              <div className="panel-title">Bills & receipts</div>
              <form className="stack" onSubmit={save.submit}>
                <label className="field"><span>Line at the bottom of every receipt</span><input value={footer ?? b?.footer ?? ''} onChange={(e) => setFooter(e.target.value)} placeholder="e.g. Medicines are returned within 7 days with the bill" /></label>
                <div className="form-grid">
                  <label className="field"><span>Paper width</span><select value={width ?? String(b?.width ?? 80)} onChange={(e) => setWidth(e.target.value)}><option value="80">80 mm</option><option value="58">58 mm</option></select></label>
                  <label className="field"><span>Discount on every product (%)</span>
                    <input inputMode="decimal" value={disc ?? (b?.default_discount ? String(b.default_discount) : '')} placeholder="0 = no discount"
                           onChange={(e) => setDisc(e.target.value)} aria-describedby="disc-note" />
                    <small id="disc-note" className="muted">Every product on the counter starts with this discount. The counter can still change it on a line.</small></label>
                  <label className="field"><span>Bill rounding</span><select value={rounding ?? String(b?.rounding ?? 100)} onChange={(e) => setRounding(e.target.value)}><option value="100">To the nearest Re 1</option><option value="0">No rounding</option></select></label>
                </div>
                {save.error && <div className="form-error">{save.error}</div>}
                {saved && <div className="message info">{saved}</div>}
                <div className="row-actions"><button className="btn primary" disabled={save.busy}>Save</button></div>
              </form>
            </section>
          )}
          {cur[0] === 'licence' && <LicencePanel {...props} />}
          {cur[0] === 'backups' && <LocalServerPanel {...props} part="backups" />}
          {cur[0] === 'counters' && (
            <>
              {local && <LocalServerPanel {...props} part="counters" />}
              <section className="panel">
                <div className="panel-title">Counters and their last sync</div>
                {(devices.data ?? []).length ? (
                  <table className="table"><thead><tr><th>PC</th><th>Version</th><th>Last sync</th></tr></thead><tbody>
                    {(devices.data ?? []).map((d) => <tr key={d.name}><td>{d.name}</td><td>{d.app_version ?? '—'}</td><td>{timeOf(d.last_sync_at ?? d.last_seen_at)}</td></tr>)}
                  </tbody></table>
                ) : <p className="muted">No counter PCs yet.</p>}
              </section>
            </>
          )}
          {cur[0] === 'owner' && <OwnerViewPanel {...props} />}
          {cur[0] === 'alerts' && (
            <section className="panel">
              <div className="panel-title">Alerts</div>
              <ul className="attention settings-alerts">
                {ALERTS.map(([kind, label, unit]) => {
                  const r = (rules.data ?? []).find((x) => x.kind === kind);
                  const on = r?.enabled ?? true;
                  return (
                    <li key={kind}>
                      <label className="check"><input type="checkbox" checked={on} onChange={(e) => void setRule(kind, e.target.checked, r?.threshold ?? null)} /> {label}</label>
                      {unit && <span className="threshold-wrap"><input className="threshold" inputMode="decimal" placeholder="default" defaultValue={r?.threshold ? (unit === 'Rs' ? r.threshold / 100 : r.threshold) : ''}
                                      onBlur={(e) => { const v = e.target.value.trim(); void setRule(kind, on, v ? (unit === 'Rs' ? toPaisa(v) : Number(v)) : null); }} aria-label={`${label} (${unit})`} /><span className="muted small">{unit}</span></span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {cur[0] === 'display' && (
            <>
              <section className="panel">
                <div className="panel-title">Screen size on this PC</div>
                <p className="muted small" style={{ marginTop: -4 }}>Everything in Nuskha gets smaller or bigger. Keys: Ctrl + bigger, Ctrl − smaller, Ctrl 0 normal.</p>
                <SizeControl full />
              </section>
              <section className="panel">
                <div className="panel-title">Display on this PC</div>
                <div className="theme-picks" role="radiogroup" aria-label="Theme">
                  {([['light', 'Light', 'Bright, for daytime'], ['dark', 'Dark', 'Easy on the eyes at night'], ['system', 'Like Windows', 'Follows this PC']] as Array<[ThemeChoice, string, string]>).map(([k, label, hint]) => (
                    <button key={k} type="button" role="radio" aria-checked={theme === k} className={`theme-pick ${k}${theme === k ? ' on' : ''}`} onClick={() => pickTheme(k)}>
                      <span className="theme-swatch" aria-hidden><i /><i /><i /></span>
                      <strong>{label}</strong><span className="muted small">{hint}</span>
                    </button>
                  ))}
                </div>
                <div className="seg"><span>Contrast <Info text="High contrast makes text darker and borders stronger, for older staff or bright shops." /></span>{['normal', 'high'].map((v) => <button key={v} type="button" className={`chip${contrast === v ? ' on' : ''}`} onClick={() => pref('contrast', v)}>{v === 'normal' ? 'Normal' : 'High'}</button>)}</div>
              </section>
              <section className="panel">
                <div className="panel-title">Keyboard shortcuts at the counter</div>
                <table className="table hotkeys"><tbody>{HOTKEYS.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>
                <p className="muted small">Back office: press ? for its shortcuts.</p>
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** Settings → Pharmacy → Edit: the shop's own details. The name is the licence's (changed by Nuskha). */
function ShopEditor(props: PageProps & { b: { name: string; owner_name: string; owner_phone: string; city: string; address: string; phone: string | null };
                                         onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ owner_name: props.b.owner_name ?? '', owner_phone: props.b.owner_phone ?? '', city: props.b.city ?? '',
                               address: props.b.address ?? '', phone: props.b.phone ?? '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = useSubmit(() => props.db.ownerCall('save_shop_details', props.branchId, f), props.onSaved);
  return (
    <section className="panel">
      <div className="panel-title">Edit business details</div>
      <form className="stack" onSubmit={save.submit}>
        <label className="field"><span>Pharmacy name</span><input value={props.b.name} disabled aria-describedby="name-note" /></label>
        <p id="name-note" className="muted small" style={{ marginTop: -6 }}>The name comes from your Nuskha licence. To change it, contact Nuskha.</p>
        <div className="form-grid">
          <label className="field"><span>Owner's name *</span><input required value={f.owner_name} onChange={set('owner_name')} /></label>
          <label className="field"><span>Owner's mobile *</span><input required inputMode="tel" value={f.owner_phone} onChange={set('owner_phone')} placeholder="0300 1234567" /></label>
        </div>
        <label className="field"><span>Shop address (printed on bills)</span><input value={f.address} onChange={set('address')} placeholder="Shop 12, Main Road" /></label>
        <div className="form-grid">
          <label className="field"><span>Shop phone (printed on bills)</span><input inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="042-1234567" /></label>
          <label className="field"><span>City</span><input value={f.city} onChange={set('city')} /></label>
        </div>
        {save.error && <div className="form-error">{save.error}</div>}
        <div className="row-actions"><button type="button" className="btn ghost" onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={save.busy}>{save.busy ? 'Saving…' : 'Save'}</button></div>
      </form>
    </section>
  );
}


/** Pharmacy or general store. A store gets shop words and no medicine-only screens; switch any time. */
function ShopTypePanel(props: PageProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = shopType();
  const pick = async (t: 'pharmacy' | 'store') => {
    if (t === cur) return;
    setBusy(true); setError(null);
    try {
      await props.db.ownerCall('set_setting', 'shop.type', JSON.stringify(t), null);
      window.location.reload();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  return (
    <section className="panel">
      <div className="panel-title">Type of shop <Info text="A general store sees Product and Shop instead of Medicine and Pharmacy, and no prescription or controlled-drug screens. Your records stay the same when you switch." /></div>
      <div className="shop-type-pick">
        <button type="button" className={cur === 'pharmacy' ? 'on' : ''} disabled={busy} onClick={() => void pick('pharmacy')}>
          <strong>Pharmacy</strong><span className="muted small">Medicines, prescriptions, controlled drugs</span>
        </button>
        <button type="button" className={cur === 'store' ? 'on' : ''} disabled={busy} onClick={() => void pick('store')}>
          <strong>General store</strong><span className="muted small">Baby items, milk, cosmetics, grocery</span>
        </button>
      </div>
      {error && <div className="form-error">{error}</div>}
    </section>
  );
}

/** The owner deletes the whole shop on this PC and starts Nuskha fresh. A last backup is kept. */
function StartFreshPanel(props: PageProps & { shopName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isServer(props.db)) return;
    setBusy(true); setError(null);
    try {
      await props.db.eraseShop(pin, name);
      setDone(true);
      // Nuskha restarts, erases and shows the setup screen.
      const wait = async () => {
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          try { const s = await fetch('/api/status').then((r) => r.json()) as { ready?: boolean }; if (s.ready === false) break; } catch { /* restarting */ }
        }
        try { localStorage.clear(); sessionStorage.clear(); } catch { /* ignore */ }
        window.location.href = '/';
      };
      void wait();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); setBusy(false); }
  };
  return (
    <section className="panel danger-zone">
      <div className="panel-title">Delete this shop and start fresh</div>
      {!open ? (
        <>
          <p className="muted small">Erases every product, bill, customer and staff member on this PC and opens the setup screen. A last backup is saved first.</p>
          <div className="row-actions"><button type="button" className="btn danger" onClick={() => setOpen(true)}>Delete shop…</button></div>
        </>
      ) : done ? (
        <div className="loading-row"><span className="spinner small" /> Deleting and restarting Nuskha… this takes under a minute.</div>
      ) : (
        <form className="stack" onSubmit={(e) => void go(e)}>
          <p className="form-error">This cannot be undone from the app. Only the backup made now can bring it back.</p>
          <label className="field"><span>Type the shop name: <b className="raw">{props.shopName}</b></span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
          <label className="field"><span>Owner PIN</span><input type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
          {error && <div className="form-error">{error}</div>}
          <div className="row-actions">
            <button type="button" className="btn ghost" onClick={() => { setOpen(false); setName(''); setPin(''); setError(null); }}>Cancel</button>
            <button className="btn danger" disabled={busy || name.trim().toLowerCase() !== props.shopName.trim().toLowerCase() || pin.length < 4}>{busy ? 'Deleting…' : 'Delete everything'}</button>
          </div>
        </form>
      )}
    </section>
  );
}

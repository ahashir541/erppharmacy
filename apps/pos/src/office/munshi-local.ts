// Nuskha AI without internet: the everyday questions (sale, profit, best sellers, stock running out,
// expiry, udhaar, staff, cash, how much of a medicine is left) are understood on this PC and answered
// from the shop's own data in a moment. Only questions it does not understand go to the internet.
// Questions may be typed in English or Roman Urdu; answers are in English.
import { rsShort } from '../util.ts';
import type { PageProps } from './ui.tsx';

type Db = PageProps['db'];
/** An answer: the words, plus optional big numbers, bars and the page that has the details. */
export interface Answer { text: string; nums?: Array<[string, string]>; bars?: Array<[string, string, number]>; link?: { label: string; page: string } }
interface Ctx { db: Db; branchId: string; today: string }
interface Period { from: string; to: string; ru: string; en: string; key: 'today' | 'week' | 'month' | 'other' }

const has = (q: string, ...words: Array<string | RegExp>) => words.some((w) => (typeof w === 'string' ? q.includes(w) : w.test(q)));
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const money = (paisa: unknown) => rsShort(Number(paisa ?? 0));
const num = (v: unknown) => Number(v ?? 0).toLocaleString('en-US');

// Answers are always in English; questions may be typed in English or Roman Urdu.
const english = (_q: string) => true;

function period(q: string, today: string, fallback: 'today' | 'week' | 'month'): Period {
  if (has(q, 'kal', 'yesterday', 'کل')) { const d = addDays(today, -1); return { from: d, to: d, ru: 'kal', en: 'yesterday', key: 'other' }; }
  if (has(q, 'aaj', 'aj ', 'today', 'آج')) return { from: today, to: today, ru: 'aaj', en: 'today', key: 'today' };
  if (has(q, /hafte|hafta|week|ہفت/)) return { from: addDays(today, -6), to: today, ru: 'pichle 7 din', en: 'the last 7 days', key: 'week' };
  if (has(q, /mahin|month|مہین|ماہ/)) return { from: `${today.slice(0, 8)}01`, to: today, ru: 'is mahine', en: 'this month', key: 'month' };
  if (has(q, /saal|year|سال/)) return { from: `${today.slice(0, 5)}01-01`, to: today, ru: 'is saal', en: 'this year', key: 'other' };
  return fallback === 'today' ? period('aaj', today, 'today') : fallback === 'week' ? period('week', today, 'week') : period('month', today, 'month');
}

/** A number of days asked for ("30 din", "next 60 days"), else the default. */
const daysIn = (q: string, d: number) => { const m = /(\d{1,3})\s*(din|day|دن)/.exec(q); return m ? Math.min(365, Number(m[1])) : d; };

type Rep = { key: string; label: string; bills: number; qty_base: number; sales: number };
const report = (c: Ctx, p: Period, group: string) => c.db.ownerTable<Rep>('report_sales', p.from, p.to, group, null);

async function sales(c: Ctx, q: string, en: boolean) {
  const p = period(q, c.today, 'today');
  const wantProfit = has(q, /profit|munafa|munafa|naf[ae]|منافع|نفع|margin|bachat/);
  if (p.key !== 'other') {
    const d = await c.db.ownerCall<{ periods: Record<string, { sales: number; bills: number; gross_profit?: number; change_bp: number | null }> }>('owner_dashboard');
    const x = d.periods[p.key]!;
    const change = x.change_bp === null || x.change_bp === undefined ? '' : en
      ? ` That is ${Math.abs(x.change_bp / 100).toFixed(0)}% ${x.change_bp >= 0 ? 'more' : 'less'} than the same time before.`
      : ` Pichli dafa se ${Math.abs(x.change_bp / 100).toFixed(0)}% ${x.change_bp >= 0 ? 'zyada' : 'kam'}.`;
    const profit = x.gross_profit === undefined ? '' : en ? ` Profit ${money(x.gross_profit)}.` : ` Munafa ${money(x.gross_profit)}.`;
    if (!x.bills) return en ? `No sale yet ${p.en}.` : `${cap(p.ru)} abhi tak koi sale nahi hui.`;
    const text = en ? `Sale ${p.en}: ${money(x.sales)} from ${num(x.bills)} bill${x.bills === 1 ? '' : 's'}.${wantProfit || profit ? profit : ''}${change}`
              : `${cap(p.ru)} ${num(x.bills)} bill, sale ${money(x.sales)}.${profit}${change}`;
    const nums: Array<[string, string]> = [['Sale', money(x.sales)], ...(x.gross_profit === undefined ? [] : [[en ? 'Profit' : 'Munafa', money(x.gross_profit)] as [string, string]]), ['Bills', num(x.bills)]];
    return { text, nums, link: { label: 'Sales report', page: 'reports' } } satisfies Answer;
  }
  const rows = await report(c, p, 'day');
  const total = rows.reduce((s, r) => s + Number(r.sales), 0); const bills = rows.reduce((s, r) => s + Number(r.bills), 0);
  return en ? `Sale ${p.en}: ${money(total)} from ${num(bills)} bill${bills === 1 ? '' : 's'}.` : `${cap(p.ru)} ${num(bills)} bill, sale ${money(total)}.`;
}

async function topSellers(c: Ctx, q: string, en: boolean) {
  const p = period(q, c.today, 'week');
  const least = has(q, /kam bik|least|slow|nahi bik|sab se kam/);
  const rows = (await report(c, p, 'product')).filter((r) => Number(r.sales) > 0);
  if (!rows.length) return en ? `Nothing sold ${p.en}.` : `${cap(p.ru)} kuch nahi bika.`;
  const top = (least ? [...rows].reverse() : rows).slice(0, 5);
  const list = top.map((r, i) => `${i + 1}. ${r.label}: ${money(r.sales)} (${num(r.qty_base)} units)`).join('\n');
  const max = Math.max(...top.map((r) => Number(r.sales)), 1);
  return { text: en ? `${least ? 'Slowest' : 'Best'} sellers ${p.en}:\n${list}` : `${cap(p.ru)} ${least ? 'sab se kam' : 'sab se zyada'} bikne wali:\n${list}`,
           bars: top.map((r) => [String(r.label), money(r.sales), Number(r.sales) / max] as [string, string, number]), link: { label: 'Sales by medicine', page: 'reports' } } satisfies Answer;
}

async function staff(c: Ctx, q: string, en: boolean) {
  const p = period(q, c.today, 'today');
  const rows = (await report(c, p, 'staff')).filter((r) => Number(r.sales) > 0);
  if (!rows.length) return en ? `No sale by anyone ${p.en}.` : `${cap(p.ru)} kisi ne sale nahi ki.`;
  const list = rows.slice(0, 8).map((r) => `${r.label}: ${money(r.sales)} (${num(r.bills)} bill)`).join('\n');
  return en ? `Sale by staff, ${p.en}:\n${list}` : `${cap(p.ru)} staff ki sale:\n${list}`;
}

async function runningOut(c: Ctx, en: boolean) {
  const rows = await c.db.office<Array<{ name: string; stock: number; base_unit: string | null; supplier: string | null }>>('reorder_list', c.branchId);
  if (!rows.length) return en ? 'Nothing is running low. Stock is fine.' : 'Koi cheez kam nahi hai. Stock theek hai.';
  const list = rows.slice(0, 8).map((r) => `• ${r.name}: ${num(r.stock)} ${r.base_unit ?? ''} left${r.supplier ? ` (${r.supplier})` : ''}`.replace(' left', en ? ' left' : ' bachi')).join('\n');
  return (en ? `${rows.length} items are low:\n` : `${rows.length} cheezein kam hain:\n`) + list + (rows.length > 8 ? (en ? `\n…and ${rows.length - 8} more (Purchases → Reorder).` : `\n…aur ${rows.length - 8} (Purchases → Reorder mein dekhein).`) : '');
}

async function expiry(c: Ctx, q: string, en: boolean) {
  const days = has(q, /expired|ho chuk|ho gai|ho gay/) ? -1 : daysIn(q, 30);
  const rows = await c.db.office<Array<{ brand_name: string; strength: string | null; batch_number: string; expiry_date: string; qty_base: number; days_left: number }>>('expiry', c.branchId);
  const hit = rows.filter((r) => (days < 0 ? r.days_left < 0 : r.days_left >= 0 && r.days_left <= days) && Number(r.qty_base) > 0)
    .sort((a, b) => a.days_left - b.days_left);
  if (!hit.length) return days < 0 ? (en ? 'No expired stock on the shelf.' : 'Shelf par koi expired maal nahi.') : en ? `Nothing expires in the next ${days} days.` : `Agle ${days} din mein kuch expire nahi ho raha.`;
  const list = hit.slice(0, 8).map((r) => `• ${label(r.brand_name, r.strength)} · batch ${r.batch_number} · ${r.expiry_date} · ${num(r.qty_base)} units`).join('\n');
  const head = days < 0 ? (en ? `${hit.length} expired batches still on the shelf:` : `${hit.length} expired batch shelf par hain:`)
    : en ? `${hit.length} batches expire in the next ${days} days:` : `Agle ${days} din mein ${hit.length} batch expire honge:`;
  return `${head}\n${list}${hit.length > 8 ? '\n…' : ''}`;
}

async function udhaar(c: Ctx, en: boolean) {
  const rows = (await c.db.office<Array<{ name: string; balance: number; days: number }>>('udhaar_reminders', c.today)).filter((r) => Number(r.balance) > 0)
    .sort((a, b) => Number(b.balance) - Number(a.balance));
  if (!rows.length) return en ? 'No customer owes you anything.' : 'Kisi customer par udhaar nahi hai.';
  const total = rows.reduce((s, r) => s + Number(r.balance), 0);
  const list = rows.slice(0, 6).map((r, i) => `${i + 1}. ${r.name}: ${money(r.balance)}${r.days ? ` (${r.days} ${en ? 'days' : 'din'})` : ''}`).join('\n');
  return en ? `Total credit ${money(total)} owed by ${rows.length} customers. Highest:\n${list}`
            : `Kul udhaar ${money(total)}, ${rows.length} customers par. Sab se zyada:\n${list}`;
}

async function cash(c: Ctx, en: boolean) {
  const d = await c.db.ownerCall<{ cash_in_open_drawers?: number; udhaar_given_today?: number; udhaar_collected_today?: number }>('owner_dashboard');
  const lines = [en ? `Cash in the open drawers: ${money(d.cash_in_open_drawers)}.` : `Khule galle mein cash: ${money(d.cash_in_open_drawers)}.`];
  if (d.udhaar_given_today) lines.push(en ? `Credit given today ${money(d.udhaar_given_today)}.` : `Aaj udhaar diya ${money(d.udhaar_given_today)}.`);
  if (d.udhaar_collected_today) lines.push(en ? `Credit collected today ${money(d.udhaar_collected_today)}.` : `Aaj udhaar wapas aaya ${money(d.udhaar_collected_today)}.`);
  return lines.join(' ');
}

async function regulars(c: Ctx, en: boolean) {
  const rows = await c.db.office<Array<{ name: string; medicine: string; days_left: number }>>('refills_due', c.today, 7);
  if (!rows.length) return en ? "No regular customer's medicine runs out this week." : 'Is hafte kisi regular customer ki dawai khatam nahi ho rahi.';
  return (en ? 'Due this week:\n' : 'Is hafte in ki dawai khatam hogi:\n') + rows.slice(0, 8).map((r) => `• ${r.name}: ${r.medicine} (${r.days_left} ${en ? 'days' : 'din'})`).join('\n');
}

const STOP = new Set(['kitna', 'kitni', 'kitne', 'stock', 'hai', 'hain', 'ka', 'ki', 'ke', 'mein', 'me', 'bacha', 'bachi', 'bache', 'pada', 'padi', 'how', 'much', 'many', 'of',
  'is', 'left', 'do', 'we', 'have', 'the', 'kya', 'batao', 'bata', 'do', 'available', 'paas', 'hamare', 'mere', 'shop', 'dukaan', 'kaha', 'kahan', 'rack', 'price', 'rate', 'qeemat', 'kitnay']);

async function productStock(c: Ctx, q: string, en: boolean) {
  const words = q.replace(/[?؟.,!]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length) return null;
  const term = words.slice(0, 3).join(' ');
  let rows = await c.db.office<Array<{ brand_name: string; strength: string | null; stock: number; sellable: number; nearest_expiry: string | null; rack_location: string | null; box_price: number | null; base_unit: string }>>('products', c.branchId, term);
  if (!rows.length && words.length > 1) rows = await c.db.office('products', c.branchId, words[0]!);
  if (!rows.length) return en ? `"${term}" is not in your products.` : `"${term}" aap ke products mein nahi mila.`;
  return rows.slice(0, 4).map((r) => {
    const name = label(r.brand_name, r.strength);
    const bits = [en ? `${num(r.sellable ?? r.stock)} ${r.base_unit} in stock` : `${num(r.sellable ?? r.stock)} ${r.base_unit} stock mein`];
    if (r.box_price) bits.push(`${en ? 'box' : 'dabba'} ${money(r.box_price)}`);
    if (r.nearest_expiry) bits.push(`${en ? 'nearest expiry' : 'expiry'} ${r.nearest_expiry}`);
    if (r.rack_location) bits.push(`rack ${r.rack_location}`);
    return `• ${name}: ${bits.join(' · ')}`;
  }).join('\n');
}

const label = (b: string, st: string | null) => (st && !b.toLowerCase().includes(st.toLowerCase()) ? `${b} ${st}` : b);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What Nuskha AI can answer without internet, for the "I did not understand" reply. */
export const OFFLINE_HELP_EN = 'Without internet I can answer: sale and profit (today, yesterday, week, month), best sellers, staff sales, '
  + 'what is running low, expiry, credit, cash in the drawer, regular customers, and the stock of any medicine (like "how much Panadol?").';

/** The answer from this shop's own data, or null when the question is not one of these. */
export async function localAnswer(c: Ctx, question: string): Promise<Answer | null> {
  const q = ` ${question.toLowerCase().trim()} `;
  const en = english(q);
  const go = async (t: Promise<string | Answer | null>, label?: string, page?: string): Promise<Answer | null> => {
    const r = await t;
    if (r === null) return null;
    if (typeof r !== 'string') return r;
    return label && page ? { text: r, link: { label, page } } : { text: r };
  };
  if (has(q, /[uo]dh?aa?r|credit|baqaya|baa?[qk]i paise|ادھار|بقایا|owes?\b|owing|outstanding|receivable|lena hai|dena hai|customers?\b.*\bba+[qk]i\b/)) return go(udhaar(c, en), en ? 'Send reminders' : 'Reminder bhejein', 'whatsapp');
  if (has(q, /expir|ایکسپائر|ختم ہونے کی تاریخ|zaaid|zaid/)) return go(expiry(c, q, en), en ? 'Open expiry' : 'Expiry kholein', 'expiry');
  if (has(q, /khatam|khtm|kam (ho|reh|re)|short|low stock|running low|running out|low on|reorder|order kar|mangwa|ختم|منگوا|kya mangana/)) return go(runningOut(c, en), en ? 'Make purchase order' : 'Order banayein', 'purchases');
  if (has(q, /salesman|salesmen|staff|cashier|kis ne|kisne|employee|ملازم/)) return go(staff(c, q, en), 'Staff report', 'reports');
  if (has(q, /zyada bik|ziada bik|zyada bika|best sell|top sell|sab se zyada|most sold|kam bik|least|slow mov|سب سے زیادہ/)) return go(topSellers(c, q, en));
  if (has(q, /galla|galle|drawer|cash kitn|kitna cash|cash in/)) return go(cash(c, en), 'Shifts', 'shifts');
  if (has(q, /regular|refill|monthly|har mahine/)) return go(regulars(c, en));
  if (has(q, /sale|sell|bikri|bechi|bika|profit|munafa|naf[ae]|bill|فروخت|منافع|سیل|کمائی|kamai|earning|revenue/)) return go(sales(c, q, en));
  if (has(q, /kitn[aie]|how much|how many|stock|bach[aie]|کتن/)) return go(productStock(c, q, en), en ? 'Open products' : 'Products kholein', 'products');
  return null;
}

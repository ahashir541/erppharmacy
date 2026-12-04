import { describe, expect, it } from 'vitest';
import { localAnswer } from './munshi-local.ts';

const db = {
  ownerCall: async (fn: string) => (fn === 'owner_dashboard'
    ? { periods: { today: { sales: 21400, bills: 1, gross_profit: 3210, change_bp: null }, week: { sales: 21400, bills: 1, change_bp: 1200 }, month: { sales: 21400, bills: 1, change_bp: null } },
        cash_in_open_drawers: 21400 } : null),
  ownerTable: async (_fn: string, _f: string, _t: string, group: string) => (group === 'product'
    ? [{ key: 'a', label: 'Risek 20mg Capsule', bills: 1, qty_base: 7, sales: 19500 }]
    : [{ key: 's', label: 'Ali Raza', bills: 3, qty_base: 9, sales: 50000 }]),
  office: async (name: string) => ({
    reorder_list: [{ name: 'Nexum 40mg', stock: 14, base_unit: 'tablet', supplier: null }],
    expiry: [{ brand_name: 'Brufen 400mg Tablet', strength: '400mg', batch_number: 'BR1', expiry_date: '2026-12-09', qty_base: 60, days_left: 5 }],
    udhaar_reminders: [{ name: 'Khan Family', balance: 450000, days: 40 }, { name: 'Ahmed Raza', balance: 520000, days: 40 }],
    products: [{ brand_name: 'Panadol 500mg Tablet', strength: '500mg', stock: 1590, sellable: 1590, nearest_expiry: null, rack_location: 'R1', box_price: 38000, base_unit: 'tablet' }],
    refills_due: [],
  } as Record<string, unknown>)[name] ?? [],
} as never;
const ask = async (q: string) => (await localAnswer({ db, branchId: 'b', today: '2026-12-04' }, q))?.text ?? null;

describe('Nuskha AI without internet', () => {
  it('understands Roman Urdu, answers in English', async () => expect(await ask('Aaj kitni sale aur kitna profit hua?')).toBe('Sale today: Rs 214 from 1 bill. Profit Rs 32.10.'));
  it('answers in English for an English question', async () => expect(await ask('how much did we sell today?')).toMatch(/^Sale today: Rs 214 from 1 bill\./));
  it('lists best sellers', async () => expect(await ask('Is hafte sab se zyada kya bika?')).toMatch(/Risek 20mg Capsule: Rs 195/));
  it('puts the biggest udhaar first', async () => expect(await ask('Sab se zyada udhaar kis par hai?')).toMatch(/1\. Ahmed Raza: Rs 5,200/));
  it('understands spoken credit questions', async () => {
    expect(await ask('Kidney customers ke odar baki hai Dene ke liye.')).toMatch(/Ahmed Raza/);
    expect(await ask('Which customers owe us money?')).toMatch(/Ahmed Raza/);
  });
  it('lists what runs out and what expires', async () => {
    expect(await ask('Kaunsi dawaiyan khatam hone wali hain?')).toMatch(/Nexum 40mg: 14 tablet left/);
    expect(await ask('Agle 30 din mein kya expire ho raha hai?')).toMatch(/Brufen 400mg Tablet · batch BR1/);
  });
  it('tells the stock of a medicine', async () => expect(await ask('Panadol kitna hai?')).toMatch(/Panadol 500mg Tablet: 1,590 tablet in stock/));
  it('staff sale', async () => expect(await ask('Kis salesman ne kitni sale ki?')).toMatch(/Ali Raza: Rs 500/));
  it('leaves other questions to the internet', async () => expect(await ask('mausam kaisa hai?')).toBeNull());
});

describe('the suggested questions', () => {
  for (const q of ['Sales and profit today', 'What is running low?', 'Who owes the most credit?', 'What expires in the next 30 days?', 'Best sellers this week']) {
    it(q, async () => expect(await ask(q)).not.toBeNull());
  }
});

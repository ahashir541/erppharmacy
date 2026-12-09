// Nuskha AI (premium): prescription reader, voice billing and Munshi.
//
// Who may call:
//   * Nuskha Local: { licence: <the PC's HQ-signed licence token> }. Checked with HQ's public key
//     (secret HQ_PUBLIC_KEY); the plan must have the 'nuskha_ai' feature.
//   * Nuskha Cloud: a signed-in user's Bearer token; public.ai_plan() says if the plan has it.
// Each pharmacy's monthly limit is counted in public.ai_take().
//
// The AI provider is a detail of this file only (secrets AI_API_KEY, AI_BASE_URL, model names);
// the app and the pharmacy only ever see "Nuskha AI".
import { serve, adminClient, callerClient, json } from '../_shared/http.ts';
import { AI, aiAllowed, Busy, chat, hear, licenceClaims, munshiChat, MUNSHI_SYSTEM, parseJson as parse } from '../_shared/ai.ts';

// ---- Who is calling, and may they? ----------------------------------------------------------
async function allowed(req: Request, body: { licence?: string; task?: string }): Promise<{ key: string; limit: number | null } | Response> {
  if (body.licence) {
    const claims = await licenceClaims(body.licence);
    const a = aiAllowed(claims);
    // Without Pro: voice billing has its own small monthly allowance ('voice_free', set per shop in HQ).
    const free = claims?.features?.voice_free;
    if (!a.ok && a.code === 'upgrade' && body.task === 'voice' && free?.enabled && claims) {
      return { key: `${claims.tenant_id}:voice_free`, limit: free.limit ?? 5 };
    }
    if (!a.ok) return json({ error: a.code === 'upgrade' && body.task === 'voice' ? 'Free voice billing is off for this shop. Get Nuskha Pro for voice billing.' : a.why, code: a.code }, a.code === 'licence' ? 401 : a.code === 'renew' ? 403 : 402);
    return { key: a.key, limit: a.limit };
  }
  const caller = callerClient(req);
  if (!caller) return json({ error: 'Sign in first' }, 401);
  const { data, error } = await caller.rpc('ai_plan');
  if (error || !data?.tenant_id) return json({ error: 'Sign in first' }, 401);
  if (!data.enabled) return json({ error: 'Nuskha AI is part of the Premium plan', code: 'upgrade' }, 402);
  return { key: data.tenant_id, limit: data.limit };
}

const RX_SYSTEM = `You are an expert Pakistani pharmacist reading a doctor's handwritten or printed prescription.
Read every medicine line. Pakistani prescriptions use brand names (Panadol, Augmentin, Risek, Brufen, Gravinate...), often
misspelt or abbreviated, with strengths (500mg, 625, 40mg), forms (tab, cap, syp, inj, drops, sachet) and dosing shorthand:
OD/1+0+0 = once daily, BD/1+0+1 = twice, TDS/TID/1+1+1 = three times, QID = four times, HS = at night, SOS/PRN = when needed,
AC = before meals, PC = after meals, "x 5d"/"5/7" = 5 days, "1/52" = 1 week. Urdu words may appear.
Use the pharmacy's own product list and learned spellings when they fit; never invent a medicine.
Return JSON: {"lines":[{"read":"exact text you saw","name":"brand as written or corrected","strength":"","form":"",
"dose":"plain-English dose e.g. 1 tablet twice a day after meals","days":number|null,"qty":number|null,
"confidence":0-1}],"doctor":"","patient":"","date":"","notes":"anything unclear"}.
qty = total units needed when dose and days are clear, else null. If a word is unreadable, keep it in read and set confidence below 0.5.`;

const VOICE_SYSTEM = `You turn what a Pakistani pharmacy counter person said (Urdu, Punjabi or English, often mixed) into bill lines.
Numbers: ek=1, do=2, teen=3, char=4, panch=5, chay=6, saat=7, aath=8, nau=9, das=10, adha=0.5. Units: patta/strip, dabba/box,
golia/tablet, bottle/shishi, tube, sachet. Use the pharmacy's product list when it fits.
Return JSON: {"lines":[{"name":"","strength":"","qty":number,"unit":"strip|box|tablet|bottle|tube|sachet|piece|"}],"customer":"","notes":""}.`;

const STOCK_SYSTEM = `You help a Pakistani pharmacy enter its medicines into its software from a photo.
The photo may show medicine boxes or strips, a supplier's (distributor's) bill or invoice, or a printed or handwritten stock list.
Read every medicine you can see. For a box or strip, read the printed text: brand, strength, form, company, pack (e.g. 10x10 = 10 tablets
per strip, 10 strips per box), MRP / retail price (Rs), batch (B.No / Lot) and expiry (Exp). For a bill or list, one line per row.
Never invent a medicine or a number; leave a field empty when it is not visible.
Return JSON: {"items":[{"name":"brand with form, e.g. Panadol 500mg Tablet","generic":"","strength":"","form":"tablet|capsule|syrup|injection|...",
"company":"","per_strip":number|null,"strips_per_box":number|null,"price":number|null,"price_per":"box|strip|unit|",
"qty":number|null,"qty_unit":"box|strip|tablet|bottle|piece|","batch":"","expiry":"YYYY-MM or as printed","cost":number|null}],"notes":""}.
price = the retail price as printed (MRP), cost = the trade price on a bill. qty only when a quantity is written.`;

serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const task = String(body.task ?? '');
  const who = await allowed(req, body);
  if (who instanceof Response) return who;
  if (task === 'ping') return json({ ok: true });
  if (!AI.key) return json({ error: 'Nuskha AI is not switched on yet' }, 503);
  if (!['rx', 'voice', 'munshi', 'stock'].includes(task)) return json({ error: 'Unknown task' }, 400);

  const { data: take, error: takeErr } = await adminClient().rpc('ai_take', { p_key: who.key, p_limit: who.limit, p_units: task === 'munshi' ? 3 : 1 });
  if (takeErr) return json({ error: 'Try again' }, 500);
  if (!take?.ok) return json({ error: who.key.endsWith(':voice_free')
    ? `This month's ${take?.limit} free voice bills are used. Get Nuskha Pro for more.`
    : `This month's Nuskha AI limit (${take?.limit}) is used up`, code: 'limit' }, 429);

  const products = Array.isArray(body.products) ? body.products.slice(0, 400).join('; ') : '';
  const hints = Array.isArray(body.hints) ? body.hints.slice(0, 120).map((h: { read: string; product: string }) => `${h.read} → ${h.product}`).join('; ') : '';
  const context = `Pharmacy products: ${products || '(not given)'}\nLearned spellings in this pharmacy: ${hints || '(none yet)'}`;

  try {
    if (task === 'rx') {
      const image = String(body.image ?? '');
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 6_000_000) return json({ error: 'Send a JPG or PNG photo under 4 MB' }, 400);
      const out = await chat(AI.vision, [
        { role: 'system', content: RX_SYSTEM },
        { role: 'user', content: [{ type: 'text', text: `${context}\nRead this prescription.` }, { type: 'image_url', image_url: { url: image } }] },
      ], true, 1500);
      return json({ result: parse(out) ?? { lines: [], notes: out.slice(0, 300) }, used: take.used, limit: take.limit });
    }
    if (task === 'stock') {
      const image = String(body.image ?? '');
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 6_000_000) return json({ error: 'Send a JPG or PNG photo under 4 MB' }, 400);
      const out = await chat(AI.vision, [
        { role: 'system', content: STOCK_SYSTEM },
        { role: 'user', content: [{ type: 'text', text: 'Read the medicines in this photo.' }, { type: 'image_url', image_url: { url: image } }] },
      ], true, 3000);
      return json({ result: parse(out) ?? { items: [], notes: out.slice(0, 300) }, used: take.used, limit: take.limit });
    }
    if (task === 'voice') {
      const audio = String(body.audio ?? '');
      const m = /^data:(audio\/[\w.+-]+)(?:;[^,]*)?;base64,(.*)$/.exec(audio);
      if (!m || audio.length > 4_000_000) return json({ error: 'Send a short voice clip' }, 400);
      const bytes = Uint8Array.from(atob(m[2]!), (c) => c.charCodeAt(0));
      const text = await hear(new Blob([bytes], { type: m[1] }), m[1]!.includes('webm') ? 'clip.webm' : 'clip.wav',
        'Pharmacy counter in Pakistan. Panadol, Augmentin, Brufen, Risek, ORS, patta, dabba, golia, shishi.');
      if (!text) return json({ result: { text: '', lines: [] }, used: take.used, limit: take.limit });
      const out = await chat(AI.text, [{ role: 'system', content: VOICE_SYSTEM }, { role: 'user', content: `${context}\nSaid: "${text}"` }], true, 600);
      return json({ result: { text, ...(parse(out) ?? { lines: [] }) }, used: take.used, limit: take.limit });
    }
    // munshi
    const q = String(body.question ?? '').slice(0, 1000);
    const data = JSON.stringify(body.data ?? {}).slice(0, 60_000);
    const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
      .map((h: { role: string; text: string }) => ({ role: h.role === 'munshi' ? 'assistant' : 'user', content: String(h.text).slice(0, 1500) }));
    const out = await munshiChat([{ role: 'system', content: `${MUNSHI_SYSTEM}\nDATA: ${data}` }, ...history, { role: 'user', content: q }], 700);
    return json({ result: { answer: out.trim() }, used: take.used, limit: take.limit });
  } catch (e) {
    return json({ error: e instanceof Busy ? e.message : 'Nuskha AI could not answer now. Try again.' }, e instanceof Busy ? 503 : 502);
  }
});

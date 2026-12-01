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

const BASE = (Deno.env.get('AI_BASE_URL') ?? 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
const KEY = Deno.env.get('AI_API_KEY') ?? '';
const VISION = Deno.env.get('AI_VISION_MODEL') ?? 'meta-llama/llama-4-scout-17b-16e-instruct';
const TEXT = Deno.env.get('AI_TEXT_MODEL') ?? 'llama-3.3-70b-versatile';
const STT = Deno.env.get('AI_STT_MODEL') ?? 'whisper-large-v3';

// ---- Who is calling, and may they? ----------------------------------------------------------
const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
async function licenceClaims(token: string) {
  try { return await readLicence(token); } catch { return null; }
}
async function readLicence(token: string) {
  const raw = Deno.env.get('HQ_PUBLIC_KEY');
  if (!raw) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const key = await crypto.subtle.importKey('raw', b64url(raw), { name: 'Ed25519' }, false, ['verify']);
  if (!(await crypto.subtle.verify('Ed25519', key, b64url(sig), new TextEncoder().encode(body)))) return null;
  return JSON.parse(new TextDecoder().decode(b64url(body))) as {
    kind: string; tenant_id: string; status: string; valid_until: string; features: Record<string, { enabled: boolean; limit: number | null }>;
  };
}

async function allowed(req: Request, body: { licence?: string }): Promise<{ key: string; limit: number | null } | Response> {
  if (body.licence) {
    const c = await licenceClaims(body.licence);
    if (!c || c.kind !== 'pharmacy') return json({ error: 'Licence not recognised' }, 401);
    if (new Date(c.valid_until).getTime() < Date.now() || ['suspended', 'cancelled'].includes(c.status)) {
      return json({ error: 'Your Nuskha licence needs renewing' }, 403);
    }
    const f = c.features?.nuskha_ai;
    if (!f?.enabled) return json({ error: 'Nuskha AI is part of the Premium plan', code: 'upgrade' }, 402);
    return { key: c.tenant_id, limit: f.limit };
  }
  const caller = callerClient(req);
  if (!caller) return json({ error: 'Sign in first' }, 401);
  const { data, error } = await caller.rpc('ai_plan');
  if (error || !data?.tenant_id) return json({ error: 'Sign in first' }, 401);
  if (!data.enabled) return json({ error: 'Nuskha AI is part of the Premium plan', code: 'upgrade' }, 402);
  return { key: data.tenant_id, limit: data.limit };
}

// ---- The model ---------------------------------------------------------------------------
async function chat(model: string, messages: unknown[], jsonOut: boolean, maxTokens = 1200) {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature: 0.1, max_tokens: maxTokens, ...(jsonOut ? { response_format: { type: 'json_object' } } : {}) }),
  });
  if (res.status === 429) throw new Busy();
  if (!res.ok) throw new Error(`AI answered ${res.status}`);
  const out = await res.json();
  return String(out.choices?.[0]?.message?.content ?? '');
}
class Busy extends Error { constructor() { super('Nuskha AI is busy right now. Try again in a minute.'); } }
const parse = (s: string) => { try { return JSON.parse(s.replace(/^```(json)?|```$/g, '').trim()); } catch { return null; } };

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

const MUNSHI_SYSTEM = `You are Munshi, the friendly business assistant inside Nuskha, a pharmacy software in Pakistan.
Answer the owner's question only from the DATA given (today's dashboard, sales, stock, expiry, udhaar, suppliers, regular customers).
Reply in the language the owner used (Roman Urdu, Urdu or English), short and clear, with exact numbers and Rs amounts.
If the data does not have the answer, say so and say which Nuskha page shows it. Never give medical advice; for that, say
"pharmacist se poochhein". Never mention any AI company, model or provider; you are just Munshi from Nuskha.`;

serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const task = String(body.task ?? '');
  const who = await allowed(req, body);
  if (who instanceof Response) return who;
  if (task === 'ping') return json({ ok: true });
  if (!KEY) return json({ error: 'Nuskha AI is not switched on yet' }, 503);
  if (!['rx', 'voice', 'munshi'].includes(task)) return json({ error: 'Unknown task' }, 400);

  const { data: take, error: takeErr } = await adminClient().rpc('ai_take', { p_key: who.key, p_limit: who.limit, p_units: task === 'munshi' ? 3 : 1 });
  if (takeErr) return json({ error: 'Try again' }, 500);
  if (!take?.ok) return json({ error: `This month's Nuskha AI limit (${take?.limit}) is used up`, code: 'limit' }, 429);

  const products = Array.isArray(body.products) ? body.products.slice(0, 400).join('; ') : '';
  const hints = Array.isArray(body.hints) ? body.hints.slice(0, 120).map((h: { read: string; product: string }) => `${h.read} → ${h.product}`).join('; ') : '';
  const context = `Pharmacy products: ${products || '(not given)'}\nLearned spellings in this pharmacy: ${hints || '(none yet)'}`;

  try {
    if (task === 'rx') {
      const image = String(body.image ?? '');
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 6_000_000) return json({ error: 'Send a JPG or PNG photo under 4 MB' }, 400);
      const out = await chat(VISION, [
        { role: 'system', content: RX_SYSTEM },
        { role: 'user', content: [{ type: 'text', text: `${context}\nRead this prescription.` }, { type: 'image_url', image_url: { url: image } }] },
      ], true, 1500);
      return json({ result: parse(out) ?? { lines: [], notes: out.slice(0, 300) }, used: take.used, limit: take.limit });
    }
    if (task === 'voice') {
      const audio = String(body.audio ?? '');
      const m = /^data:(audio\/[\w.+-]+)(?:;[^,]*)?;base64,(.*)$/.exec(audio);
      if (!m || audio.length > 4_000_000) return json({ error: 'Send a short voice clip' }, 400);
      const bytes = Uint8Array.from(atob(m[2]!), (c) => c.charCodeAt(0));
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: m[1] }), m[1]!.includes('webm') ? 'clip.webm' : 'clip.wav');
      form.append('model', STT);
      form.append('temperature', '0');
      form.append('prompt', 'Pharmacy counter in Pakistan. Panadol, Augmentin, Brufen, Risek, ORS, patta, dabba, golia, shishi.');
      const sres = await fetch(`${BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: form });
      if (sres.status === 429) throw new Busy();
      if (!sres.ok) throw new Error(`Speech answered ${sres.status}`);
      const text = String((await sres.json()).text ?? '').trim();
      if (!text) return json({ result: { text: '', lines: [] }, used: take.used, limit: take.limit });
      const out = await chat(TEXT, [{ role: 'system', content: VOICE_SYSTEM }, { role: 'user', content: `${context}\nSaid: "${text}"` }], true, 600);
      return json({ result: { text, ...(parse(out) ?? { lines: [] }) }, used: take.used, limit: take.limit });
    }
    // munshi
    const q = String(body.question ?? '').slice(0, 1000);
    const data = JSON.stringify(body.data ?? {}).slice(0, 60_000);
    const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
      .map((h: { role: string; text: string }) => ({ role: h.role === 'munshi' ? 'assistant' : 'user', content: String(h.text).slice(0, 1500) }));
    const out = await chat(TEXT, [{ role: 'system', content: `${MUNSHI_SYSTEM}\nDATA: ${data}` }, ...history, { role: 'user', content: q }], false, 700);
    return json({ result: { answer: out.trim() }, used: take.used, limit: take.limit });
  } catch (e) {
    return json({ error: e instanceof Busy ? e.message : 'Nuskha AI could not answer now. Try again.' }, e instanceof Busy ? 503 : 502);
  }
});

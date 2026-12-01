// Munshi on the owner's WhatsApp (WhatsApp Business Platform, Meta's Cloud API webhook).
//
// The owner writes to Nuskha's WhatsApp number. Replies to messages the owner sends are free on
// Meta's side (customer-service window). Commands:
//   LINK <view code>  → ties this number to the pharmacy (view code: Nuskha → Settings → Owner's laptop)
//   STOP              → unties it
//   anything else     → a question for Munshi, answered from the shop's latest live copy
// Nuskha AI must be in the pharmacy's plan (checked from the HQ-signed licence in the live copy).
//
// Secrets: WA_VERIFY_TOKEN (webhook check), WA_APP_SECRET (Meta app secret: signature check),
//          WA_TOKEN (permanent access token), WA_PHONE_ID (the business number's phone-number id),
//          plus the AI secrets of _shared/ai.ts. Deploy with --no-verify-jwt (Meta sends no JWT).
import { adminClient } from '../_shared/http.ts';
import { AI, aiAllowed, Busy, chat, licenceClaims, MUNSHI_SYSTEM, munshiDataFromParts } from '../_shared/ai.ts';

const GRAPH = `https://graph.facebook.com/${Deno.env.get('WA_GRAPH_VERSION') ?? 'v21.0'}`;
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const HELP = `Assalam-o-Alaikum! Main Munshi hoon, Nuskha ka.
Apni pharmacy jodne ke liye: Nuskha → Settings → Owner's laptop se view code lein, phir yahan likhein:
LINK NSK-XXXX-XXXX-XXXX-XXXX

Phir kuch bhi poochhein, jaise "aaj kitna profit hua?" ya "kaunsi dawaiyan khatam hone wali hain?"
Band karne ke liye: STOP`;

async function validSignature(raw: string, header: string | null) {
  const secret = Deno.env.get('WA_APP_SECRET');
  if (!secret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const given = header.slice(7);
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

async function reply(to: string, body: string) {
  const res = await fetch(`${GRAPH}/${Deno.env.get('WA_PHONE_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('WA_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: body.slice(0, 4000), preview_url: false } }),
  });
  if (!res.ok) console.error('WhatsApp send failed', res.status, (await res.text()).slice(0, 200));
}

const ago = (iso: string | null | undefined) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 3 ? '' : m < 120 ? `\n\n(Dukaan ka aakhri update: ${m} minute pehle)` : `\n\n(Dukaan ka aakhri update: ${Math.round(m / 60)} ghante pehle. Dukaan ka PC band hai ya internet nahi.)`;
};

/** One incoming WhatsApp message from an owner. */
export async function handle(from: string, text: string): Promise<string> {
  const db = adminClient();
  const t = text.trim();
  if (/^(hi|hello|salam|assalam|help|madad|menu)\b/i.test(t) && t.length < 20) {
    const { data } = await db.rpc('wa_mirror', { p_phone: from });
    if (!data) return HELP;
  }
  const link = /^(link|jodo|connect)\s+(NSK[-\s]?[A-Z0-9-\s]{16,})$/i.exec(t);
  if (link) {
    const code = link[2]!.toUpperCase().replace(/\s+/g, '-').replace(/-+/g, '-');
    const { data } = await db.rpc('wa_link', { p_phone: from, p_view_code: code });
    return data?.ok ? `Jud gaya ✅ ${data.pharmacy ?? 'Aap ki pharmacy'}\nAb kuch bhi poochhein, jaise "aaj kitna profit hua?"`
      : 'Ye view code nahi mila. Nuskha → Settings → Owner\'s laptop mein "Turn on" karke wahan ka code likhein.';
  }
  if (/^(stop|unlink|band)$/i.test(t)) {
    await db.rpc('wa_unlink', { p_phone: from });
    return 'Theek hai, Munshi is number se hata diya gaya. Dobara jodne ke liye: LINK <view code>';
  }
  const { data: mirror } = await db.rpc('wa_mirror', { p_phone: from });
  if (!mirror) return HELP;
  const allowed = aiAllowed(await licenceClaims(mirror.meta?.licence));
  if (!allowed.ok) {
    return allowed.code === 'upgrade' ? 'Munshi se WhatsApp par baat Nuskha Premium plan mein hai. Upgrade ke liye Nuskha se rabta karein.'
      : allowed.code === 'renew' ? 'Aap ka Nuskha licence renew karna hai. Nuskha → Settings → Nuskha licence dekhein.'
      : 'Dukaan ke Nuskha mein licence key daalein (Settings → Nuskha licence), phir dobara poochhein.';
  }
  if (!AI.key) return 'Munshi abhi chalu nahi hua. Thori der baad koshish karein.';
  const { data: take } = await db.rpc('ai_take', { p_key: allowed.key, p_limit: allowed.limit, p_units: 3 });
  if (!take?.ok) return `Is mahine ki Nuskha AI ki had (${take?.limit}) poori ho gayi. Agle mahine phir chalega, ya Nuskha se extra pack lein.`;
  const data = JSON.stringify({ pharmacy: mirror.meta?.pharmacy, branch: mirror.meta?.branch, ...munshiDataFromParts(mirror.parts, mirror.meta?.today) }).slice(0, 60_000);
  try {
    const answer = await chat(AI.text, [{ role: 'system', content: `${MUNSHI_SYSTEM}\nThis is a WhatsApp chat: keep it short, plain text, no tables.\nDATA: ${data}` },
                                        { role: 'user', content: t.slice(0, 1000) }], false, 600);
    return answer.trim() + ago(mirror.pushed_at);
  } catch (e) {
    return e instanceof Busy ? 'Munshi abhi masroof hai, ek minute baad poochhein.' : 'Munshi abhi jawab nahi de saka. Dobara koshish karein.';
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  // Meta checks the webhook once when it is set up.
  if (req.method === 'GET') {
    if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === Deno.env.get('WA_VERIFY_TOKEN')) {
      return new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 });
    }
    return new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get('x-hub-signature-256')))) return new Response('Bad signature', { status: 401 });
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response('ok'); }
  // Test mode (only with the verify token): answer in the response instead of sending on WhatsApp.
  const test = !!Deno.env.get('WA_VERIFY_TOKEN') && req.headers.get('x-nuskha-test') === Deno.env.get('WA_VERIFY_TOKEN');
  const answers: Array<{ to: string; text: string }> = [];
  const jobs: Promise<unknown>[] = [];
  for (const entry of body.entry ?? []) for (const change of entry.changes ?? []) {
    for (const m of change.value?.messages ?? []) {
      if (!m?.from) continue;
      const text = m.type === 'text' ? String(m.text?.body ?? '') : '';
      jobs.push((text ? handle(m.from, text) : Promise.resolve('Abhi Munshi sirf likhe hue sawal samajhta hai. Apna sawal likh kar bhejein.'))
        .then((answer) => (test ? answers.push({ to: m.from, text: answer }) : reply(m.from, answer))).catch((e) => console.error('munshi', e)));
    }
  }
  // Answer Meta at once; the reply goes out when Munshi is done.
  if (test) { await Promise.all(jobs); return new Response(JSON.stringify(answers), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
  const all = Promise.all(jobs);
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(all); else await all;
  return new Response('ok', { status: 200 });
});

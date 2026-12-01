// Nuskha AI pieces shared by nuskha-ai (the apps) and munshi-whatsapp (the owner's WhatsApp).
// The AI provider is a detail of this file only (secrets AI_API_KEY, AI_BASE_URL, model names);
// pharmacies only ever see "Nuskha AI" / "Munshi".

export const AI = {
  base: (Deno.env.get('AI_BASE_URL') ?? 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
  key: Deno.env.get('AI_API_KEY') ?? '',
  vision: Deno.env.get('AI_VISION_MODEL') ?? 'meta-llama/llama-4-scout-17b-16e-instruct',
  // Text (Munshi, voice bills): OpenAI's open-weight gpt-oss-120b (free tier on the same provider).
  text: Deno.env.get('AI_TEXT_MODEL') ?? 'openai/gpt-oss-120b',
  // Used only if the main text model is down.
  backup: Deno.env.get('AI_BACKUP_MODEL') ?? 'llama-3.3-70b-versatile',
  stt: Deno.env.get('AI_STT_MODEL') ?? 'whisper-large-v3', // OpenAI Whisper
};

export class Busy extends Error { constructor() { super('Nuskha AI is busy right now. Try again in a minute.'); } }

export async function chat(model: string, messages: unknown[], jsonOut: boolean, maxTokens = 1200): Promise<string> {
  if (model === AI.text && AI.backup && AI.backup !== AI.text) {
    try {
      const out = await call(model, messages, jsonOut, maxTokens);
      if (out.trim()) return out;
    } catch (e) { if (e instanceof Busy) throw e; console.error('text model failed, using backup', String(e)); }
    return call(AI.backup, messages, jsonOut, maxTokens);
  }
  return call(model, messages, jsonOut, maxTokens);
}

async function call(model: string, messages: unknown[], jsonOut: boolean, maxTokens: number): Promise<string> {
  const res = await fetch(`${AI.base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${AI.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature: 0.1, max_tokens: maxTokens, ...(jsonOut ? { response_format: { type: 'json_object' } } : {}),
      // gpt-oss thinks before answering: keep the thinking short and out of the reply.
      ...(model.includes('gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false, max_tokens: maxTokens + 1500 } : {}) }),
  });
  if (res.status === 429) throw new Busy();
  if (!res.ok) throw new Error(`AI answered ${res.status}`);
  const out = await res.json();
  return String(out.choices?.[0]?.message?.content ?? '');
}

/** Munshi's answer (text model, backup if it is down). */
export const munshiChat = (messages: unknown[], maxTokens: number) => chat(AI.text, messages, false, maxTokens);

export const parseJson = (s: string) => { try { return JSON.parse(s.replace(/^```(json)?|```$/g, '').trim()); } catch { return null; } };

export const MUNSHI_SYSTEM = `You are Munshi, the friendly business assistant inside Nuskha, a pharmacy software in Pakistan.
Answer the owner's question only from the DATA given (today's dashboard, sales, stock, expiry, udhaar, suppliers, regular customers).
Reply in the language the owner used (Roman Urdu, Urdu or English), short and clear, with exact numbers and Rs amounts.
If the data does not have the answer, say so and say which Nuskha page shows it. Never give medical advice; for that, say
"pharmacist se poochhein". Never mention any AI company, model or provider; you are just Munshi from Nuskha.`;

// ---- HQ-signed licences (Nuskha Local) ----
const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
export interface Licence { kind: string; tenant_id: string; status: string; valid_until: string; pharmacy?: string;
  features: Record<string, { enabled: boolean; limit: number | null }> }

export async function licenceClaims(token: string | null | undefined): Promise<Licence | null> {
  if (!token) return null;
  try {
    const raw = Deno.env.get('HQ_PUBLIC_KEY');
    if (!raw) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const key = await crypto.subtle.importKey('raw', b64url(raw), { name: 'Ed25519' }, false, ['verify']);
    if (!(await crypto.subtle.verify('Ed25519', key, b64url(sig), new TextEncoder().encode(body)))) return null;
    return JSON.parse(new TextDecoder().decode(b64url(body))) as Licence;
  } catch { return null; }
}

/** Is Nuskha AI on for this licence? Returns the monthly limit, or a reason in plain words. */
export function aiAllowed(c: Licence | null): { ok: true; key: string; limit: number | null } | { ok: false; why: string; code: string } {
  if (!c || c.kind !== 'pharmacy') return { ok: false, why: 'Licence not recognised', code: 'licence' };
  if (new Date(c.valid_until).getTime() < Date.now() || ['suspended', 'cancelled'].includes(c.status)) {
    return { ok: false, why: 'Your Nuskha licence needs renewing', code: 'renew' };
  }
  const f = c.features?.nuskha_ai;
  if (!f?.enabled) return { ok: false, why: 'Nuskha AI is part of the Premium plan', code: 'upgrade' };
  return { ok: true, key: c.tenant_id, limit: f.limit };
}

/** The owner's numbers for Munshi, kept small: big lists are cut, product lists left out. */
export function munshiDataFromParts(parts: Record<string, unknown>, today?: string) {
  const out: Record<string, unknown> = { today };
  for (const [k, v] of Object.entries(parts ?? {})) {
    if (k === 'office_products' || k === 'office_movements') continue;
    out[k.replace(/^office_/, '')] = Array.isArray(v) ? v.slice(0, k === 'office_invoices' ? 150 : 80) : v;
  }
  return out;
}

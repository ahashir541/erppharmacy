// Nuskha HQ: the platform owner's own server. It keeps the list of pharmacies (customers), their
// plans, licence keys, invoices and payments, and answers each pharmacy's daily check-in with a
// licence signed by HQ's private key. The console (your screens) is served from here too.
// Start: node medflow-hq.mjs   options: --data <folder> --port <n> (default 5299)
// The signing key is created on first start in <install>/hq-keys; keep that folder private and
// backed up: a new key means every pharmacy needs an update before its licence can renew.
import { sendMail, type MailAccount } from './mail.ts';
import type { PGlite } from '@electric-sql/pglite';
import { exportPublicKey, signClaims } from '@medflow/core';
import { createHash, createPublicKey, randomBytes, randomUUID, scryptSync, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupNow, scheduleBackups } from './backup.ts';
import { ApiError, asPrincipal, callFunction, openDatabase, type Claims } from './db.ts';
import { claimPort, clientAddress, isLocal, readJson, send, serveStatic } from './http.ts';

declare const __HQ_VERSION__: string | undefined;
const VERSION = typeof __HQ_VERSION__ === 'string' ? __HQ_VERSION__ : 'dev'; // set by build-hq.mjs from apps/hq/package.json
const here = path.dirname(fileURLToPath(import.meta.url));
const home = path.basename(here) === 'dist' ? path.dirname(here) : here;
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? null : null; };
const abs = (p: string) => (path.isAbsolute(p) ? p : path.resolve(home, p));
const cfg = {
  port: Number(arg('port') ?? 5299),
  data: abs(arg('data') ?? 'hq-data'),
  keys: abs(arg('keys') ?? 'hq-keys'),
  backups: abs(arg('backups') ?? 'hq-backups'),
  releases: abs(arg('releases') ?? 'hq-releases'),
  public: abs(arg('public') ?? 'hq-public'),
  sql: abs(arg('sql') ?? 'sql'),
  logs: abs('logs'),
};
fs.mkdirSync(cfg.logs, { recursive: true });
function log(s: string) {
  const line = `${new Date().toISOString()} ${s}`;
  console.log(line);
  try { fs.appendFileSync(path.join(cfg.logs, 'nuskha-hq.log'), `${line}\n`); } catch { /* keep running */ }
}

// ---- Sign in with Google: check Google's signed ID token here, on HQ (never trust the browser) ----
let googleKeys: { at: number; keys: Array<{ kid: string } & Record<string, unknown>> } | null = null;
async function verifyGoogleToken(idToken: string, clientId: string): Promise<{ email: string; name: string | null }> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new ApiError('Google sign-in failed. Try again.', 403);
  const header = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString()) as { kid?: string; alg?: string };
  const p = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()) as Record<string, unknown>;
  if (header.alg !== 'RS256' || !header.kid) throw new ApiError('Google sign-in failed. Try again.', 403);
  if (!googleKeys || Date.now() - googleKeys.at > 3600_000 || !googleKeys.keys.some((k) => k.kid === header.kid)) {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
    if (!r.ok) throw new ApiError('Nuskha HQ could not reach Google. Check the internet and try again.', 503);
    googleKeys = { at: Date.now(), keys: ((await r.json()) as { keys: Array<{ kid: string }> }).keys };
  }
  const jwk = googleKeys.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new ApiError('Google sign-in failed. Try again.', 403);
  const good = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk as never, format: 'jwk' }), Buffer.from(parts[2]!, 'base64url'));
  const now = Date.now() / 1000;
  if (!good || p.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(String(p.iss))
      || typeof p.exp !== 'number' || p.exp < now - 60 || p.email_verified !== true || typeof p.email !== 'string') {
    throw new ApiError('Google sign-in could not be confirmed. Try again.', 403);
  }
  return { email: p.email.toLowerCase(), name: typeof p.name === 'string' ? p.name : null };
}
const GOOGLE_CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

async function signingKey(): Promise<{ privateKey: CryptoKey; publicRaw: string }> {
  const file = path.join(cfg.keys, 'signing-key.json');
  if (fs.existsSync(file)) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { pkcs8: string; public: string };
    const privateKey = await crypto.subtle.importKey('pkcs8', Buffer.from(j.pkcs8, 'base64'), { name: 'Ed25519' }, false, ['sign']);
    return { privateKey, publicRaw: j.public };
  }
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const publicRaw = await exportPublicKey(pair.publicKey);
  fs.mkdirSync(cfg.keys, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pkcs8, public: publicRaw, created_at: new Date().toISOString() }, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(cfg.keys, 'public-key.txt'), `${publicRaw}\n`);
  // A second copy with the backups, so copying the backups folder somewhere safe also saves the key.
  fs.mkdirSync(cfg.backups, { recursive: true });
  fs.copyFileSync(file, path.join(cfg.backups, 'HQ-SIGNING-KEY-keep-secret.json'));
  log(`New HQ signing key created in ${cfg.keys} (keep it private and backed up)`);
  return { privateKey: await crypto.subtle.importKey('pkcs8', Buffer.from(pkcs8, 'base64'), { name: 'Ed25519' }, false, ['sign']), publicRaw };
}

const hashPassword = (pw: string, salt = randomBytes(16)) => `scrypt$${salt.toString('base64')}$${scryptSync(pw, salt, 32).toString('base64')}`;
function checkPassword(pw: string, stored: string) {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const a = scryptSync(pw, Buffer.from(salt, 'base64'), 32);
  const b = Buffer.from(hash, 'base64');
  return a.length === b.length && timingSafeEqual(a, b);
}

const SERVICE: Claims = { role: 'service_role' };

/** As the service role (check-ins and payments by licence key): set local role service_role. */
async function asService<T>(db: PGlite, fn: (tx: Parameters<Parameters<typeof asPrincipal>[2]>[0]) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(SERVICE)]);
      await tx.exec('set local role service_role');
      return fn(tx);
    });
  } catch (err) {
    const e = err as { message?: string; code?: string; hint?: string };
    throw new ApiError(e.message ?? String(err), e.code === '42501' ? 403 : 400, e.code ?? '', e.hint ?? null);
  }
}

async function main() {
  log(`Nuskha HQ ${VERSION} starting · data ${cfg.data}`);
  const { server, ready } = await claimPort(cfg.port, 'Nuskha HQ is starting, one moment…', log);
  const db = await openDatabase(cfg.data, cfg.sql, log);
  await db.exec(`create table if not exists medflow_local.hq_passwords (admin_id uuid primary key, email text not null unique, hash text not null)`);
  await db.exec(`create table if not exists medflow_local.hq_settings (key text primary key, value text not null)`);
  // Problems from the pharmacies' Nuskha (screen errors, server errors, slow screens). One row per
  // pharmacy and message; repeats only count up.
  await db.exec(`create table if not exists medflow_local.hq_problems (
    id bigserial primary key, tenant_id uuid not null, pharmacy text, version text, machine text, kind text not null, message text not null,
    stack text, page text, count int not null default 1, first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),
    status text not null default 'open', emailed_at timestamptz, email_error text)`);
  await db.exec('create index if not exists hq_problems_open on medflow_local.hq_problems (tenant_id, kind, message) where status = \'open\'');
  // The Gmail account that sends the alerts: kept with the HQ keys (not in the database or its backups).
  const mailFile = path.join(cfg.keys, 'mail.json');
  const mailAccount = (): (MailAccount & { to: string }) | null => {
    try { const j = JSON.parse(fs.readFileSync(mailFile, 'utf8')) as MailAccount & { to: string }; return j.user && j.password && j.to ? j : null; } catch { return null; }
  };
  const sentTimes: number[] = [];
  const alert = async (id: string, subject: string, text: string) => {
    const acc = mailAccount();
    if (!acc) return;
    const hour = Date.now() - 3600_000;
    while (sentTimes.length && sentTimes[0]! < hour) sentTimes.shift();
    if (sentTimes.length >= 20) return;   // a storm of errors: at most 20 emails an hour (all are still listed in HQ)
    sentTimes.push(Date.now());
    try {
      await sendMail(acc, acc.to, subject, text);
      await db.query('update medflow_local.hq_problems set emailed_at = now(), email_error = null where id = $1', [id]);
    } catch (e) {
      log(`Alert email failed: ${(e as Error).message}`);
      await db.query('update medflow_local.hq_problems set email_error = $2 where id = $1', [id, (e as Error).message.slice(0, 300)]);
    }
  };
  const reportsFrom = new Map<string, { n: number; until: number }>();
  const getSetting = async (k: string) => (await db.query<{ value: string }>('select value from medflow_local.hq_settings where key = $1', [k])).rows[0]?.value ?? null;
  const putSetting = async (k: string, v: string | null) => {
    if (v === null) await db.query('delete from medflow_local.hq_settings where key = $1', [k]);
    else await db.query('insert into medflow_local.hq_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [k, v]);
  };
  const key = await signingKey();
  log(`HQ public key (built into Nuskha Local): ${key.publicRaw}`);

  // Billing and the lifecycle (trials end, invoices fall due, grace, read-only at closing time).
  const tick = async () => {
    try {
      const r = await db.query<{ n: number; t: unknown }>('select public.platform_run_billing() n, public.platform_tick() t');
      const t = r.rows[0]?.t as { status_changes?: number } | undefined;
      if (r.rows[0]?.n || t?.status_changes) log(`Billing: ${r.rows[0]?.n} invoices, ${t?.status_changes ?? 0} status changes`);
    } catch (e) { log(`Billing run failed: ${(e as Error).message}`); }
  };
  setTimeout(() => void tick(), 5_000);
  setInterval(() => void tick(), 15 * 60_000);
  scheduleBackups(() => backupNow(db, cfg.backups, null, 30, log), cfg.backups, 2, log);

  const sessions = new Map<string, { auth: string; until: number }>();
  const failures = new Map<string, { n: number; until: number }>();
  const hasAdmin = async () => ((await db.query<{ n: number }>('select count(*)::int n from medflow_local.hq_passwords')).rows[0]?.n ?? 0) > 0;

  const api = async (req: http.IncomingMessage, res: http.ServerResponse, route: string) => {
    if (route === 'status' && req.method === 'GET') {
      return send(res, 200, { app: 'medflow-hq', version: VERSION, has_admin: await hasAdmin(), this_pc: isLocal(req), public_key: key.publicRaw,
        google_client_id: await getSetting('google_client_id'), password_from_internet: (await getSetting('password_only_this_pc')) !== 'true' });
    }
    // ---- A pharmacy downloads an update (its licence key proves it is a customer) ----
    if (route.startsWith('download/') && req.method === 'GET') {
      const file = route.slice('download/'.length);
      if (!/^(medflow|nuskha)-local-[0-9a-z.-]+\.tar\.gz$/.test(file)) throw new ApiError('Not found', 404);
      const key = String(req.headers['x-licence-key'] ?? '');
      const ok = (await db.query<{ t: string | null }>('select app.licence_key_tenant($1) t', [key])).rows[0]?.t;
      if (!ok) throw new ApiError('A valid licence key is required', 403);
      const full = path.join(cfg.releases, file);
      if (!fs.existsSync(full)) throw new ApiError('Not found', 404);
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': String(fs.statSync(full).size) });
      fs.createReadStream(full).pipe(res);
      return;
    }
    // ---- A shop asks every minute: is an update required right now? (tiny answer) ----
    if (route === 'update-now' && req.method === 'GET') {
      const k = String(req.headers['x-licence-key'] ?? '');
      const tid = (await db.query<{ t: string | null }>('select app.licence_key_tenant($1) t', [k])).rows[0]?.t;
      if (!tid) throw new ApiError('A valid licence key is required', 403);
      const v = (await db.query<{ v: string | null }>(`select app.required_version($1, 'local') v`, [tid])).rows[0]?.v ?? null;
      return send(res, 200, { required: v });
    }
    // ---- You upload a new Nuskha Local version; HQ signs it ----
    if (route === 'admin/release' && req.method === 'POST') {
      const s = sessions.get((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
      if (!s || s.until < Date.now()) throw new ApiError('Sign in to Nuskha HQ', 401);
      const version = String(req.headers['x-medflow-version'] ?? '');
      const channel = String(req.headers['x-medflow-channel'] ?? 'stable');
      const notes = decodeURIComponent(String(req.headers['x-medflow-notes'] ?? ''));
      if (!/^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$/.test(version)) throw new ApiError('Version must look like 1.2.3');
      if (!['internal', 'beta', 'stable'].includes(channel)) throw new ApiError('Unknown channel');
      fs.mkdirSync(cfg.releases, { recursive: true });
      const file = `nuskha-local-${version}.tar.gz`;
      const tmp = path.join(cfg.releases, `${file}.part`);
      const hash = createHash('sha256');
      let size = 0;
      const out = fs.createWriteStream(tmp);
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 400 * 1048576) { out.destroy(); fs.rmSync(tmp, { force: true }); throw new ApiError('The file is too big (400 MB at most)', 413); }
        hash.update(c as Buffer);
        if (!out.write(c)) await new Promise<void>((r) => out.once('drain', () => r()));
      }
      await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
      const head = Buffer.alloc(2);
      const fd = fs.openSync(tmp, 'r'); fs.readSync(fd, head, 0, 2, 0); fs.closeSync(fd);
      if (size < 1024 || head[0] !== 0x1f || head[1] !== 0x8b) { fs.rmSync(tmp, { force: true }); throw new ApiError('Upload the nuskha-local-x.y.z.tar.gz file made by the build'); }
      fs.renameSync(tmp, path.join(cfg.releases, file));
      const sha256 = hash.digest('hex');
      const signature = await signClaims({ kind: 'release', app: 'local', version, sha256, size_bytes: size }, key.privateKey);
      const claims = { sub: s.auth, role: 'authenticated', aal: 'aal2' };
      const id = await asPrincipal(db, claims, (tx) => callFunction(tx, 'platform_publish_release',
        [{ app: 'local', version, channel, notes, artifact_url: `/hq/download/${file}`, signature, sha256, size_bytes: size }], false));
      log(`Release ${version} (${channel}) published, ${(size / 1048576).toFixed(1)} MB`);
      return send(res, 200, { id, version, sha256, size_bytes: size });
    }
    if (req.method !== 'POST') throw new ApiError('Not found', 404);
    const body = await readJson(req);

    // ---- A pharmacy's Nuskha Local, by licence key ----
    if (route === 'checkin') {
      const claims = await asService(db, (tx) => callFunction(tx, 'hq_checkin', [String(body.key ?? ''), body.install_id ?? null, body.info ?? {}], false));
      const token = await signClaims(claims as object, key.privateKey);
      // Keep the pharmacy's backup key (escrow), so you can help them open a backup on a new PC.
      const bk = typeof body.backup_key === 'string' && /^MFBK-[0-9A-F]{8}(-[0-9A-F]{8}){7}$/.test(body.backup_key) ? body.backup_key : null;
      if (bk && typeof body.install_id === 'string') {
        await db.query('update local_installs set backup_key = $1 where id = $2 and backup_key is distinct from $1', [bk, body.install_id]).catch(() => {});
      }
      return send(res, 200, { token });
    }
    if (route === 'report') {
      const tid = (await db.query<{ t: string | null }>('select app.licence_key_tenant($1) t', [String(body.key ?? '')])).rows[0]?.t;
      if (!tid) throw new ApiError('A valid licence key is required', 403);
      const lim = reportsFrom.get(tid);
      if (lim && lim.until > Date.now() && lim.n >= 60) return send(res, 200, { ok: true, limited: true });
      reportsFrom.set(tid, lim && lim.until > Date.now() ? { n: lim.n + 1, until: lim.until } : { n: 1, until: Date.now() + 3600_000 });
      const t = (v: unknown, n: number) => String(v ?? '').slice(0, n);
      const kind = t(body.kind, 40) || 'error', message = t(body.message, 500) || '(no message)';
      const name = (await db.query<{ name: string }>('select name from tenants where id = $1', [tid])).rows[0]?.name ?? t(body.pharmacy, 120);
      const hit = (await db.query<{ id: string }>(`update medflow_local.hq_problems set count = count + 1, last_seen = now(), version = $4, machine = $5
        where tenant_id = $1 and kind = $2 and message = $3 and status = 'open' returning id::text`, [tid, kind, message, t(body.version, 20), t(body.machine, 80)])).rows[0];
      if (hit) return send(res, 200, { ok: true });
      const id = (await db.query<{ id: string }>(`insert into medflow_local.hq_problems (tenant_id, pharmacy, version, machine, kind, message, stack, page)
        values ($1, $2, $3, $4, $5, $6, $7, $8) returning id::text`, [tid, name, t(body.version, 20), t(body.machine, 80), kind, message, t(body.stack, 1500), t(body.page, 80)])).rows[0]!.id;
      log(`Problem at ${name} (${kind}): ${message}`);
      void alert(id, `Nuskha problem at ${name}: ${message.slice(0, 80)}`, [
        `A problem happened in Nuskha at ${name}. Please fix it.`, '',
        `What: ${kind}`, `Message: ${message}`, `Nuskha version: ${t(body.version, 20)}`, `Computer: ${t(body.machine, 80)}${body.from ? ` (${t(body.from, 60)})` : ''}`,
        `Screen: ${t(body.page, 80) || '—'}`, `Time: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' })} (Pakistan)`, '',
        'Details:', t(body.stack, 1500) || '—', '', 'See all problems in Nuskha HQ → Problems.',
      ].join('\n'));
      return send(res, 200, { ok: true });
    }
    if (route === 'payment') {
      const id = await asService(db, (tx) => callFunction(tx, 'hq_submit_payment',
        [String(body.key ?? ''), body.invoice ?? null, String(body.method ?? 'other'), Number(body.amount ?? 0), String(body.reference ?? '')], false));
      log(`Payment reference submitted for invoice ${String(body.invoice)}`);
      return send(res, 200, { id });
    }

    // ---- You (the platform owner) ----
    if (route === 'admin/setup') {
      if (!isLocal(req)) throw new ApiError('Create the HQ admin on the HQ computer itself', 403);
      if (await hasAdmin()) throw new ApiError('The HQ admin already exists', 409);
      const name = String(body.name ?? '').trim();
      const email = String(body.email ?? '').trim().toLowerCase();
      const pw = String(body.password ?? '');
      if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw new ApiError('Enter your name and email');
      if (pw.length < 10) throw new ApiError('Use a password of at least 10 characters');
      const auth = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('insert into auth.users (id, email) values ($1, $2)', [auth, email]);
        const id = (await tx.query<{ id: string }>('insert into platform_admins (auth_user_id, full_name, email) values ($1, $2, $3) returning id', [auth, name, email])).rows[0]!.id;
        await tx.query('insert into medflow_local.hq_passwords (admin_id, email, hash) values ($1, $2, $3)', [id, email, hashPassword(pw)]);
      });
      log(`HQ admin created: ${email}`);
      return send(res, 200, { ok: true });
    }
    if (route === 'admin/login') {
      const from = clientAddress(req);
      const f = failures.get(from);
      if (f && f.until > Date.now()) throw new ApiError('Too many wrong passwords. Wait a few minutes.', 429);
      if (!isLocal(req) && (await getSetting('password_only_this_pc')) === 'true') throw new ApiError('From outside the HQ computer, use Sign in with Google.', 403);
      const email = String(body.email ?? '').trim().toLowerCase();
      const row = (await db.query<{ hash: string; auth_user_id: string; is_active: boolean }>(`
        select p.hash, a.auth_user_id, a.is_active from medflow_local.hq_passwords p join platform_admins a on a.id = p.admin_id where p.email = $1`, [email])).rows[0];
      if (!row || !row.is_active || !checkPassword(String(body.password ?? ''), row.hash)) {
        const n = (f?.n ?? 0) + 1;
        failures.set(from, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 10 * 60_000 : 0 });
        throw new ApiError('Wrong email or password', 403);
      }
      failures.delete(from);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { auth: row.auth_user_id, until: Date.now() + 12 * 3600_000 });
      log(`HQ admin signed in from ${from}`);
      return send(res, 200, { token });
    }
    if (route === 'admin/google') {
      const clientId = await getSetting('google_client_id');
      if (!clientId) throw new ApiError('Sign in with Google is not turned on yet.', 400);
      const from = clientAddress(req);
      const f = failures.get(from);
      if (f && f.until > Date.now()) throw new ApiError('Too many failed sign-ins. Wait a few minutes.', 429);
      const g = await verifyGoogleToken(String(body.credential ?? ''), clientId);
      const row = (await db.query<{ auth_user_id: string; is_active: boolean }>(
        'select auth_user_id, is_active from platform_admins where lower(email) = $1', [g.email])).rows[0];
      if (!row || !row.is_active) {
        const n = (f?.n ?? 0) + 1;
        failures.set(from, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 10 * 60_000 : 0 });
        log(`HQ Google sign-in refused for ${g.email} from ${from}`);
        throw new ApiError(`${g.email} is not the Nuskha HQ owner account.`, 403);
      }
      failures.delete(from);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { auth: row.auth_user_id, until: Date.now() + 12 * 3600_000 });
      log(`HQ admin signed in with Google (${g.email}) from ${from}`);
      return send(res, 200, { token });
    }
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const s = sessions.get(bearer);
    if (!s || s.until < Date.now()) { sessions.delete(bearer); throw new ApiError('Sign in to Nuskha HQ', 401); }
    if (route === 'admin/logout') { sessions.delete(bearer); return send(res, 200, { ok: true }); }
    if (route === 'admin/signin-options') {
      const me = (await db.query<{ id: string; email: string }>('select id, email from platform_admins where auth_user_id = $1', [s.auth])).rows[0]!;
      if (body.save === true) {
        if (!isLocal(req)) throw new ApiError('Change sign-in options on the HQ computer itself.', 403);
        const clientId = String(body.google_client_id ?? '').trim();
        const email = String(body.email ?? me.email).trim().toLowerCase();
        const onlyHere = body.password_only_this_pc === true;
        if (clientId && !GOOGLE_CLIENT_ID.test(clientId)) throw new ApiError('That does not look like a Google Client ID (it ends in .apps.googleusercontent.com).');
        if (!/^\S+@\S+\.\S+$/.test(email)) throw new ApiError('Enter your Google email.');
        if (onlyHere && !clientId) throw new ApiError('Turn on Sign in with Google first, then you can switch off passwords from the internet.');
        await db.transaction(async (tx) => {
          await tx.query('update platform_admins set email = $1 where id = $2', [email, me.id]);
          await tx.query('update medflow_local.hq_passwords set email = $1 where admin_id = $2', [email, me.id]);
          await tx.query('update auth.users set email = $1 where id = $2', [email, s.auth]);
        });
        await putSetting('google_client_id', clientId || null);
        await putSetting('password_only_this_pc', onlyHere ? 'true' : null);
        const contact = String(body.security_contact ?? '').trim();
        if (contact && !/^(\S+@\S+\.\S+|https:\/\/\S+)$/.test(contact)) throw new ApiError('Security contact must be an email or an https:// link.');
        await putSetting('security_contact', contact || null);
        log(`HQ sign-in options changed: Google ${clientId ? 'on' : 'off'}, password from internet ${onlyHere ? 'off' : 'on'}, owner ${email}`);
        me.email = email;
      }
      return send(res, 200, { email: me.email, google_client_id: await getSetting('google_client_id'), security_contact: await getSetting('security_contact'),
        password_only_this_pc: (await getSetting('password_only_this_pc')) === 'true', this_pc: isLocal(req) });
    }
    if (route === 'admin/problems') {
      const id = String(body.id ?? '');
      if (body.action === 'fixed' && /^\d+$/.test(id)) await db.query(`update medflow_local.hq_problems set status = 'fixed' where id = $1`, [id]);
      if (body.action === 'fixed_all') await db.query(`update medflow_local.hq_problems set status = 'fixed' where status = 'open'`);
      const rows = (await db.query(`select id::text, tenant_id, pharmacy, version, machine, kind, message, stack, page, count, first_seen, last_seen, status, emailed_at, email_error
        from medflow_local.hq_problems where status = 'open' or last_seen > now() - interval '30 days' order by status = 'open' desc, last_seen desc limit 300`)).rows;
      return send(res, 200, { rows, open: rows.filter((r) => (r as { status: string }).status === 'open').length });
    }
    if (route === 'admin/alerts') {
      const cur = mailAccount();
      if (body.save === true) {
        if (!isLocal(req)) throw new ApiError('Change email alerts on the HQ computer itself.', 403);
        const to = String(body.to ?? '').trim().toLowerCase(), user = String(body.user ?? '').trim().toLowerCase();
        const pw = String(body.password ?? '').replace(/\s+/g, '') || cur?.password || '';
        if (!to && !user) { fs.rmSync(mailFile, { force: true }); log('HQ email alerts turned off'); return send(res, 200, { on: false }); }
        if (!/^\S+@\S+\.\S+$/.test(to)) throw new ApiError('Enter the email that should get the alerts.');
        if (!/^\S+@gmail\.com$/.test(user)) throw new ApiError('Enter the Gmail address that sends the alerts.');
        if (!/^[a-z]{16}$/i.test(pw)) throw new ApiError('Enter the 16-letter Gmail app password (Google Account → Security → App passwords).');
        await sendMail({ user, password: pw }, to, 'Nuskha HQ alerts are on', 'This is a test. From now on, when Nuskha has a problem at any pharmacy, you get an email here.');
        fs.mkdirSync(cfg.keys, { recursive: true });
        fs.writeFileSync(mailFile, JSON.stringify({ user, password: pw, to }), { mode: 0o600 });
        log(`HQ email alerts on: to ${to}`);
        return send(res, 200, { on: true, to, user });
      }
      return send(res, 200, { on: !!cur, to: cur?.to ?? null, user: cur?.user ?? null, this_pc: isLocal(req) });
    }
    if (route === 'admin/call') {
      const fn = String(body.fn ?? '');
      if (!/^platform_[a-z_]+$/.test(fn)) throw new ApiError('Unknown function', 400);
      const claims = { sub: s.auth, role: 'authenticated', aal: 'aal2' };
      const r = await asPrincipal(db, claims, (tx) => callFunction(tx, fn, Array.isArray(body.args) ? body.args : [], false));
      return send(res, 200, { r });
    }
    throw new ApiError('Not found', 404);
  };

  ready((req, res) => {
    const url = req.url ?? '/';
    // RFC 9116: where to report a security problem. Off until the owner sets a contact in HQ.
    if (url.split('?')[0] === '/.well-known/security.txt' || url.split('?')[0] === '/security.txt') {
      void getSetting('security_contact').then((c) => {
        if (!c) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not set up'); return; }
        const expires = new Date(Date.now() + 180 * 86_400_000).toISOString();
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'max-age=86400' }).end(
          `Contact: ${/^https?:/.test(c) ? c : `mailto:${c}`}
Expires: ${expires}
Preferred-Languages: en, ur
Policy: https://${req.headers.host}/security-policy
`);
      }, () => res.writeHead(500).end());
      return;
    }
    if (url.split('?')[0] === '/security-policy') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(
        [
          'Nuskha security policy',
          '',
          'If you find a security problem in Nuskha, please tell us privately at the contact in /.well-known/security.txt.',
          'Do not access data that is not yours, do not disrupt pharmacies, and give us 90 days to fix it before telling anyone else.',
          'We will reply within 5 working days and credit you if you wish.',
          '',
        ].join('\n'));
      return;
    }
    if (!url.startsWith('/hq/')) { serveStatic(cfg.public, req, res); return; }
    const route = url.slice(4).split('?')[0]!;
    api(req, res, route).catch((err) => {
      if (err instanceof ApiError) send(res, err.status, { error: err.message, code: err.code, hint: err.hint });
      else { log(`Error on ${route}: ${(err as Error).stack ?? err}`); send(res, 500, { error: 'Nuskha HQ had a problem. See the log.' }); }
    });
  });
  log(`Nuskha HQ is ready: http://localhost:${cfg.port}`);
  const stop = async () => { server.close(); await db.close().catch(() => {}); process.exit(0); };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}

main().catch((err) => { log(`Nuskha HQ could not start: ${(err as Error).stack ?? err}`); process.exit(1); });

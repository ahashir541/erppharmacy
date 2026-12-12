// Nuskha Local: the pharmacy's own server on the main shop PC. It keeps the database in a folder
// on this PC, serves the Nuskha app to every counter on the shop's network, and backs up nightly.
// No internet and no monthly bill. Start: node medflow-server.mjs  (options below)
//   --data <folder>      where the database lives          (default: <install>/data)
//   --port <n>           the shop network port              (default: 5199)
//   --backups <folder>   where backups go                   (default: <install>/backups)
//   --copy-to <folder>   a second copy of every backup      (e.g. a Google Drive folder)
//   --restore <file>     replace the data with a backup, then exit (stop the server first)
import type { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupKey, backupNow, keyText, listBackups, parseKey, restore, scheduleBackups } from './backup.ts';
import { ApiError, asPrincipal, callFunction, openDatabase } from './db.ts';
import { claimPort, clientAddress, isLocal, lanAddresses, readJson, send, serveStatic } from './http.ts';
import { Licence } from './licence.ts';
import { Mirror } from './mirror.ts';
import { aiCall, rxLearn } from './ai.ts';
import { startupGuard, startupOk, Updater } from './updater.ts';
import { checkOwnerPin, counterFor, linkCounter, ownerClaims, pharmacy, setupPharmacy } from './setup.ts';

declare const __MEDFLOW_VERSION__: string | undefined;
const VERSION = typeof __MEDFLOW_VERSION__ === 'string' ? __MEDFLOW_VERSION__ : '0.0.0-dev';
const here = path.dirname(fileURLToPath(import.meta.url));
const home = path.basename(here) === 'dist' ? path.dirname(here) : here;

interface Config { join: string | null; hqUrl: string | null; port: number; data: string; backups: string; copyTo: string | null; backupHour: number; public: string; sql: string; logs: string }

function loadConfig(): Config & { restore: string | null; key: string | null } {
  let file: Partial<Config> = {};
  const cfgPath = path.join(home, 'config.json');
  if (fs.existsSync(cfgPath)) {
    try { file = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<Config>; } catch { /* keep defaults */ }
  }
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? null : null; };
  const abs = (p: string) => (path.isAbsolute(p) ? p : path.resolve(home, p));
  return {
    join: file.join ?? null,
    hqUrl: arg('hq') ?? file.hqUrl ?? null,
    port: Number(arg('port') ?? file.port ?? 5199),
    data: abs(arg('data') ?? file.data ?? 'data'),
    backups: abs(arg('backups') ?? file.backups ?? 'backups'),
    copyTo: arg('copy-to') ?? file.copyTo ?? null,
    backupHour: Number(file.backupHour ?? 23),
    public: abs(arg('public') ?? file.public ?? 'public'),
    sql: abs(arg('sql') ?? file.sql ?? 'sql'),
    logs: abs(file.logs ?? 'logs'),
    restore: arg('restore'),
    key: arg('key'),
  };
}

const cfg = loadConfig();
fs.mkdirSync(cfg.logs, { recursive: true });
const logFile = path.join(cfg.logs, 'nuskha.log');
function log(s: string) {
  const line = `${new Date().toISOString()} ${s}`;
  console.log(line);
  try { fs.appendFileSync(logFile, `${line}\n`); } catch { /* disk full: keep running */ }
}

async function main() {
  if (!cfg.restore) startupGuard(home, log);
  if (cfg.restore) {
    await restore(path.resolve(cfg.restore), cfg.data, log, cfg.key ? parseKey(cfg.key) : backupKey(home));
    return;
  }
  // HQ deleted this pharmacy (see licence.onErase): erase the records before opening them. The
  // encrypted backups, the backup key and the settings stay.
  const eraseMark = path.join(home, 'erase-pending.json');
  if (fs.existsSync(eraseMark)) {
    log(`Erasing this PC's records (${fs.readFileSync(eraseMark, 'utf8').trim()}); backups stay in ${cfg.backups}`);
    fs.rmSync(cfg.data, { recursive: true, force: true });
    // Older copies of the records kept by updates (data-<version>) go too.
    for (const d of fs.readdirSync(home)) if (/^data-/.test(d)) fs.rmSync(path.join(home, d), { recursive: true, force: true });
    fs.rmSync(path.join(home, 'mirror.json'), { force: true });   // the owner's live view keys go too
    fs.rmSync(eraseMark, { force: true });
  }
  log(`Nuskha Local ${VERSION} starting · data ${cfg.data}`);
  const { server, ready } = await claimPort(cfg.port, 'Nuskha is starting, one moment…', log, cfg.public);
  const db: PGlite = await openDatabase(cfg.data, cfg.sql, log);
  const bkey = backupKey(home);
  const licence = new Licence(db, cfg.hqUrl, VERSION, log);
  licence.backupKey = keyText(bkey);
  const updater = new Updater(home, VERSION, licence.hqUrl, () => licence.key, () => licence.licenceKey(),
    () => backupNow(db, cfg.backups, cfg.copyTo, 30, log, bkey), log);
  licence.onLicence = (c) => updater.setOffer(c.update);
  updater.checkNow = () => licence.checkIn();
  licence.extraStats = () => { const f = updater.failedVersion(); return f ? { update_failed: f } : {}; };
  await licence.start();
  if (licence.enabled) updater.start();
  const doBackup = () => backupNow(db, cfg.backups, cfg.copyTo, 30, log, bkey);
  const mirror = new Mirror(db, path.join(home, 'mirror.json'), VERSION, log);
  mirror.licenceToken = () => licence.token();
  mirror.start();
  scheduleBackups(doBackup, cfg.backups, cfg.backupHour, log);
  // 1.2.8 ran ANALYZE, and the planner's numbers made product search 2-3x slower on big shops.
  // Forget them: search is quickest the way Nuskha always ran (no ANALYZE).
  const forgetStats = () => db.query(`delete from pg_statistic where starelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)`)
    .then((r) => { if (r.affectedRows) log(`Cleared ${r.affectedRows} planner statistics left by 1.2.8`); })
    .catch((e: Error) => log(`Planner statistics not cleared: ${e.message}`));
  await forgetStats();
  if (process.env.NUSKHA_TEST_ANALYZE === '1') setTimeout(() => { void db.exec('analyze').then(forgetStats); }, 60_000);
  licence.onErase = async (pharmacy, why = 'hq') => {
    try { await doBackup(); } catch (e) { log(`Last backup before erasing failed: ${(e as Error).message}`); }
    await mirror.disable().catch(() => {});
    mirror.forget();
    fs.writeFileSync(eraseMark, JSON.stringify({ pharmacy, by: why, at: new Date().toISOString() }));
    // Stop; Nuskha starts again by itself (Nuskha-Server.cmd), erases, and shows the setup screen.
    setTimeout(() => { server.close(); void db.close().catch(() => {}).finally(() => process.exit(0)); }, 500);
  };

  const api = async (req: http.IncomingMessage, res: http.ServerResponse, route: string) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || undefined;
    const sessionHeader = req.headers['x-medflow-session'];
    const sessionId = typeof sessionHeader === 'string' && sessionHeader ? sessionHeader : undefined;

    if (route === 'status' && req.method === 'GET') {
      const ph = await pharmacy(db);
      return send(res, 200, { ready: !!ph, pharmacy: ph?.name ?? null, version: VERSION, this_pc: isLocal(req), addresses: lanAddresses(cfg.port), join: ph ? null : cfg.join,
        licence: ph ? await licence.status() : null, licensing: licence.enabled, update: licence.enabled ? updater.status() : null });
    }
    if (req.method !== 'POST' && route !== 'backups') throw new ApiError('Not found', 404);
    const body = req.method === 'POST' ? await readJson(req) : {};

    // ---- A screen error on any PC of this shop: written to nuskha.log ----
    if (route === 'client-error') {
      const b = body as { kind?: string; message?: string; stack?: string; page?: string };
      log(`Screen error (${String(b.kind ?? '').slice(0, 20)}) on ${clientAddress(req)} ${String(b.page ?? '').slice(0, 80)}: ${String(b.message ?? '').slice(0, 500)} | ${String(b.stack ?? '').replace(/\s+/g, ' ').slice(0, 1200)}`);
      licence.report({ kind: `screen ${String(b.kind ?? '').slice(0, 20)}`, message: String(b.message ?? '').slice(0, 500), stack: String(b.stack ?? '').slice(0, 1500),
        page: String(b.page ?? '').slice(0, 80), from: clientAddress(req) });
      return send(res, 200, { ok: true });
    }

    // ---- An extra PC in the shop (the owner's, at the back): it opens the main PC's Nuskha, no data here ----
    if (route === 'find-main' || route === 'join') {
      if (!isLocal(req)) throw new ApiError('Only on this PC', 403);
      if (await pharmacy(db)) throw new ApiError('This PC already has its own shop in Nuskha', 409);
      const probe = async (base: string) => {
        try {
          const r = await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(1200) });
          const j = await r.json() as { ready?: boolean; pharmacy?: string; version?: string };
          return j.ready && j.pharmacy ? { url: `${base}/`, pharmacy: j.pharmacy, version: j.version ?? '' } : null;
        } catch { return null; }
      };
      if (route === 'join') {
        const url = String(body.url ?? '').trim().replace(/\/+$/, '');
        const base = /^https?:\/\//.test(url) ? url : `http://${url}${/:\d+$/.test(url) ? '' : `:${cfg.port}`}`;
        const found = url ? await probe(base) : null;
        if (url && !found) throw new ApiError('No Nuskha found there. Is the counter PC on, with Nuskha open, on the same Wi-Fi?');
        cfg.join = found?.url ?? null;
        const file = (() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) as Record<string, unknown>; } catch { return {}; } })();
        file.join = cfg.join;
        fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(file, null, 2));
        log(cfg.join ? `This PC now opens the shop's main PC: ${cfg.join}` : 'This PC no longer opens another PC');
        return send(res, 200, { join: cfg.join, pharmacy: found?.pharmacy ?? null });
      }
      // Look on every network this PC is on (shop Wi-Fi, phone hotspot, cable) for a Nuskha that is set up.
      const mine = new Set(lanAddresses(cfg.port));
      const nets = [...new Set([...mine].map((a) => a.replace(/^http:\/\/(\d+\.\d+\.\d+)\.\d+:\d+$/, '$1')))];
      const bases = nets.flatMap((n) => Array.from({ length: 254 }, (_, i) => `http://${n}.${i + 1}:${cfg.port}`)).filter((b) => !mine.has(b));
      const out: Array<{ url: string; pharmacy: string; version: string }> = [];
      for (let i = 0; i < bases.length; i += 64) out.push(...(await Promise.all(bases.slice(i, i + 64).map(probe))).filter((x): x is { url: string; pharmacy: string; version: string } => !!x));
      return send(res, 200, { found: out });
    }

    if (route === 'setup') {
      if (!isLocal(req)) throw new ApiError('Set up Nuskha on the main PC itself (where Nuskha Local is installed)', 403);
      if (body.mode === 'demo') { send(res, 400, { error: 'The demo pharmacy is not part of Nuskha Local.' }); return; }
      const r = await setupPharmacy(db, body as never);
      log(body.mode === 'demo' ? 'Set up with the Demo Pharmacy' : `Set up pharmacy "${String(body.pharmacy)}"`);
      let licence_error: string | null = null;
      if (body.mode !== 'demo' && licence.enabled) {
        const key = String(body.licence_key ?? '').trim();
        if (key) await licence.checkIn(key).catch((e: Error) => { licence_error = e.message; });
        else await licence.apply();
      }
      setTimeout(() => { doBackup().catch((e) => log(`Backup after setup failed: ${(e as Error).message}`)); }, 5_000);
      return send(res, 200, { ...r, licence_error });
    }
    if (route === 'link') {
      const r = await linkCounter(db, clientAddress(req), String(body.pin ?? ''), String(body.name ?? ''));
      log(`Linked a counter PC ${r.invoice_prefix} from ${req.socket.remoteAddress}`);
      return send(res, 200, r);
    }

    const counter = await counterFor(db, token);
    const device = { sub: counter.auth_user_id, role: 'authenticated', aal: 'aal1' };

    if (route === 'call') {
      const fn = String(body.fn ?? '');
      const args = Array.isArray(body.args) ? body.args : [];
      // Back-office screens are the owner's: a counter on its own cannot call them.
      if (body.as !== 'owner' && fn.startsWith('office_')) throw new ApiError('Sign in as the owner on this counter', 403);
      const claims = body.as === 'owner' ? await ownerClaims(db, counter, sessionId, true) : device;
      return send(res, 200, { r: await asPrincipal(db, claims, (tx) => callFunction(tx, fn, args, body.rows === true)) });
    }
    if (route === 'mirror/status' || route === 'mirror/enable' || route === 'mirror/disable') {
      // The owner's laptop live view: only the owner turns it on or off.
      await ownerClaims(db, counter, sessionId);
      if (route === 'mirror/enable') return send(res, 200, await mirror.enable(body.new_code === true));
      if (route === 'mirror/disable') return send(res, 200, await mirror.disable());
      return send(res, 200, mirror.status());
    }
    if (route === 'ai') {
      // Nuskha AI (premium): any signed-in counter for the prescription reader and voice billing; Munshi is the owner's.
      const owner = body.task === 'munshi' ? await ownerClaims(db, counter, sessionId) : null;
      return send(res, 200, await aiCall(db, await licence.token(), owner, body));
    }
    if (route === 'ai/learn') {
      await rxLearn(db, device, body.lines ?? []);
      return send(res, 200, { ok: true });
    }
    if (route === 'shop/erase') {
      // The owner deletes the shop and starts Nuskha fresh: on the main PC only, owner signed in,
      // owner PIN again and the shop's name typed. A last backup is made first and kept.
      if (!isLocal(req)) throw new ApiError('Delete the shop on the main PC itself (where Nuskha Local is installed)', 403);
      await ownerClaims(db, counter, sessionId);
      const ph = await pharmacy(db);
      if (!ph) throw new ApiError('Nuskha is not set up yet', 409);
      if (String(body.name ?? '').trim().toLowerCase() !== ph.name.trim().toLowerCase()) throw new ApiError('Type the shop name exactly as it is');
      await checkOwnerPin(db, clientAddress(req), String(body.pin ?? ''));
      log(`The owner deleted "${ph.name}" to start fresh; a last backup is kept`);
      send(res, 200, { ok: true, restarting: true });
      void licence.onErase(ph.name, 'owner');
      return;
    }
    if (route === 'licence/check') return send(res, 200, await licence.checkIn());
    if (route === 'update/install') {
      await ownerClaims(db, counter, sessionId);
      await updater.install();
      return send(res, 200, { ok: true, restarting: true });
    }
    if (route === 'licence/key') {
      await ownerClaims(db, counter, sessionId);
      return send(res, 200, await licence.checkIn(String(body.key ?? '')));
    }
    if (route === 'licence/payment') {
      await ownerClaims(db, counter, sessionId);
      await licence.submitPayment(String(body.invoice ?? ''), String(body.method ?? 'other'), Number(body.amount ?? 0), String(body.reference ?? ''));
      return send(res, 200, await licence.status());
    }
    if (route === 'approval-status') {
      const r = await asPrincipal(db, device, async (tx) => (await tx.query<{ status: string }>('select status from approval_requests where id = $1', [String(body.id)])).rows[0]?.status);
      return send(res, 200, { r: r ?? 'expired' });
    }
    if (route === 'command') {
      // Held bills and other counter commands go through the same outbox as an offline counter.
      const r = await asPrincipal(db, device, async (tx) => {
        const seq = (await tx.query<{ n: number }>('select coalesce(max(device_seq), 0)::int + 1 n from device_commands where device_id = $1', [counter.device_id])).rows[0]!.n;
        const who = (await tx.query<{ user_id: string }>('select user_id from user_sessions where id = $1', [String(body.session ?? '')])).rows[0]?.user_id ?? null;
        return (await tx.query<{ r: Array<{ status: string; result?: { error?: string } }> }>('select public.apply_device_commands($1::jsonb) r', [JSON.stringify([{
          id: crypto.randomUUID(), device_seq: seq, kind: String(body.kind), acting_user: who, session_id: body.session ?? null,
          created_on_device_at: new Date().toISOString(), payload: body.payload ?? {} }])])).rows[0]!.r;
      });
      if (r[0]?.status === 'rejected') throw new ApiError(r[0].result?.error ?? 'Could not save');
      return send(res, 200, { r: null });
    }
    if (route === 'backups/copy-to') {
      // The owner picks a second place for every backup (a USB drive, a Google Drive or OneDrive folder).
      await ownerClaims(db, counter, sessionId);
      const folder = String(body.folder ?? '').trim();
      if (folder) {
        if (!path.isAbsolute(folder)) throw new ApiError('Give the full folder, for example E:\\Nuskha backups or G:\\My Drive\\Nuskha');
        try {
          fs.mkdirSync(folder, { recursive: true });
          const probe = path.join(folder, '.nuskha-test');
          fs.writeFileSync(probe, 'ok'); fs.rmSync(probe, { force: true });
        } catch { throw new ApiError(`Nuskha cannot write to ${folder}. Is the USB drive plugged in, or the folder name right?`); }
      }
      cfg.copyTo = folder || null;
      const cfgPath = path.join(home, 'config.json');
      let file: Record<string, unknown> = {};
      try { file = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>; } catch { /* new file */ }
      file.copyTo = cfg.copyTo;
      fs.writeFileSync(cfgPath, JSON.stringify(file, null, 2));
      log(cfg.copyTo ? `Backups are also copied to ${cfg.copyTo}` : 'Second backup copy turned off');
      if (cfg.copyTo) await doBackup().catch((e) => log(`Backup to the new place failed: ${(e as Error).message}`));
      return send(res, 200, { folder: cfg.backups, copy_to: cfg.copyTo, list: listBackups(cfg.backups).slice(0, 30), recovery_key: keyText(bkey) });
    }
    if (route === 'backups') {
      await ownerClaims(db, counter, sessionId);
      if (req.method === 'POST') await doBackup();
      return send(res, 200, { folder: cfg.backups, copy_to: cfg.copyTo, list: listBackups(cfg.backups).slice(0, 30), recovery_key: keyText(bkey) });
    }
    throw new ApiError('Not found', 404);
  };

  ready((req, res) => {
    const url = req.url ?? '/';
    if (!url.startsWith('/api/')) { serveStatic(cfg.public, req, res); return; }
    const route = url.slice(5).split('?')[0]!;
    const started = Date.now();
    api(req, res, route).then(() => {
      // A screen that waits this long feels stuck at the counter: tell HQ so it gets fixed.
      const ms = Date.now() - started;
      if (ms > 8000 && route !== 'backups' && !route.startsWith('backup') && !route.startsWith('restore') && !route.startsWith('import')) {
        licence.report({ kind: 'slow', message: `${route} took ${(ms / 1000).toFixed(1)} s`, from: clientAddress(req) });
      }
    }, (err) => {
      if (err instanceof ApiError) {
        send(res, err.status, { error: err.message, code: err.code, hint: err.hint, detail: err.detail });
      } else {
        log(`Error on ${route}: ${(err as Error).stack ?? err}`);
        licence.report({ kind: 'server', message: `${route}: ${String((err as Error).message ?? err).slice(0, 400)}`, stack: String((err as Error).stack ?? '').slice(0, 1500), from: clientAddress(req) });
        send(res, 500, { error: 'Nuskha Local had a problem. Details are in the log file.' });
      }
    });
  });
  log(`Nuskha ${VERSION} is ready on this PC: http://localhost:${cfg.port}`);
  startupOk(home, VERSION, log);
  for (const a of lanAddresses(cfg.port)) log(`Other counters on the shop network open: ${a}`);
  const stop = async () => { log('Stopping…'); server.close(); await db.close().catch(() => {}); process.exit(0); };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  // Keep the shop running on an unexpected error; write it down and tell HQ.
  process.on('uncaughtException', (e) => { log(`Unexpected error: ${e.stack ?? e}`); licence.report({ kind: 'server crash', message: String(e.message ?? e).slice(0, 400), stack: String(e.stack ?? '').slice(0, 1500) }); });
  process.on('unhandledRejection', (e) => { log(`Unexpected error: ${(e as Error)?.stack ?? e}`); licence.report({ kind: 'server crash', message: String((e as Error)?.message ?? e).slice(0, 400), stack: String((e as Error)?.stack ?? '').slice(0, 1500) }); });
}

main().catch((err) => {
  if (cfg.restore) log(`Restore failed: ${(err as Error).message ?? err}. Your current data was not changed.`);
  else log(`Nuskha Local could not start: ${(err as Error).stack ?? err}`);
  process.exit(1);
});

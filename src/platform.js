// Branch as a platform: many families, one app, no per-family setup in Cloudflare.
//
//   front door (platformFetch)  — decides which family a request belongs to, handles sign-up and organizer sign-in
//   directory (env.PLATFORM D1) — families, join codes, organizer accounts and their sign-ins. No trees, photos or plans.
//   one silo per family (Family) — a Durable Object with its own SQLite database, running the same tree code
//                                  (handleFamily) that a single-family deployment runs.
//
// A family's join code and its internal organizer key are generated at sign-up and kept inside that family's silo.
// The front door strips any x-branch-* header that comes from outside, so only it can say which family a request is
// for and whether the sender is that family's organizer.
import {
  handleFamily, PAGES, PAGE_HEADERS, ICON_HEADERS, json, fail, sha256, randomToken, readCookie, normalizeCode,
  fillNames, NAME_DEFAULTS, memberCookieValue, oliveTreeShape,
} from './worker.js';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import { familyFromUserHandle } from './passkeys.js';
import m0001 from '../migrations/0001_schema.sql';
import m0003 from '../migrations/0003_gallery.sql';
import m0004 from '../migrations/0004_diag.sql';
import m0005 from '../migrations/0005_names.sql';
import m0006 from '../migrations/0006_intakes.sql';
import m0007 from '../migrations/0007_personal_signin.sql';
import m0008 from '../migrations/0008_designations.sql';
import m0009 from '../migrations/0009_private_plans.sql';
import m0010 from '../migrations/0010_intakes_moved.sql';
import m0011 from '../migrations/0011_imports.sql';
import m0012 from '../migrations/0012_settings.sql';
import m0013 from '../migrations/0013_passkeys.sql';
import m0014 from '../migrations/0014_passkey_link.sql';
import m0015 from '../migrations/0015_security.sql';
import m0016 from '../migrations/0016_moves.sql';
import m0017 from '../migrations/0017_looks_news_invites.sql';
import { newJoinCode, orgPasskeys, orgRegisterOptions, orgRegister, orgLoginOptions, orgLogin, orgDeletePasskey } from './security.js';
import landingHtml from '../public/landing.html';
import startHtml from '../public/start.html';

// The tree's own migrations, in order (0002 is the Clark family's seed data and never runs in a new family).
const FAMILY_MIGRATIONS = [[1, m0001], [3, m0003], [4, m0004], [5, m0005], [6, m0006], [7, m0007], [8, m0008], [9, m0009], [10, m0010], [11, m0011], [12, m0012], [13, m0013], [14, m0014], [15, m0015], [16, m0016], [17, m0017]];
const FID_RE = /^f[0-9a-f]{20}$/;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L
const INTERNAL = 'https://family.internal';

function statements(sqlText) {
  return sqlText.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
}

// ---------- a family's silo ----------
// The tree code speaks D1 (prepare/bind/first/all/run/batch). This adapter gives it the same calls over the silo's own SQLite.
function d1Adapter(ctx) {
  const sql = ctx.storage.sql;
  const clean = (args) => args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  class Statement {
    constructor(query, args = []) { this.query = query; this.args = args; }
    bind(...args) { return new Statement(this.query, clean(args)); }
    exec() { const c = sql.exec(this.query, ...this.args); const results = c.toArray(); return { success: true, results, meta: { changes: c.rowsWritten, rows_written: c.rowsWritten } }; }
    async first(col) { const r = this.exec().results[0]; return r === undefined ? null : col ? r[col] : r; }
    async all() { return this.exec(); }
    async run() { return this.exec(); }
    async raw() { return this.exec().results.map((r) => Object.values(r)); }
  }
  return {
    prepare: (q) => new Statement(q),
    batch: async (list) => ctx.storage.transactionSync(() => list.map((s) => s.exec())),
    exec: async (q) => { for (const s of statements(q)) sql.exec(s); return { count: 1 }; },
  };
}

export class Family {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.db = d1Adapter(ctx);
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }
  migrate() {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS _schema (version INTEGER NOT NULL)');
    const row = sql.exec('SELECT version FROM _schema').toArray()[0];
    let v = row ? row.version : 0;
    if (!row) sql.exec('INSERT INTO _schema (version) VALUES (0)');
    for (const [n, text] of FAMILY_MIGRATIONS) {
      if (n <= v) continue;
      this.ctx.storage.transactionSync(() => { for (const s of statements(text)) sql.exec(s); sql.exec('UPDATE _schema SET version=?', n); });
      v = n;
    }
  }
  setting(k) { const r = this.ctx.storage.sql.exec('SELECT value FROM settings WHERE key=?', k).toArray()[0]; return r ? r.value : null; }
  setSetting(k, v) { this.ctx.storage.sql.exec('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v); }

  async fetch(request) {
    const fid = request.headers.get('x-branch-family');
    if (!FID_RE.test(fid || '')) return fail('Not allowed.', 403);
    const url = new URL(request.url);
    if (url.pathname === '/__branch/init' && request.headers.get('x-branch-internal') === '1') {
      const b = await request.json().catch(() => ({}));
      if (!this.setting('join_code')) {
        this.setSetting('join_code', String(b.code || ''));
        this.setSetting('secret', randomToken() + randomToken());
        this.setSetting('family_id', fid);
      }
      return json({ ok: true });
    }
    const code = this.setting('join_code'), secret = this.setting('secret');
    if (!code || !secret || this.setting('family_id') !== fid) return fail('This family isn’t set up.', 404);
    // The "I'm family" cookie is signed with member_key, which starts as the first code, so a new family code doesn't sign
    // anyone out; only "sign everyone out" changes it.
    const memberKey = this.setting('member_key') || code;
    const env = { ...this.env, DB: this.db, FAMILY_CODE: code, MEMBER_KEY: memberKey, ADMIN_TOKEN: secret, TREE_ID: fid, FAMILY_ID: fid,
      setFamilyCode: async (newCode, newMemberKey) => {
        const r = await this.env.PLATFORM.prepare('INSERT OR IGNORE INTO join_codes (code,family_id) VALUES (?,?)').bind(normalizeCode(newCode), fid).run();
        if (!(r.meta && r.meta.changes === 1)) throw new Error('That code is taken. Try again.');
        await this.env.PLATFORM.prepare('DELETE FROM join_codes WHERE code=? AND family_id=?').bind(normalizeCode(code), fid).run();
        if (!this.setting('member_key')) this.setSetting('member_key', memberKey);
        if (newMemberKey) this.setSetting('member_key', newMemberKey);
        this.setSetting('join_code', newCode);
      } };
    // Olive's read of this family's shape, asked for by OliveGate (the private binding), never from the web.
    if (url.pathname === '/__branch/olive-tree' && request.headers.get('x-branch-internal') === '1') return json(await oliveTreeShape(env));
    if (url.pathname === '/__branch/welcome' && request.headers.get('x-branch-internal') === '1') {
      return json({ ok: true }, 200, { 'set-cookie': `fam=${await memberCookieValue(env)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` });
    }
    // A signed-in organizer (checked by the front door) acts with the family's own organizer key, which never leaves the silo.
    const headers = new Headers(request.headers);
    headers.delete('authorization');
    if (request.headers.get('x-branch-organizer') === '1') headers.set('authorization', 'Bearer ' + secret);
    return handleFamily(new Request(request, { headers }), env);
  }
}

// ---------- the directory ----------
const DIRECTORY = [
  'CREATE TABLE IF NOT EXISTS families (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, created_by TEXT)',
  'CREATE TABLE IF NOT EXISTS join_codes (code TEXT PRIMARY KEY, family_id TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, pw_hash TEXT NOT NULL, pw_salt TEXT NOT NULL, created_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS memberships (account_id TEXT NOT NULL, family_id TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (account_id, family_id))',
  'CREATE TABLE IF NOT EXISTS org_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)',
  // Passkey sign-in starts here, before the family is known; the passkey itself names the family. Five-minute challenges only.
  'CREATE TABLE IF NOT EXISTS pk_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL)',
  // Passes into Olive: five minutes, one use, one family and one person. Only hashes are kept.
  // Organizer passkeys (account level), kept apart from relatives' passkeys. User handle "org.<account id>".
  'CREATE TABLE IF NOT EXISTS org_passkeys (cred_id TEXT PRIMARY KEY, account TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT, label TEXT, created_at INTEGER NOT NULL, last_used INTEGER)',
  'CREATE TABLE IF NOT EXISTS org_pk_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, account TEXT, expires_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS olive_passes (token_hash TEXT PRIMARY KEY, family_id TEXT NOT NULL, person TEXT NOT NULL, name TEXT, origin TEXT, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)',
];
let directoryReady = null;
function directory(env) {
  if (!directoryReady) directoryReady = env.PLATFORM.batch(DIRECTORY.map((s) => env.PLATFORM.prepare(s))).catch((e) => { directoryReady = null; throw e; });
  return directoryReady;
}

// Slows down guessing: at most `max` tries per key in a 15-minute window.
async function tooMany(env, key, max) {
  const now = Date.now(), win = 15 * 60e3;
  const r = await env.PLATFORM.prepare('SELECT count, window_start FROM attempts WHERE key=?').bind(key).first();
  if (!r || now - r.window_start > win) { await env.PLATFORM.prepare('INSERT INTO attempts (key,count,window_start) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=1, window_start=excluded.window_start').bind(key, now).run(); return false; }
  if (r.count >= max) return true;
  await env.PLATFORM.prepare('UPDATE attempts SET count=count+1 WHERE key=?').bind(key).run();
  return false;
}
const clientKey = (request) => request.headers.get('cf-connecting-ip') || 'local';

// Passwords: PBKDF2-SHA256, 100,000 rounds, a random salt each.
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hashPassword(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { hash: hex(bits), salt: hex(salt) };
}
function sameText(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

const newFamilyId = () => 'f' + hex(crypto.getRandomValues(new Uint8Array(10)));
const newAccountId = () => 'a' + hex(crypto.getRandomValues(new Uint8Array(10)));
const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);

function silo(env, fid) { return env.FAMILIES.get(env.FAMILIES.idFromName(fid)); }

// ---------- Olive, for every family ----------
// OneClade gives a signed-in, passkey-checked person a one-use pass; Olive redeems it through OliveGate, a private
// entrypoint only another Worker on this account can bind to (it has no web address). No shared secret exists.
export async function issueOlivePass(env, fid, person, name, origin) {
  await directory(env);
  const token = randomToken() + randomToken(), now = Date.now();
  await env.PLATFORM.prepare('DELETE FROM olive_passes WHERE expires_at < ?').bind(now - 864e5).run();
  await env.PLATFORM.prepare('INSERT INTO olive_passes (token_hash,family_id,person,name,origin,expires_at,used) VALUES (?,?,?,?,?,?,0)')
    .bind(await sha256(token), fid, String(person), String(name || '').slice(0, 120), String(origin || ''), now + 5 * 60e3).run();
  return token;
}
export class OliveGate extends WorkerEntrypoint {
  // A pass works once, for five minutes. Returns who it is for, or null.
  async redeem(token) {
    if (!/^[A-Za-z0-9_-]{40,80}$/.test(String(token || ''))) return null;
    await directory(this.env);
    const h = await sha256(String(token));
    const row = await this.env.PLATFORM.prepare('SELECT * FROM olive_passes WHERE token_hash=?').bind(h).first();
    if (!row || row.used || row.expires_at < Date.now()) return null;
    const r = await this.env.PLATFORM.prepare('UPDATE olive_passes SET used=1 WHERE token_hash=? AND used=0').bind(h).run();
    if (!r.meta || r.meta.changes !== 1) return null;
    return { familyId: row.family_id, person: row.person, name: row.name, origin: row.origin };
  }
  // One family's shape (names, years, parents and marriages), for that family's Olive sessions only.
  async tree(fid) {
    if (!FID_RE.test(String(fid || ''))) return null;
    await directory(this.env);
    if (!(await this.env.PLATFORM.prepare('SELECT 1 FROM families WHERE id=?').bind(fid).first())) return null;
    const res = await silo(this.env, fid).fetch(new Request(INTERNAL + '/__branch/olive-tree', { headers: { 'x-branch-family': fid, 'x-branch-internal': '1' } }));
    return res.ok ? res.json() : null;
  }
}
async function siloCall(env, fid, path, body) {
  return silo(env, fid).fetch(new Request(INTERNAL + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-branch-family': fid, 'x-branch-internal': '1' }, body: JSON.stringify(body || {}) }));
}
async function organizerFor(env, token) {
  if (!token || token.length > 80) return null;
  const s = await env.PLATFORM.prepare('SELECT account_id, last_seen FROM org_sessions WHERE token_hash=? AND revoked=0').bind(await sha256(token)).first();
  if (!s || Date.now() - s.last_seen > 90 * 864e5) return null;
  if (Date.now() - s.last_seen > 864e5) await env.PLATFORM.prepare('UPDATE org_sessions SET last_seen=? WHERE token_hash=?').bind(Date.now(), await sha256(token)).run();
  return s.account_id;
}
const fidCookie = (fid) => `fid=${fid}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;

// Sign-in for an organizer: a session token for the organizer page, plus this phone's family cookies.
async function signedIn(env, accountId, fid, extra = {}) {
  const token = randomToken(), now = Date.now();
  await env.PLATFORM.prepare('INSERT INTO org_sessions (token_hash,account_id,created_at,last_seen) VALUES (?,?,?,?)').bind(await sha256(token), accountId, now, now).run();
  const welcome = await siloCall(env, fid, '/__branch/welcome');
  const res = json({ ok: true, token, family: fid, ...extra });
  res.headers.append('set-cookie', fidCookie(fid));
  const fam = welcome.headers.get('set-cookie'); if (fam) res.headers.append('set-cookie', fam);
  return res;
}

async function platformApi(request, env, path) {
  const method = request.method;
  if (path === '/api/platform/signup' && method === 'POST') {
    if (await tooMany(env, 'signup:' + clientKey(request), 10)) return fail('Too many tries. Wait a few minutes and try again.', 429);
    const b = await request.json().catch(() => ({}));
    const name = String(b.name || '').trim().slice(0, 80), email = String(b.email || '').trim().toLowerCase(), password = String(b.password || '');
    if (!name) return fail('Tell us your name.');
    if (!emailOk(email)) return fail('That email address doesn’t look right.');
    if (password.length < 10) return fail('Choose a password of at least 10 characters.');
    if (await env.PLATFORM.prepare('SELECT 1 FROM accounts WHERE email=?').bind(email).first()) return fail('There’s already an account with that email. Sign in instead.', 409);
    const accountId = newAccountId(), fid = newFamilyId(), now = Date.now(), pw = await hashPassword(password);
    let code = null;
    for (let i = 0; i < 5 && !code; i++) {
      const c = newJoinCode();
      const r = await env.PLATFORM.prepare('INSERT OR IGNORE INTO join_codes (code,family_id) VALUES (?,?)').bind(normalizeCode(c), fid).run();
      if (r.meta && r.meta.changes === 1) code = c;
    }
    if (!code) return fail('Couldn’t set up the family. Try again.', 500);
    await env.PLATFORM.batch([
      env.PLATFORM.prepare('INSERT INTO accounts (id,email,name,pw_hash,pw_salt,created_at) VALUES (?,?,?,?,?,?)').bind(accountId, email, name, pw.hash, pw.salt, now),
      env.PLATFORM.prepare('INSERT INTO families (id,created_at,created_by) VALUES (?,?,?)').bind(fid, now, accountId),
      env.PLATFORM.prepare('INSERT INTO memberships (account_id,family_id,role,created_at) VALUES (?,?,?,?)').bind(accountId, fid, 'organizer', now),
    ]);
    const init = await siloCall(env, fid, '/__branch/init', { code });
    if (!init.ok) return fail('Couldn’t set up the family. Try again.', 500);
    return signedIn(env, accountId, fid, { code });
  }
  if (path === '/api/platform/login' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const email = String(b.email || '').trim().toLowerCase(), password = String(b.password || '');
    if (await tooMany(env, 'login:' + clientKey(request), 20) || (email && await tooMany(env, 'login:' + email, 8))) return fail('Too many tries. Wait a few minutes and try again.', 429);
    const a = email ? await env.PLATFORM.prepare('SELECT id,pw_hash,pw_salt FROM accounts WHERE email=?').bind(email).first() : null;
    const check = await hashPassword(password, a ? a.pw_salt : '00'.repeat(16));
    if (!a || !sameText(check.hash, a.pw_hash)) return fail('That email and password didn’t match.', 401);
    const m = await env.PLATFORM.prepare("SELECT family_id FROM memberships WHERE account_id=? AND role='organizer' ORDER BY created_at LIMIT 1").bind(a.id).first();
    if (!m) return fail('This account isn’t an organizer of any family yet.', 403);
    return signedIn(env, a.id, m.family_id);
  }
  // ---- organizer passkeys ----
  const bearer = () => { const a = request.headers.get('authorization') || ''; return a.startsWith('Bearer ') ? a.slice(7) : ''; };
  if (path === '/api/platform/passkey/login-options' && method === 'POST') {
    if (await tooMany(env, 'orgpk:' + clientKey(request), 20)) return fail('Too many tries. Wait a few minutes and try again.', 429);
    return json(await orgLoginOptions(env.PLATFORM, new URL(request.url)));
  }
  if (path === '/api/platform/passkey/login' && method === 'POST') {
    const r = await orgLogin(env.PLATFORM, new URL(request.url), await request.json().catch(() => ({})));
    if (r.error) return fail(r.error, r.status);
    const m = await env.PLATFORM.prepare("SELECT family_id FROM memberships WHERE account_id=? AND role='organizer' ORDER BY created_at LIMIT 1").bind(r.account).first();
    if (!m) return fail('This account isn’t an organizer of any family yet.', 403);
    return signedIn(env, r.account, m.family_id);
  }
  if (path.startsWith('/api/platform/passkey') && path !== '/api/platform/passkey/login-options' && path !== '/api/platform/passkey/login') {
    const account = await organizerFor(env, bearer());
    if (!account) return fail('Sign in first.', 401);
    const url = new URL(request.url);
    if (path === '/api/platform/passkeys' && method === 'GET') return json({ passkeys: (await orgPasskeys(env.PLATFORM, account)).map((c) => ({ id: c.cred_id, label: c.label, created_at: c.created_at, last_used: c.last_used })) });
    if (path === '/api/platform/passkey/register-options' && method === 'POST') {
      const a = await env.PLATFORM.prepare('SELECT email FROM accounts WHERE id=?').bind(account).first();
      return json(await orgRegisterOptions(env.PLATFORM, url, { account, userName: (a && a.email) || 'OneClade organizer', rpName: 'OneClade' }));
    }
    if (path === '/api/platform/passkey/register' && method === 'POST') {
      const b = await request.json().catch(() => ({}));
      const r = await orgRegister(env.PLATFORM, url, b, account, b.label);
      return r.error ? fail(r.error, r.status) : json({ ok: true });
    }
    const del = path.match(/^\/api\/platform\/passkeys\/([A-Za-z0-9_-]{8,200})$/);
    if (del && method === 'DELETE') { await orgDeletePasskey(env.PLATFORM, account, del[1]); return json({ ok: true }); }
    return fail('Not found', 404);
  }
  if (path === '/api/platform/logout' && method === 'POST') {
    const auth = request.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ')) await env.PLATFORM.prepare('UPDATE org_sessions SET revoked=1 WHERE token_hash=?').bind(await sha256(auth.slice(7))).run();
    return json({ ok: true });
  }
  return fail('Not found', 404);
}

// Pages when no family is chosen yet: the Branch landing page, sign-up, and the join and organizer pages unbranded.
function lobbyPage(path) {
  const names = { ...NAME_DEFAULTS, named: false, platform: true };
  if (path === '/' || path === '/index.html') return new Response(fillNames(landingHtml, names), { headers: { 'content-type': 'text/html; charset=utf-8', ...PAGE_HEADERS } });
  const page = PAGES[path];
  if (page && page[1].startsWith('text/html')) return new Response(fillNames(page[0], names), { headers: { 'content-type': page[1], ...PAGE_HEADERS } });
  // Shared files that belong to no family: the stylesheet, scripts, icons and the plain home-screen manifest.
  if (page) return new Response(page[0], { headers: { 'content-type': page[1], ...(page[2] ? ICON_HEADERS : PAGE_HEADERS) } });
  return null;
}

export async function platformFetch(request, env) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  try {
    await directory(env);
    // nothing from outside may speak for the front door
    const headers = new Headers(request.headers);
    for (const k of [...headers.keys()]) if (k.startsWith('x-branch-')) headers.delete(k);

    if (path.startsWith('/api/platform/')) return await platformApi(request, env, path);
    // Sign in with a passkey from anywhere, even the Branch front page: the passkey says which family it belongs to,
    // and that family's own store checks it (each family's passkeys live only in its store).
    if (path === '/api/passkey/login-options' && method === 'POST') {
      if (await tooMany(env, 'pk:' + clientKey(request), 30)) return fail('Too many tries. Wait a few minutes and try again.', 429);
      const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: 'required', allowCredentials: [] });
      const id = randomToken();
      await env.PLATFORM.prepare('DELETE FROM pk_challenges WHERE expires_at < ?').bind(Date.now()).run();
      await env.PLATFORM.prepare('INSERT INTO pk_challenges (id,challenge,expires_at) VALUES (?,?,?)').bind(id, options.challenge, Date.now() + 5 * 60e3).run();
      return json({ id, options });
    }
    if (path === '/api/passkey/login' && method === 'POST') {
      const b = await request.clone().json().catch(() => ({}));
      const ch = await env.PLATFORM.prepare('SELECT * FROM pk_challenges WHERE id=?').bind(String(b.id || '')).first();
      if (ch) await env.PLATFORM.prepare('DELETE FROM pk_challenges WHERE id=?').bind(ch.id).run();
      if (!ch || ch.expires_at < Date.now()) return fail('That took too long. Tap the button again.', 400);
      const pfid = familyFromUserHandle(b.response && b.response.response && b.response.response.userHandle);
      if (!pfid || !(await env.PLATFORM.prepare('SELECT 1 FROM families WHERE id=?').bind(pfid).first())) return json({ error: 'This passkey isn’t for a family on OneClade. Use your family code instead.', code: 'unknown-passkey' }, 404);
      headers.set('x-branch-family', pfid);
      headers.set('x-branch-internal', '1');
      headers.set('x-branch-challenge', ch.challenge);
      const got = await silo(env, pfid).fetch(new Request(request, { headers }));
      if (!got.ok) return got;
      const res = new Response(got.body, got);
      res.headers.append('set-cookie', fidCookie(pfid));
      return res;
    }
    if (path === '/start' && (method === 'GET' || method === 'HEAD')) return new Response(method === 'HEAD' ? null : startHtml, { headers: { 'content-type': 'text/html; charset=utf-8', ...PAGE_HEADERS } });
    if (path === '/manifest.webmanifest' && !url.searchParams.get('f') && !readCookie(request, 'fid')) {
      const page = PAGES[path]; return new Response(page[0], { headers: { 'content-type': page[1], ...PAGE_HEADERS } });
    }

    // Which family? A link's ?f=, else this phone's fid cookie; joining with a code finds it from the code.
    const fromLink = url.searchParams.get('f');
    let fid = FID_RE.test(fromLink || '') ? fromLink : readCookie(request, 'fid');
    if (!FID_RE.test(fid || '')) fid = null;
    let setFid = fid && fid === fromLink;
    if (path === '/api/join' && method === 'POST') {
      if (await tooMany(env, 'join:' + clientKey(request), 15)) return fail('Too many tries. Wait a few minutes and try again.', 429);
      const b = await request.clone().json().catch(() => ({}));
      const row = await env.PLATFORM.prepare('SELECT family_id FROM join_codes WHERE code=?').bind(normalizeCode(b.code)).first();
      if (!row) return fail('That code didn’t match. Check the card and try again.', 403);
      fid = row.family_id; setFid = true;
    }
    // An organizer's sign-in counts only for a family they organize.
    let organizer = false;
    const auth = request.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ')) {
      const account = await organizerFor(env, auth.slice(7));
      if (account) {
        if (!fid) { const m = await env.PLATFORM.prepare("SELECT family_id FROM memberships WHERE account_id=? AND role='organizer' ORDER BY created_at LIMIT 1").bind(account).first(); if (m) { fid = m.family_id; setFid = true; } }
        if (fid) organizer = !!(await env.PLATFORM.prepare("SELECT 1 FROM memberships WHERE account_id=? AND family_id=? AND role='organizer'").bind(account, fid).first());
      }
    }
    if (fid && !(await env.PLATFORM.prepare('SELECT 1 FROM families WHERE id=?').bind(fid).first())) fid = null;
    if (!fid) {
      if (method === 'GET' || method === 'HEAD') { const p = lobbyPage(path); if (p) return p; }
      if (path === '/api/me') return json({ member: false, admin: false, person: null, name: null, olive: false, platform: true });
      if (path.startsWith('/api/') || path.startsWith('/_blob/')) return fail('Open your family’s link, or join with your family code, first.', 401);
      return Response.redirect(url.origin + '/', 302);
    }
    headers.set('x-branch-family', fid);
    if (organizer) headers.set('x-branch-organizer', '1');
    let res = await silo(env, fid).fetch(new Request(request, { headers }));
    if (setFid) { res = new Response(res.body, res); res.headers.append('set-cookie', fidCookie(fid)); }
    return res;
  } catch (err) {
    return fail(err && err.message ? err.message : 'Something went wrong.', 500);
  }
}

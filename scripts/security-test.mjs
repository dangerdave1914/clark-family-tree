// Security, part 1: new family codes, organizer passkeys, limits on tries, the activity log, sign out everywhere.
// Clark tree:  BASE=http://localhost:8787 ADMIN=local-admin-password CODE=TESTCODE node scripts/security-test.mjs
// OneClade:    BASE=http://localhost:8790 PLATFORM=1 node scripts/security-test.mjs
import { SoftPasskey } from './soft-passkey.mjs';
const BASE = process.env.BASE || 'http://localhost:8787', PLATFORM = !!process.env.PLATFORM;
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
class Jar { constructor() { this.c = {}; } add(r) { for (const kv of (r.headers.getSetCookie() || []).map((c) => c.split(';')[0])) { const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) this.c[kv.slice(0, i)] = v; else delete this.c[kv.slice(0, i)]; } return r; } get h() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); } }
const req = async (jar, path, opts = {}) => { const r = await fetch(BASE + path, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(jar ? { cookie: jar.h } : {}) } }); if (jar) jar.add(r); return r; };
const pj = async (jar, path, body, headers = {}, method = 'POST') => { const r = await req(jar, path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const gj = async (jar, path, headers = {}) => { const r = await req(jar, path, { headers }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const member = async (jar) => (await gj(jar, '/api/me')).j.member;
const join = (jar, code) => pj(jar, '/api/join', { code });

let ADMIN, CODE, ORG = new Jar();
if (PLATFORM) {
  const s = await pj(ORG, '/api/platform/signup', { name: 'Ada Hale', email: `sec${Date.now()}@example.com`, password: 'a-long-password-1' });
  ADMIN = s.j.token; CODE = s.j.code;
} else { ADMIN = process.env.ADMIN || 'local-admin-password'; CODE = process.env.CODE || 'TESTCODE'; }
const admin = bearer(ADMIN);

console.log('Family code');
const A = new Jar(); let w = await join(A, CODE); ok(w.status === 200 && (await member(A)), 'a relative joins with the code');
w = await pj(ORG, '/api/admin/family-code', {}, admin); const code2 = w.j.code;
ok(w.status === 200 && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code2 || ''), 'the organizer makes a new family code');
ok((await gj(ORG, '/api/admin/joinlink', admin)).j.code === code2, 'the join card shows the new code');
ok(await member(A), 'family who joined with the old code stay in');
ok((await join(new Jar(), CODE)).status === 403, 'the old code no longer works');
const B = new Jar(); ok((await join(B, code2)).status === 200, 'the new code works');

console.log('Sign everyone out');
const P = new Jar();   // someone signed in as themselves (personal link) before the reset
const tree = (await gj(ORG, '/api/tree', admin)).j;
let pid = Object.keys(tree.people || {})[0];
if (!pid) { await pj(ORG, '/api/admin/write', { ops: [{ op: 'set', col: 'people', id: 'p-nell', data: { first: 'Nell', last: 'Hale' } }] }, admin); pid = Object.keys((await gj(ORG, '/api/tree', admin)).j.people || {})[0]; }
if (pid) {
  const inv = await pj(ORG, '/api/admin/invite', { person: pid }, admin);
  const u = new URL(inv.j.url);
  await pj(P, '/api/claim-invite' + (u.searchParams.get('f') ? '?f=' + u.searchParams.get('f') : ''), { token: u.searchParams.get('t') });
}
ok(!pid || (await gj(P, '/api/me')).j.person === pid, 'a relative is signed in as themselves');
w = await pj(ORG, '/api/admin/family-code', { everyone: true }, admin); const code3 = w.j.code;
ok(w.status === 200 && w.j.everyone, 'the organizer makes a new code and signs everyone out');
ok(!(await member(A)) && !(await member(B)), 'phones that came in with only the code are out');
ok(!pid || (await member(P)), 'someone signed in as themselves stays in');
ok((await join(A, code3)).status === 200 && (await member(A)), 'family get back in with the new code');

console.log('Activity log');
const ev = (await gj(ORG, '/api/admin/events', admin)).j.events || [];
ok(ev.length > 0 && ev.every((e) => /^ev_[A-Za-z0-9]{10,40}$/.test(e.id) && e.at && e.app && e.type && e.severity && e.summary && e.needs), 'events are in the shared Agent Watch format');
ok(ev.some((e) => e.type === 'org.code_rotated' && e.severity === 'warning'), 'signing everyone out is logged as a warning');
ok(!JSON.stringify(ev).includes(code2) && !JSON.stringify(ev).includes(code3), 'no family code ever appears in the log');
ok((await gj(new Jar(), '/api/admin/events')).status === 401, 'the log is for the organizer only');

console.log('Organizer passkeys');
const orgPhone = new SoftPasskey(BASE);
const base = PLATFORM ? '/api/platform/passkey' : '/api/admin/org-passkey';
let o = await pj(ORG, base + '/register-options', {}, admin);
w = await pj(ORG, base + '/register', { id: o.j.id, response: await orgPhone.create(o.j.options), label: 'Test phone' }, admin);
ok(w.status === 200, 'the organizer saves a passkey for organizer sign-in');
const loginBase = PLATFORM ? '/api/platform/passkey' : '/api/org-passkey';
const N = new Jar();
o = await pj(N, loginBase + '/login-options', {});
w = await pj(N, loginBase + '/login', { id: o.j.id, response: await orgPhone.get(o.j.options) });
ok(w.status === 200 && w.j.token, 'they sign in to the organizer page with it');
const tok = w.j.token;
ok((await gj(N, '/api/admin/check', bearer(tok))).status === 200, 'that sign-in opens the organizer page');
// a relative's passkey can't open the organizer page
const rel = new SoftPasskey(BASE), R = new Jar(); await join(R, code3);
o = await pj(R, '/api/passkey/register-options'); await pj(R, '/api/passkey/register', { id: o.j.id, response: await rel.create(o.j.options) });
o = await pj(R, loginBase + '/login-options', {});
w = o.status === 200 ? await pj(R, loginBase + '/login', { id: o.j.id, response: await rel.get({ ...o.j.options, allowCredentials: [] }) }) : { status: 404 };
ok(w.status >= 400, 'a relative’s passkey can’t open the organizer page');
if (!PLATFORM) {
  await pj(N, '/api/admin/signout-organizers', {}, bearer(tok));
  ok((await gj(N, '/api/admin/check', bearer(tok))).status === 401, '“End all organizer sign-ins” ends it');
  ok((await gj(N, '/api/admin/check', admin)).status === 200, 'the organizer key still works (until David replaces it)');
  ok((await gj(N, '/api/admin/check', bearer('x'.repeat(60)))).status === 401, 'a made-up organizer pass doesn’t');
}

console.log('Sign out on all my phones');
if (pid) {
  const P2 = new Jar(); const inv = await pj(ORG, '/api/admin/invite', { person: pid }, admin); const u = new URL(inv.j.url);
  await pj(P2, '/api/claim-invite' + (u.searchParams.get('f') ? '?f=' + u.searchParams.get('f') : ''), { token: u.searchParams.get('t') });
  ok((await gj(P2, '/api/me')).j.person === pid, 'the same person is signed in on a second phone');
  await pj(P, '/api/signout-everywhere', {});
  ok(!(await gj(P, '/api/me')).j.person && !(await gj(P2, '/api/me')).j.person, 'signing out everywhere signs out both phones');
}
console.log('Limits on tries' + (PLATFORM ? ' (front door has its own)' : ''));
if (!PLATFORM) {
  const X = new Jar(); let last;
  for (let i = 0; i < 17; i++) last = await join(X, 'WRONG-' + i);
  ok(last.status === 429, 'after 15 wrong codes, the device must wait');
}

if (!PLATFORM) {
  const ev2 = (await gj(ORG, '/api/admin/events', admin)).j.events || [];
  const cf = ev2.find((e) => e.type === 'auth.code_failures');
  ok(cf && cf.count >= 15 && cf.severity === 'warning', 'wrong codes from one device are one grouped item, raised to a warning');
}
console.log(`\n${pass} passed, ${failures} failed`); process.exit(failures ? 1 : 0);

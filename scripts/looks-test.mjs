// Looks, family news and "Invite cousins".
// Clark tree:   BASE=http://localhost:8787 node scripts/looks-test.mjs   (its .dev.vars: FAMILY_CODE=TESTCODE, ADMIN_TOKEN)
// Platform:     BASE=http://localhost:8790 PLATFORM=1 node scripts/looks-test.mjs
const BASE = process.env.BASE || 'http://localhost:8787', PLATFORM = !!process.env.PLATFORM;
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
class Jar { constructor() { this.c = {}; } add(r) { for (const kv of (r.headers.getSetCookie() || []).map((c) => c.split(';')[0])) { const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) this.c[kv.slice(0, i)] = v; else delete this.c[kv.slice(0, i)]; } return r; } get h() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); } }
const req = async (jar, path, opts = {}) => { const r = await fetch(BASE + path, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(jar ? { cookie: jar.h } : {}) } }); if (jar) jar.add(r); return r; };
const pj = async (jar, path, body, headers = {}) => { const r = await req(jar, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body || {}) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const gj = async (jar, path, headers = {}) => { const r = await req(jar, path, { headers }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const bearer = (t) => ({ authorization: 'Bearer ' + t });

let ADMIN, CODE, FAM = '', ORG = new Jar();
if (PLATFORM) {
  const s = await pj(ORG, '/api/platform/signup', { name: 'Ada Hale', email: `move${Date.now()}@example.com`, password: 'a-long-password-1' });
  ADMIN = s.j.token; CODE = s.j.code; FAM = s.j.family;
} else { ADMIN = process.env.ADMIN || 'local-admin-password'; CODE = process.env.CODE || 'TESTCODE'; }
const admin = bearer(ADMIN), A = PLATFORM ? ORG : null;
const t = Date.now().toString(36);
const S = `p-lk${t}`, J = `p-lj${t}`;
let r = await pj(A, '/api/admin/write', { ops: [
  { col: 'unions', op: 'set', id: `u-lk${t}`, data: { a: J } },
  { col: 'people', op: 'set', id: J, data: { first: 'June', last: 'Hale', born: '1941' } },
  { col: 'people', op: 'set', id: S, data: { first: 'Sam', last: 'Hale', born: '1967', parentUnion: `u-lk${t}` } }] }, admin);
ok(r.status === 200, 'set up Sam and June Hale');
const Sam = new Jar();
{ const j = (await pj(A, '/api/admin/invite', { person: S }, admin)).j; await pj(Sam, '/api/claim-invite' + (FAM ? '?f=' + FAM : ''), { token: new URL(j.url).searchParams.get('t') }); }
ok((await gj(Sam, '/api/me')).j.person === S, 'Sam is signed in as himself');

// Looks
r = await gj(Sam, '/api/prefs'); ok(r.status === 200 && !r.j.prefs.look, 'no look saved yet');
r = await pj(Sam, '/api/prefs', { look: 'sideways' }); ok(r.status === 400, 'only the three looks are allowed');
r = await pj(Sam, '/api/prefs', { look: 'quick' }); ok(r.status === 200, 'Sam picks Quick');
r = await gj(Sam, '/api/prefs'); ok(r.j.prefs.look === 'quick', 'his pick is saved with him');
r = await gj(new Jar(), '/api/prefs'); ok(r.status === 401, 'someone outside the family can’t read looks');

// News
r = await gj(Sam, '/api/news'); ok(r.status === 200 && Array.isArray(r.j.items), 'family news loads');
r = await gj(new Jar(), '/api/news'); ok(r.status === 401, 'news is family only');

// Invite cousins
r = await pj(A, '/api/invite-cousin', {}, admin); ok(r.status === 403, 'an invite needs to come from a named relative');
r = await pj(Sam, '/api/invite-cousin'); const link = r.j.url;
ok(r.status === 200 && /\/invited\?t=/.test(link || '') && r.j.from === 'Sam Hale', 'Sam makes an invite link');
const cousin = new Jar();
let res = await req(cousin, new URL(link).pathname + new URL(link).search);
ok(res.status === 302 && /\/add\?invited=1/.test(res.headers.get('location') || ''), 'the link opens the “add yourself” page');
r = await gj(cousin, '/api/invite-info'); ok(r.j.guest === true && r.j.from === 'Sam Hale', 'it says who invited them');
r = await gj(cousin, '/api/tree'); ok(r.status === 401, 'the cousin can’t see the tree before approval');
r = await gj(cousin, '/api/news'); ok(r.status === 401, 'or the news');
r = await pj(cousin, '/api/submissions', { kind: 'person', first: 'X' }); ok(r.status === 403, 'they can only add themselves');
r = await pj(cousin, '/api/submissions', { kind: 'intake', first: 'Cora', last: 'Hale', born: '1990', submitter: 'Cora Hale' }); ok(r.status === 200, 'Cora adds herself');
let subs = (await gj(A, '/api/admin/submissions', admin)).j;
const mine = (subs.submissions || subs.items || subs || []).find?.((x) => (x.payload && (x.payload.first === 'Cora' || String(x.payload).includes('Cora'))));
ok(mine && JSON.stringify(mine).includes('Sam Hale'), 'the organizer sees she was invited by Sam');
let ev = (await gj(A, '/api/admin/events', admin)).j.events || [];
ok(ev.some((e) => e.type === 'invite.used' && e.needs === 'approve'), 'the organizer is asked to approve');
await pj(cousin, '/api/submissions', { kind: 'intake', first: 'Cora2', submitter: 'x' });
await pj(cousin, '/api/submissions', { kind: 'intake', first: 'Cora3', submitter: 'x' });
r = await pj(cousin, '/api/submissions', { kind: 'intake', first: 'Cora4', submitter: 'x' }); ok(r.status === 401, 'one link is good for three people at most');
res = await req(new Jar(), '/invited?t=nonsense' + (FAM ? '&f=' + FAM : '')); ok(res.status === 302 && /\/join/.test(res.headers.get('location') || ''), 'a wrong link goes to the family-code page');

await pj(A, '/api/admin/write', { ops: [S, J].map((x) => ({ col: 'people', op: 'delete', id: x })) }, admin);
console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

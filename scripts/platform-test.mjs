// End-to-end checks for Branch as a platform (many families), against `wrangler dev --env platform`.
// Run: npx wrangler dev --env platform --port 8790   then   BASE=http://localhost:8790 node scripts/platform-test.mjs
import { createRequire } from 'node:module';
const G = createRequire(import.meta.url)('../public/gedcom.js');
const BASE = process.env.BASE || 'http://localhost:8790';
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
const cookiesOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]);
class Jar { constructor() { this.c = {}; } add(r) { for (const kv of cookiesOf(r)) { const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } return r; } get h() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); } }
const req = async (jar, path, opts = {}) => { const r = await fetch(BASE + path, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(jar ? { cookie: jar.h } : {}) } }); if (jar) jar.add(r); return r; };
const post = (jar, path, body, headers = {}) => req(jar, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const stamp = Date.now();

let r = await req(null, '/'); ok(r.status === 200 && (await r.text()).includes('Start your family’s tree'), 'someone new sees the Branch landing page');
r = await req(null, '/family.css'); ok(r.status === 200 && r.headers.get('content-type').startsWith('text/css'), 'the join page’s stylesheet loads before any family is chosen');
const A = new Jar(), B = new Jar();
r = await post(A, '/api/platform/signup', { name: 'Ada Organizer', email: `ada${stamp}@example.com`, password: 'short' }); ok(r.status === 400, 'a short password is refused');
r = await post(A, '/api/platform/signup', { name: 'Ada Organizer', email: `ada${stamp}@example.com`, password: 'a-long-password-1' });
const a = await r.json(); ok(r.ok && a.token && /^f[0-9a-f]{20}$/.test(a.family) && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(a.code), 'family A signs up and gets its own join code');
ok(A.c.fid === a.family && !!A.c.fam, 'the organizer’s phone is in family A');
r = await post(null, '/api/platform/signup', { name: 'Again', email: `ada${stamp}@example.com`, password: 'a-long-password-1' }); ok(r.status === 409, 'the same email can’t sign up twice');
r = await post(B, '/api/platform/signup', { name: 'Ben Organizer', email: `ben${stamp}@example.com`, password: 'another-password-2' });
const b = await r.json(); ok(r.ok && b.family !== a.family && b.code !== a.code, 'family B signs up separately');

ok((await req(A, '/api/admin/check', { headers: bearer(a.token) })).ok, 'A’s organizer can manage family A');
ok((await req(A, '/api/admin/check', { headers: bearer(b.token) })).status === 401, 'B’s organizer cannot manage family A');
ok((await req(A, '/api/admin/check', { headers: { 'x-branch-organizer': '1', 'x-branch-family': a.family } })).status === 401, 'forged front-door headers give no organizer rights');

// A brings in a tree
const ged = ['0 HEAD', '0 @I1@ INDI', '1 NAME Ezra /Pryor/', '1 BIRT', '2 DATE 1901', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Ada /Lowe/', '1 FAMS @F1@', '0 @I3@ INDI', '1 NAME Nell /Pryor/', '1 FAMC @F1@', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I2@', '1 CHIL @I3@', '0 TRLR'].join('\n');
const g = G.parse(ged), keep = new Set(Object.keys(g.people)), plan = G.plan(g, keep, {});
r = await post(A, '/api/admin/import', { ...plan, filename: 'pryor.ged' }, bearer(a.token)); ok(r.ok && (await r.json()).people === 3, 'A imports three people');
let ta = await (await req(A, '/api/tree')).json(); ok(Object.keys(ta.people).length === 3, 'A’s tree has them');
let tb = await (await req(B, '/api/tree')).json(); ok(Object.keys(tb.people).length === 0, 'B’s tree is still empty');
r = await post(B, '/api/admin/import', { ...plan, filename: 'x.ged' }, bearer(a.token)); ok(r.status === 401, 'A’s organizer sign-in does nothing inside family B');

// a relative of A joins with the code
const R = new Jar();
r = await post(R, '/api/join', { code: 'WRONG-CODE' }); ok(r.status === 403, 'a wrong code is refused');
r = await post(R, '/api/join', { code: a.code.toLowerCase().replace('-', ' ') }); ok(r.ok && R.c.fid === a.family, 'the family code finds family A (case and spaces ignored)');
ok(Object.keys((await (await req(R, '/api/tree')).json()).people).length === 3, 'the relative sees A’s tree');
const Mix = new Jar(); Mix.c = { fid: a.family, fam: B.c.fam };
ok((await req(Mix, '/api/tree')).status === 401, 'B’s membership cookie does not open family A');
const Ghost = new Jar(); Ghost.c = { fid: 'f' + '0'.repeat(20), fam: A.c.fam };
ok((await req(Ghost, '/api/tree')).status === 401, 'a made-up family id opens nothing');

// names stay in their own family
await post(A, '/api/admin/settings', { name: 'The Pryor Family & Kin', short: 'Pryor & Kin', family: 'Pryor' }, bearer(a.token));
ok((await (await req(R, '/')).text()).includes('<h1>The Pryor Family &amp; Kin</h1>'), 'A’s relatives see A’s name');
ok((await (await req(B, '/')).text()).includes('<h1>Our Family Tree</h1>'), 'B still sees its own, unnamed tree');
ok((await (await req(R, '/manifest.webmanifest')).json()).short_name === 'Pryor & Kin', 'A’s home-screen app is named for A');

// photos stay in their own family
const jpg = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='), (c) => c.charCodeAt(0));
r = await req(A, '/api/photos', { method: 'POST', headers: { 'content-type': 'image/jpeg', ...bearer(a.token) }, body: jpg });
const ph = await r.json(); ok(r.ok && ph.id, 'A uploads a photo');
ok((await req(A, '/_blob/' + ph.id, { headers: bearer(a.token) })).ok, 'A can see it');
ok((await req(B, '/_blob/' + ph.id, { headers: bearer(b.token) })).status !== 200, 'B cannot, even knowing its id');

// personal links carry the family
const nell = Object.entries(ta.people).find(([, p]) => p.first === 'Nell')[0];
r = await post(A, '/api/admin/invite', { person: nell }, bearer(a.token)); const inv = await r.json();
ok(inv.url && inv.url.includes('&f=' + a.family), 'a personal link names its family');
const N = new Jar(); const u = new URL(inv.url); await req(N, u.pathname + u.search);
r = await post(N, '/api/claim-invite', { token: u.searchParams.get('t') }); ok(r.ok, 'Nell’s phone claims the link');
const me = await (await req(N, '/api/me')).json(); ok(me.member && me.person === nell, 'Nell is signed in as herself, in family A');

// signing in and out
r = await post(null, '/api/platform/login', { email: `ada${stamp}@example.com`, password: 'wrong-password' }); ok(r.status === 401, 'a wrong password is refused');
const A2 = new Jar(); r = await post(A2, '/api/platform/login', { email: `ADA${stamp}@example.com`, password: 'a-long-password-1' }); const a2 = await r.json();
ok(r.ok && a2.family === a.family && A2.c.fid === a.family && !!A2.c.fam, 'the organizer signs in on another phone and lands in family A');
await post(null, '/api/platform/logout', {}, bearer(a.token));
ok((await req(A, '/api/admin/check', { headers: bearer(a.token) })).status === 401, 'after signing out, that sign-in no longer works');
ok((await req(A2, '/api/admin/check', { headers: bearer(a2.token) })).ok, 'the other phone stays signed in');
let blocked = false; for (let i = 0; i < 10; i++) { r = await post(null, '/api/platform/login', { email: `ben${stamp}@example.com`, password: 'guess-' + i }); if (r.status === 429) { blocked = true; break; } }
ok(blocked, 'repeated wrong passwords are slowed down');

console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

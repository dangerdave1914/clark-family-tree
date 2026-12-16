// Passkey checks against the platform (`wrangler dev --env platform --port 8790`), using a software passkey.
// Run: BASE=http://localhost:8790 node scripts/passkey-test.mjs
import { createRequire } from 'node:module';
import { SoftPasskey } from './soft-passkey.mjs';
const G = createRequire(import.meta.url)('../public/gedcom.js');
const BASE = process.env.BASE || 'http://localhost:8790';
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
class Jar { constructor() { this.c = {}; } add(r) { for (const kv of (r.headers.getSetCookie() || []).map((c) => c.split(';')[0])) { const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) this.c[kv.slice(0, i)] = v; else delete this.c[kv.slice(0, i)]; } return r; } get h() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); } }
const req = async (jar, path, opts = {}) => { const r = await fetch(BASE + path, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(jar ? { cookie: jar.h } : {}) } }); if (jar) jar.add(r); return r; };
const post = (jar, path, body, headers = {}) => req(jar, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
const pj = async (jar, path, body, headers) => { const r = await post(jar, path, body, headers); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const stamp = Date.now();

async function save(jar, phone) {
  const o = await pj(jar, '/api/passkey/register-options'); if (o.status !== 200) return o;
  return pj(jar, '/api/passkey/register', { id: o.j.id, response: await phone.create(o.j.options) });
}
async function signIn(jar, phone, tweak) {
  const o = await pj(jar, '/api/passkey/login-options');
  let resp = await phone.get(o.j.options); if (tweak) resp = tweak(resp);
  return pj(jar, '/api/passkey/login', { id: o.j.id, response: resp });
}
async function confirm(jar, phone) {
  const o = await pj(jar, '/api/passkey/check-options'); if (o.status !== 200) return o;
  return pj(jar, '/api/passkey/check', { id: o.j.id, response: await phone.get(o.j.options) });
}
const plan = { title: 'The land on Hwy 80', recipientText: 'Nell', kind: 'land', timing: 'after' };

// A family with three people; Nell gets a personal link.
const O = new Jar();
let r = await post(O, '/api/platform/signup', { name: 'Ada Organizer', email: `pk${stamp}@example.com`, password: 'a-long-password-1' });
const a = await r.json();
const ged = ['0 HEAD', '0 @I1@ INDI', '1 NAME Ezra /Pryor/', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Ada /Lowe/', '1 FAMS @F1@', '0 @I3@ INDI', '1 NAME Nell /Pryor/', '1 FAMC @F1@', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I2@', '1 CHIL @I3@', '0 TRLR'].join('\n');
const g = G.parse(ged);
await post(O, '/api/admin/import', { ...G.plan(g, new Set(Object.keys(g.people)), {}), filename: 'p.ged' }, bearer(a.token));
const tree = await (await req(O, '/api/tree', { headers: bearer(a.token) })).json();
const nell = Object.entries(tree.people).find(([, p]) => p.first === 'Nell')[0];
const link = async () => { const j = await (await post(O, '/api/admin/invite', { person: nell }, bearer(a.token))).json(); return new URL(j.url).searchParams.get('t'); };
const N = new Jar(); await post(N, '/api/claim-invite?f=' + a.family, { token: await link() });
const nellsPhone = new SoftPasskey(BASE);

console.log('Before a passkey');
let me = await (await req(N, '/api/me')).json();
ok(me.person === nell && me.passkey && me.passkey.mine === 0, 'Nell is signed in by her personal link, with no passkey yet');
let w = await pj(N, '/api/private', plan); ok(w.status === 403 && w.j.code === 'passkey-setup', 'saving a private plan asks her to save a passkey first');
let v = await (await req(N, '/api/private')).json(); ok(v.locked === 'passkey-setup' && v.mine.length === 0, 'her private plans show as locked');

console.log('Saving a passkey');
w = await save(N, nellsPhone); ok(w.status === 200 && w.j.personal && w.j.synced, 'Nell saves a passkey (bound to her, synced to her phone account)');
me = await (await req(N, '/api/me')).json(); ok(me.passkey.mine === 1 && me.passkey.fresh, 'that counts as confirming it’s her for the next 15 minutes');
w = await pj(N, '/api/private', plan); ok(w.status === 200, 'now she can save a private plan');
v = await (await req(N, '/api/private')).json(); ok(!v.locked && v.mine.length === 1, 'and see it');
w = await confirm(N, nellsPhone); ok(w.status === 200 && w.j.until > Date.now(), '“Confirm it’s you” works with her passkey');

console.log('The organizer is shut out');
const X = new Jar(); await post(X, '/api/claim-invite?f=' + a.family, { token: await link() });
me = await (await req(X, '/api/me')).json(); ok(me.person === nell && !me.passkey.fresh, 'a fresh personal link for Nell still signs a phone in as her');
v = await (await req(X, '/api/private')).json(); ok(v.locked === 'passkey-check' && v.mine.length === 0, '…but her plans stay locked on that phone');
w = await pj(X, '/api/private', plan); ok(w.status === 403 && w.j.code === 'passkey-check', '…it can’t add or change her plans');
w = await pj(X, '/api/passkey/register-options'); ok(w.status === 403 && w.j.code === 'passkey-check', '…and it can’t add its own passkey for her');
const strangerPhone = new SoftPasskey(BASE);
w = await pj(X, '/api/passkey/check-options'); const sp = await strangerPhone.create({ rp: { id: 'localhost' }, user: { id: 'eA' }, challenge: 'x' });
w = await pj(X, '/api/passkey/check', { id: w.j.id, response: await strangerPhone.get({ challenge: w.j.options.challenge, rpId: 'localhost' }) });
ok(w.status === 404 || w.status === 401 || w.status === 403, 'another device’s passkey can’t confirm it’s Nell');

console.log('Removing a person');
await post(O, '/api/admin/write', { ops: [{ col: 'people', op: 'set', id: 'p-fake', data: { first: 'Nell', last: 'Copy' } }] }, bearer(a.token));
const F = new Jar(); const ft = (await (await post(O, '/api/admin/invite', { person: 'p-fake' }, bearer(a.token))).json()).url;
await post(F, '/api/claim-invite?f=' + a.family, { token: new URL(ft).searchParams.get('t') });
const orgPhone = new SoftPasskey(BASE); w = await save(F, orgPhone); ok(w.status === 200 && w.j.personal, '(a passkey saved on a made-up duplicate of Nell)');
await post(O, '/api/admin/write', { ops: [{ col: 'people', op: 'delete', id: 'p-fake' }] }, bearer(a.token));
w = await signIn(new Jar(), orgPhone); ok(w.status === 404, 'when that person is removed from the tree, their passkey stops working');

console.log('A new phone, no code');
const P = new Jar();
w = await signIn(P, nellsPhone); ok(w.status === 200 && w.j.person === nell, 'on a brand-new phone, Nell signs in with her synced passkey from the Branch front page');
ok(P.c.fid === a.family && !!P.c.fam && !!P.c.who, 'the passkey itself told Branch which family she’s in');
ok(Object.keys((await (await req(P, '/api/tree')).json()).people).length === 3, 'she sees her family’s tree');
v = await (await req(P, '/api/private')).json(); ok(!v.locked && v.mine.length === 1, 'and her plans are open, because she just used her passkey');

console.log('Attacks');
let o = await pj(null, '/api/passkey/login-options'); const resp = await nellsPhone.get(o.j.options);
w = await pj(new Jar(), '/api/passkey/login', { id: o.j.id, response: resp }); ok(w.status === 200, '(a normal sign-in)');
w = await pj(new Jar(), '/api/passkey/login', { id: o.j.id, response: resp }); ok(w.status === 400, 'replaying the same sign-in is refused');
w = await signIn(new Jar(), new Proxy(nellsPhone, {}), (x) => ({ ...x, response: { ...x.response, signature: x.response.signature.slice(0, -4) + 'AAAA' } }));
ok(w.status === 401, 'a tampered signature is refused');
const evil = new SoftPasskey('https://evil.example'); evil.creds = nellsPhone.creds;
o = await pj(null, '/api/passkey/login-options'); w = await pj(new Jar(), '/api/passkey/login', { id: o.j.id, response: await evil.get({ ...o.j.options, rpId: 'localhost' }) });
ok(w.status === 401, 'a sign-in made on a look-alike site is refused');
nellsPhone.uv = false; w = await signIn(new Jar(), nellsPhone); nellsPhone.uv = true;
ok(w.status === 401, 'a passkey used without Face ID / fingerprint / PIN is refused');
const B = new Jar(); const b = await (await post(B, '/api/platform/signup', { name: 'Ben', email: `pkb${stamp}@example.com`, password: 'another-password-2' })).json();
w = await signIn(new Jar(), nellsPhone, (x) => ({ ...x, response: { ...x.response, userHandle: Buffer.from(b.family + '.x').toString('base64url') } }));
ok(w.status === 404 && w.j.code === 'unknown-passkey', 'pointing Nell’s passkey at another family finds nothing there');
w = await signIn(new Jar(), nellsPhone, (x) => ({ ...x, response: { ...x.response, userHandle: Buffer.from('nonsense').toString('base64url') } }));
ok(w.status === 404, 'a passkey that names no family is refused');

console.log('Family-only passkey');
const R = new Jar(); await post(R, '/api/join', { code: a.code }); const cousinPhone = new SoftPasskey(BASE);
w = await save(R, cousinPhone); ok(w.status === 200 && !w.j.personal, 'a cousin who joined with the code saves a passkey (family only)');
const R2 = new Jar(); w = await signIn(R2, cousinPhone); me = await (await req(R2, '/api/me')).json();
ok(w.status === 200 && me.member && !me.person, 'on another phone it gets the cousin into the family, with no code');
w = await pj(R2, '/api/passkey/check-options'); ok(w.status === 403, 'a family-only passkey opens nobody’s estate');

console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

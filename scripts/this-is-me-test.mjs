// "This is me": a relative who joined with the family code ties their passkey to themselves through the add-yourself form.
// Run against the platform: BASE=http://localhost:8790 node scripts/this-is-me-test.mjs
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
const gj = async (jar, path, headers) => { const r = await req(jar, path, { headers }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const stamp = Date.now();
async function save(jar, phone) { const o = await pj(jar, '/api/passkey/register-options'); if (o.status !== 200) return o; return pj(jar, '/api/passkey/register', { id: o.j.id, response: await phone.create(o.j.options) }); }
async function signIn(jar, phone) { const o = await pj(jar, '/api/passkey/login-options'); return pj(jar, '/api/passkey/login', { id: o.j.id, response: await phone.get(o.j.options) }); }
async function confirm(jar, phone) { const o = await pj(jar, '/api/passkey/check-options'); if (o.status !== 200) return o; return pj(jar, '/api/passkey/check', { id: o.j.id, response: await phone.get(o.j.options) }); }
const intake = (jar, person, extra = {}) => pj(jar, '/api/submissions', { kind: 'intake', submitter: `${person.first} ${person.last}`, helper: false, person, parents: [], ...extra });

const O = new Jar();
const a = await (await post(O, '/api/platform/signup', { name: 'Ada Organizer', email: `me${stamp}@example.com`, password: 'a-long-password-1' })).json();
const ged = ['0 HEAD', '0 @I1@ INDI', '1 NAME Ezra /Pryor/', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Ada /Lowe/', '1 FAMS @F1@', '0 @I3@ INDI', '1 NAME Nell /Pryor/', '1 FAMC @F1@', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I2@', '1 CHIL @I3@', '0 TRLR'].join('\n');
const g = G.parse(ged);
await post(O, '/api/admin/import', { ...G.plan(g, new Set(Object.keys(g.people)), {}), filename: 'p.ged' }, bearer(a.token));
const tree = await (await req(O, '/api/tree', { headers: bearer(a.token) })).json();
const nell = Object.entries(tree.people).find(([, p]) => p.first === 'Nell')[0];
const ezra = Object.entries(tree.people).find(([, p]) => p.first === 'Ezra')[0];
const approve = async (id) => pj(O, `/api/admin/submissions/${id}/approve`, {}, bearer(a.token));

console.log('Already on the tree: Nell joins with the code and saves a passkey');
const N = new Jar(), nPhone = new SoftPasskey(BASE);
await post(N, '/api/join', { code: a.code });
let me = (await gj(N, '/api/me')).j; ok(me.member && !me.person && me.link && !me.link.ready, 'a code-only phone is family but not anyone yet');
let w = await save(N, nPhone); ok(w.status === 200 && !w.j.personal && N.c.pkc, 'the passkey is saved, not tied to anyone, and the phone gets a ticket');
me = (await gj(N, '/api/me')).j; ok(me.link.ready && !me.link.pending, 'the phone is ready for “This is me”');
w = await gj(N, '/api/olive/link'); ok(w.status === 403, 'Olive stays shut while she isn’t anyone');
w = await intake(N, { first: 'Nell', last: 'Pryor', born: '1990' }, { claim: nell }); ok(w.status === 200, 'she sends “Is this you? Yes”');
me = (await gj(N, '/api/me')).j; ok(!me.person && me.link.pending, 'waiting for the organizer');
let subs = (await gj(O, '/api/admin/submissions', bearer(a.token))).j.submissions;
const sN = subs.find((s) => s.payload.claim === nell); ok(sN && sN.passkey, 'the organizer sees that it carries her passkey');
w = await approve(sN.id); ok(w.status === 200 && w.j.person === nell, 'approved into her existing entry (no second Nell)');
me = (await gj(N, '/api/me')).j; ok(me.person === nell && N.c.who && !N.c.pkc, 'her phone now opens as Nell, and the ticket is used up');
ok(me.passkey.mine === 1 && !me.passkey.fresh, 'her passkey is hers; her estate still asks for it');
w = await gj(N, '/api/olive/link'); ok(w.status === 403 && w.j.code === 'passkey-check', 'Olive asks for the passkey');
w = await confirm(N, nPhone); ok(w.status === 200, 'she confirms with her passkey');
w = await gj(N, '/api/olive/link'); ok(w.status === 200 && /\/enter\?p=/.test(w.j.url), 'and Olive opens for her');
const N2 = new Jar(); w = await signIn(N2, nPhone); ok(w.status === 200 && w.j.person === nell, 'on a new phone her passkey signs her in as Nell');

console.log('Not on the tree yet: Tom adds himself (he already had a passkey from before)');
const T = new Jar(), tPhone = new SoftPasskey(BASE);
await post(T, '/api/join', { code: a.code }); await save(T, tPhone);
const T2 = new Jar(); w = await signIn(T2, tPhone); ok(w.status === 200 && !w.j.person && T2.c.pkc, 'signing in with a passkey that isn’t tied to anyone gives that phone a ticket too');
w = await intake(T2, { first: 'Tom', last: 'Pryor', born: '1992' }, { parents: [ezra], father: ezra }); ok(w.status === 200, 'Tom adds himself, son of Ezra');
subs = (await gj(O, '/api/admin/submissions', bearer(a.token))).j.submissions;
const sT = subs.find((s) => s.payload.person && s.payload.person.first === 'Tom');
w = await approve(sT.id); const tom = w.j.person; ok(w.status === 200 && tom && tom !== nell, 'approved as a new person');
me = (await gj(T2, '/api/me')).j; ok(me.person === tom && me.name === 'Tom Pryor', 'that phone opens as Tom');

console.log('Safety');
const M = new Jar(), mPhone = new SoftPasskey(BASE);
await post(M, '/api/join', { code: a.code }); await save(M, mPhone);
w = await intake(M, { first: 'Nell', last: 'Pryor' }, { claim: nell });
subs = (await gj(O, '/api/admin/submissions', bearer(a.token))).j.submissions;
await approve(subs.find((s) => s.payload.claim === nell).id);
me = (await gj(M, '/api/me')).j; ok(!me.person, 'someone else claiming Nell, even if approved by mistake, can’t take over a person who already has a passkey');
const H = new Jar(), hPhone = new SoftPasskey(BASE);
await post(H, '/api/join', { code: a.code }); await save(H, hPhone);
w = await pj(H, '/api/submissions', { kind: 'intake', submitter: 'Helper Hal', helper: true, person: { first: 'Grandma', last: 'Pryor' }, parents: [] });
subs = (await gj(O, '/api/admin/submissions', bearer(a.token))).j.submissions;
const sH = subs.find((s) => s.payload.person && s.payload.person.first === 'Grandma'); ok(sH && !sH.passkey, 'adding someone else (helping) never carries the helper’s passkey');
await approve(sH.id); me = (await gj(H, '/api/me')).j; ok(!me.person, '…so the helper isn’t turned into Grandma');
const Z = new Jar(); await post(Z, '/api/join', { code: a.code });
w = await intake(Z, { first: 'Zed', last: 'Pryor' }); subs = (await gj(O, '/api/admin/submissions', bearer(a.token))).j.submissions;
ok(!subs.find((s) => s.payload.person && s.payload.person.first === 'Zed').passkey, 'a phone without a passkey sends the form as before, with nothing to tie');
console.log('Signing out');
w = await pj(Z, '/api/signout-me?all=1'); me = (await gj(Z, '/api/me')).j; ok(w.status === 200 && !me.member, 'a code-only phone can sign out all the way');
w = await signIn(Z, nPhone); me = (await gj(Z, '/api/me')).j; ok(me.person === nell, 'and then sign in with a passkey as the person it belongs to');
console.log(`\n${pass} passed, ${failures} failed`); process.exit(failures ? 1 : 0);

// Olive for every OneClade family: platform (`wrangler dev --env platform --port 8790 --var OLIVE_URL:http://localhost:8788`)
// plus Olive (`wrangler dev --port 8788`, PLATFORM_GATE binding connected). Run: node scripts/olive-platform-test.mjs
import { createRequire } from 'node:module';
import { SoftPasskey } from './soft-passkey.mjs';
const G = createRequire(import.meta.url)('../public/gedcom.js');
const BASE = process.env.BASE || 'http://localhost:8790', OLIVE = process.env.OLIVE || 'http://localhost:8788';
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
class Jar { constructor() { this.c = {}; } add(r) { for (const kv of (r.headers.getSetCookie() || []).map((c) => c.split(';')[0])) { const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } return r; } get h() { return Object.entries(this.c).map(([k, v]) => k + '=' + v).join('; '); } }
const req = async (jar, url, opts = {}) => { const r = await fetch(url, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), ...(jar ? { cookie: jar.h } : {}) } }); if (jar) jar.add(r); return r; };
const post = (jar, path, body, headers = {}) => req(jar, BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
const bearer = (t) => ({ authorization: 'Bearer ' + t });
const stamp = Date.now();

async function family(label, ged) {
  const O = new Jar();
  const f = await (await post(O, '/api/platform/signup', { name: label, email: `${label.toLowerCase()}${stamp}@example.com`, password: 'a-long-password-' + label })).json();
  const g = G.parse(ged);
  await post(O, '/api/admin/import', { ...G.plan(g, new Set(Object.keys(g.people)), {}), filename: label + '.ged' }, bearer(f.token));
  return { ...f, O };
}
async function personalPhone(f, person) {
  const j = await (await post(f.O, '/api/admin/invite', { person }, bearer(f.token))).json();
  const P = new Jar();
  await post(P, '/api/claim-invite?f=' + f.family, { token: new URL(j.url).searchParams.get('t') });
  const phone = new SoftPasskey(BASE);
  const o = await (await post(P, '/api/passkey/register-options')).json();
  await post(P, '/api/passkey/register', { id: o.id, response: await phone.create(o.options) });
  return P;
}
async function intoOlive(P) {
  const r = await req(P, BASE + '/api/olive/link'); const j = await r.json();
  if (!r.ok) return { error: j.error, status: r.status };
  const Ol = new Jar(); const e = await req(Ol, j.url);
  return { Ol, url: j.url, status: e.status, location: e.headers.get('location') };
}

const gedA = ['0 HEAD', '0 @I1@ INDI', '1 NAME Ezra /Pryor/', '1 FAMS @F1@', '0 @I2@ INDI', '1 NAME Ada /Lowe/', '1 FAMS @F1@', '0 @I3@ INDI', '1 NAME Nell /Pryor/', '1 FAMC @F1@', '0 @F1@ FAM', '1 HUSB @I1@', '1 WIFE @I2@', '1 CHIL @I3@', '0 TRLR'].join('\n');
const gedB = ['0 HEAD', '0 @I1@ INDI', '1 NAME Otto /Vance/', '0 TRLR'].join('\n');

console.log('A family on oneclade.com opens Olive');
const A = await family('Ana', gedA);
const treeA = await (await req(A.O, BASE + '/api/tree', { headers: bearer(A.token) })).json();
const nell = Object.entries(treeA.people).find(([, p]) => p.first === 'Nell')[0];
const me = await (await req(null, BASE + '/api/me?f=' + A.family)).json();
const N = await personalPhone(A, nell);
ok((await (await req(N, BASE + '/api/me')).json()).olive === true, 'Olive shows as connected for a platform family');
const a = await intoOlive(N);
ok(a.Ol && /^http:\/\/localhost:8788\/enter\?p=[A-Za-z0-9_-]{40,}/.test(a.url) && a.status === 302 && a.location === '/', 'Nell gets a one-use pass and lands in Olive signed in');
const olMe = await (await req(a.Ol, OLIVE + '/api/me')).json();
ok(olMe.person === nell && /Nell/.test(olMe.name) && olMe.treeUrl === BASE, 'Olive knows it’s Nell, from her family on OneClade');
const oTree = await (await req(a.Ol, OLIVE + '/api/tree')).json();
ok(oTree.treeId === A.family && Object.keys(oTree.people || {}).length === 3, 'Olive reads her family’s tree (3 people) through the private gate');
ok(!JSON.stringify(oTree).includes('notes') && !JSON.stringify(oTree).includes('photo'), 'only the family’s shape reaches Olive');
const sc = await req(a.Ol, OLIVE + '/api/scenarios', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Lake lot to the kids', data: { recipients: [], method: 'stirpes', gone: [] } }) });
ok(sc.ok, 'Nell saves a plan in Olive');

console.log('Passes');
const again = await req(new Jar(), a.url); ok(again.status === 302 && /signed-out/.test(again.headers.get('location') || ''), 'the same pass doesn’t work twice');
const forged = await req(new Jar(), OLIVE + '/enter?p=' + 'x'.repeat(64)); ok(/signed-out/.test(forged.headers.get('location') || ''), 'a made-up pass gets nothing');
const noPk = new Jar(); { const j = await (await post(A.O, '/api/admin/invite', { person: nell }, bearer(A.token))).json(); await post(noPk, '/api/claim-invite?f=' + A.family, { token: new URL(j.url).searchParams.get('t') }); }
const r0 = await req(noPk, BASE + '/api/olive/link'); ok(r0.status === 403, 'a phone without Nell’s passkey can’t get her a pass (organizer shut out)');

console.log('Another family, even with a copied person id');
const B = await family('Ben', gedB);
await post(B.O, '/api/admin/write', { ops: [{ col: 'people', op: 'set', id: nell, data: { first: 'Nell', last: 'Copy' } }] }, bearer(B.token));
const NB = await personalPhone(B, nell);
const b = await intoOlive(NB);
ok(b.Ol && b.status === 302, 'family B’s “Nell” (same id, on purpose) gets into Olive');
const bTree = await (await req(b.Ol, OLIVE + '/api/tree')).json();
ok(bTree.treeId === B.family && Object.keys(bTree.people).length === 2 && !Object.values(bTree.people).some((p) => p.first === 'Ezra'), 'she sees only family B’s tree');
const bPlans = await (await req(b.Ol, OLIVE + '/api/scenarios')).json();
ok(Array.isArray(bPlans.scenarios || bPlans) && !JSON.stringify(bPlans).includes('Lake lot'), 'and none of family A’s Nell’s plans');
const aPlans = await (await req(a.Ol, OLIVE + '/api/scenarios')).json();
ok(JSON.stringify(aPlans).includes('Lake lot'), 'family A’s Nell still has hers');

console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

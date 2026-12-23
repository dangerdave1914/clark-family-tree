// "Move someone": a relative fixes a mix-up by dragging a person; the organizer can keep it or put it back.
// Clark tree:   BASE=http://localhost:8787 node scripts/move-test.mjs   (its .dev.vars: FAMILY_CODE=TESTCODE, ADMIN_TOKEN)
// Platform:     BASE=http://localhost:8790 PLATFORM=1 node scripts/move-test.mjs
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
const id = (n) => `p-mv${n}${t}`, U = (n) => `u-mv${n}${t}`;
const W = id('w'), J = id('j'), S = id('s'), R = id('r'), I = id('i');
// The mix-up: June is the mother of Sam, Ruth and Ida; Walter was added as Sam's son by mistake.
const ops = [
  { col: 'people', op: 'set', id: W, data: { first: 'Walter', last: 'Hale', born: '1938' } },
  { col: 'people', op: 'set', id: J, data: { first: 'June', last: 'Hale', born: '1941' } },
  { col: 'unions', op: 'set', id: U('j'), data: { a: J } },
  { col: 'unions', op: 'set', id: U('s'), data: { a: S } },
  { col: 'people', op: 'set', id: S, data: { first: 'Sam', last: 'Hale', born: '1967', parentUnion: U('j') } },
  { col: 'people', op: 'set', id: R, data: { first: 'Ruth', last: 'Hale', born: '1964', parentUnion: U('j') } },
  { col: 'people', op: 'set', id: I, data: { first: 'Ida', last: 'Hale', born: '1970', parentUnion: U('j') } },
];
let r = await pj(A, '/api/admin/write', { ops: ops.slice(0, 4) }, admin); ok(r.status === 200, 'set up the Hale family');
r = await pj(A, '/api/admin/write', { ops: ops.slice(4) }, admin);
await pj(A, '/api/admin/write', { ops: [{ col: 'people', op: 'update', id: W, data: { parentUnion: U('s') } }] }, admin);
const tree = async () => (await gj(A, '/api/tree', admin)).j;
const parentsOf = (tr, p) => { const u = tr.unions[tr.people[p].parentUnion || tr.people[p].parent_union]; return u ? [u.a, u.b].filter(Boolean).sort() : []; };
let tr = await tree();
ok(parentsOf(tr, W).includes(S), 'to start, Walter is wrongly recorded as Sam’s son');

// Sam, signed in on his own phone
const Sam = new Jar();
{ const j = (await pj(A, '/api/admin/invite', { person: S }, admin)).j; await pj(Sam, '/api/claim-invite' + (FAM ? '?f=' + FAM : ''), { token: new URL(j.url).searchParams.get('t') }); }
ok((await gj(Sam, '/api/me')).j.person === S, 'Sam is signed in as himself');
const stranger = new Jar();
r = await pj(stranger, '/api/move', { person: W, target: S, rel: 'parent' }); ok(r.status === 401, 'someone outside the family can’t move anyone');

r = await pj(Sam, '/api/move/preview', { person: W, target: S, rel: 'parent' });
const st = r.j.story || {};
ok(r.status === 200 && r.j.preview, 'Sam previews dropping Walter above himself');
ok(st.children && st.children.gained.map((x) => x.name).sort().join() === 'Ida Hale,Ruth Hale,Sam Hale', 'the preview says Walter becomes the parent of Sam, Ruth and Ida');
ok(st.parents && st.parents.lost.some((x) => x.id === S), 'and that he is no longer Sam’s child');
tr = await tree(); ok(parentsOf(tr, W).includes(S), 'a preview changes nothing on the tree');

r = await pj(Sam, '/api/move', { person: W, target: S, rel: 'parent' }); const mv = r.j.id;
ok(r.status === 200 && /^mv-/.test(mv || ''), 'Sam says yes: the move is made');
tr = await tree();
ok(parentsOf(tr, S).join() === [J, W].sort().join() && parentsOf(tr, R).join() === [J, W].sort().join(), 'Walter and June are now the parents of Sam and Ruth');
ok(parentsOf(tr, W).length === 0, 'Walter no longer has Sam as a parent');
let ev = (await gj(A, '/api/admin/events', admin)).j.events || [];
ok(ev.some((e) => e.type === 'tree.move' && e.needs === 'review' && /Sam Hale moved Walter Hale/.test(e.summary)), 'the organizer is told: “Sam Hale moved Walter Hale”');
let list = (await gj(A, '/api/admin/moves', admin)).j.moves || [];
ok(list[0] && list[0].id === mv && list[0].status === 'applied' && list[0].by === 'Sam Hale', 'it is in the organizer’s changes to look at');
r = await gj(Sam, '/api/admin/moves'); ok(r.status === 401, 'a relative can’t see the organizer’s list');

r = await pj(Sam, `/api/move/${mv}/undo`); ok(r.status === 200, 'Sam can undo his own move');
tr = await tree(); ok(parentsOf(tr, W).includes(S) && parentsOf(tr, S).join() === J, 'undo puts back exactly how it was');
r = await pj(Sam, '/api/move', { person: W, target: S, rel: 'parent' }); const mv2 = r.j.id; ok(r.status === 200, 'Sam makes the move again');
const Ruth = new Jar();
{ const j = (await pj(A, '/api/admin/invite', { person: R }, admin)).j; await pj(Ruth, '/api/claim-invite' + (FAM ? '?f=' + FAM : ''), { token: new URL(j.url).searchParams.get('t') }); }
r = await pj(Ruth, `/api/move/${mv2}/undo`); ok(r.status === 403, 'another relative can’t undo Sam’s move');
r = await pj(A, `/api/admin/moves/${mv2}/keep`, {}, admin); ok(r.status === 200, 'the organizer taps “Looks right”');
list = (await gj(A, '/api/admin/moves', admin)).j.moves || []; ok(list.find((x) => x.id === mv2).status === 'kept', 'and it shows as kept');

const before = JSON.stringify(await tree());
r = await pj(Sam, '/api/move', { person: J, target: S, rel: 'child' }); ok(r.status === 200, 'June can be moved to Sam’s child (her old link to Sam is taken away first)');
const mv3 = r.j.id;
r = await pj(A, `/api/admin/moves/${mv3}/undo`, {}, admin); ok(r.status === 200, 'the organizer taps “Put it back”');
ok(JSON.stringify(await tree()) === before, 'putting it back leaves the tree exactly as before');
r = (await gj(Sam, '/api/move/mine')).j.moves || []; ok(r.find((x) => x.id === mv3 && x.status === 'undone' && x.doneBy === 'organizer'), 'Sam’s phone can see the organizer put his change back');
r = await pj(Sam, '/api/move', { person: S, target: W, rel: 'child' }); ok(r.status === 200 && r.j.ok, 'dropping Sam below his father again is fine (nothing changes)');
r = await pj(Sam, '/api/move', { person: I, target: S, rel: 'parent' }); ok(r.status === 400 && /two parents/.test(r.j.error || ''), 'a move that would give Sam a third parent is refused in plain words');
ok(JSON.stringify(await tree()) === before, 'and the refused move changed nothing');

// Undo refuses when the same links were changed since, rather than wipe out someone else's fix
r = await pj(Sam, '/api/move', { person: I, target: J, rel: 'spouse' }); const mv4 = r.j.id; ok(r.status === 200, 'a spouse move is made');
await pj(A, '/api/admin/write', { ops: [{ col: 'people', op: 'update', id: I, data: { parentUnion: null } }] }, admin);
r = await pj(A, `/api/admin/moves/${mv4}/undo`, {}, admin); ok(r.status === 409, 'putting it back is refused once those links were changed by hand');

await pj(A, '/api/admin/write', { ops: [W, J, S, R, I].map((x) => ({ col: 'people', op: 'delete', id: x })) }, admin);
console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

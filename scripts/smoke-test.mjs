// End-to-end check against a running `wrangler dev` (default http://localhost:8787).
// Uses the codes in .dev.vars. Run: npm run dev  (in one terminal), then npm test.
import { SoftPasskey } from './soft-passkey.mjs';
const BASE = process.env.BASE || 'http://localhost:8787';
const CODE = process.env.FAMILY_CODE || 'TESTCODE', ADMIN = process.env.ADMIN_TOKEN || 'local-admin-password';
let pass = 0, failures = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
const j = (r) => r.json();
const admin = { authorization: 'Bearer ' + ADMIN };

let r = await fetch(BASE + '/api/tree'); ok(r.status === 401, 'tree is closed without the family link');
r = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'WRONG' }) });
ok(r.status === 403, 'wrong family code is refused');
r = await fetch(BASE + '/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: ' testcode ' }) });
const cookie = (r.headers.get('set-cookie') || '').split(';')[0]; ok(r.ok && cookie.startsWith('fam='), 'family code works (case and spaces ignored)');
const fam = { cookie };
const t0 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
ok(Object.keys(t0.people).length === 44 && Object.keys(t0.unions).length === 7, 'tree has 44 people and 7 marriages');
ok(t0.people['p-madison-clark'].parentUnion === 'u-anthony-mary', 'Madison is under Anthony & Mary');

r = await fetch(BASE + '/api/admin/submissions', { headers: fam }); ok(r.status === 401, 'family link cannot reach organizer pages');
r = await fetch(BASE + '/api/admin/write', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ col: 'people', op: 'delete', id: 'p-madison-clark' }] }) });
ok(r.status === 401, 'family link cannot delete anyone');

// tiny valid JPEG
const jpg = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='), (c) => c.charCodeAt(0));
r = await fetch(BASE + '/api/photos', { method: 'POST', headers: { ...fam, 'content-type': 'image/jpeg' }, body: jpg });
const ph = await r.json(); ok(r.ok && ph.id, 'photo uploads');
r = await fetch(BASE + '/_blob/' + ph.id, { headers: fam }); ok(r.status === 404, 'unapproved photo is hidden from family');
r = await fetch(BASE + '/api/photos', { method: 'POST', headers: { ...fam, 'content-type': 'text/html' }, body: '<script>' }); ok(r.status === 400, 'non-image upload refused');

const intake = { kind: 'intake', submitter: 'Test Helper', helper: true,
  person: { first: 'Test', last: 'Grandchild', born: '1990', photo: ph.id },
  parents: ['p-betty-clark'], mother: 'p-betty-clark', father: null, fatherText: 'John Doe', spouse: 'p-centennial-clark',
  heirloom: { title: 'Pocket watch', story: 'Came from Vredenburgh.', photo: null } };
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify(intake) });
const sub = await r.json(); ok(r.ok && sub.id, 'guided entry is accepted for review');
const t1 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
ok(Object.keys(t1.people).length === 44, 'nothing appears on the tree before approval');

const list = await (await fetch(BASE + '/api/admin/submissions', { headers: admin })).json();
ok(list.submissions.some((s) => s.id === sub.id && s.submitter === 'Test Helper'), 'organizer sees the entry and who sent it');
r = await fetch(BASE + `/api/admin/submissions/${sub.id}/approve`, { method: 'POST', headers: admin });
const ap = await r.json(); ok(r.ok && ap.person, 'organizer approves');
r = await fetch(BASE + `/api/admin/submissions/${sub.id}/approve`, { method: 'POST', headers: admin }); ok(r.status === 404, 'cannot approve twice');
const t2 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
const np = t2.people[ap.person];
ok(np && np.first === 'Test' && np.born === '1990', 'new person is on the tree');
const pu = t2.unions[np.parentUnion]; ok(pu && (pu.a === 'p-betty-clark' || pu.b === 'p-betty-clark'), 'placed as Betty Clark’s child');
const jd = pu && [pu.a, pu.b].map((x) => t2.people[x]).find((q) => q && q.first === 'John' && q.last === 'Doe');
ok(jd && /please confirm/i.test(jd.verify || ''), 'typed-in father is added as a placeholder flagged for the organizer to check');
ok(Object.values(t2.unions).some((u) => (u.a === 'p-centennial-clark' && u.b === ap.person) || (u.b === 'p-centennial-clark' && u.a === ap.person)), 'marriage to Centennial recorded');
ok(Object.values(t2.heirlooms).some((h) => h.person === ap.person && h.title === 'Pocket watch' && h.by === 'Test Helper'), 'keepsake recorded with who attested it');
r = await fetch(BASE + '/_blob/' + ph.id, { headers: fam }); ok(r.ok && r.headers.get('content-type') === 'image/jpeg', 'approved photo now visible to family');

// relative added from the tree page, then declined
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'person', rel: 'sibling', anchor: 'p-eva-clark', data: { first: 'Nobody' } }) });
const s2 = await r.json();
r = await fetch(BASE + `/api/admin/submissions/${s2.id}/decline`, { method: 'POST', headers: admin }); ok(r.ok, 'organizer declines');
const t3 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
ok(!Object.values(t3.people).some((p) => p.first === 'Nobody'), 'declined entry never reaches the tree');

// organizer direct edit, then clean up the test person
r = await fetch(BASE + '/api/admin/write', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ col: 'people', op: 'update', id: ap.person, data: { nick: 'Tester' } }] }) });
const t4 = await (await fetch(BASE + '/api/tree', { headers: admin })).json(); ok(t4.people[ap.person].nick === 'Tester', 'organizer edits directly');
r = await fetch(BASE + '/api/admin/write', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ col: 'people', op: 'set; DROP TABLE people', id: 'x' }] }) });
ok(r.status === 500 || r.status === 400, 'malformed write is refused');
r = await fetch(BASE + '/api/admin/write', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ col: 'sqlite_master', op: 'delete', id: 'x' }] }) });
ok(r.status >= 400, 'writes outside the family tables are refused');

// ---- linking people who are already on the tree ----
const W = (ops) => fetch(BASE + '/api/admin/write', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ ops }) });
const link = (b) => fetch(BASE + '/api/admin/link', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify(b) });
const tree = async () => (await fetch(BASE + '/api/tree', { headers: admin })).json();
const parentsOf = (t, id) => { const u = t.unions[t.people[id].parentUnion]; return u ? [u.a, u.b].filter(Boolean).sort() : []; };
// Recreate the real situation: Dad under Moses; kid under Dad alone; Mom married to Dad separately.
await W([{ col: 'people', op: 'set', id: 'p-t-dad', data: { first: 'Dad', last: 'T', parentUnion: null } },
  { col: 'unions', op: 'set', id: 'u-t-solo', data: { a: 'p-t-dad', b: null } },
  { col: 'people', op: 'set', id: 'p-t-kid', data: { first: 'Kid', last: 'T', parentUnion: 'u-t-solo' } },
  { col: 'people', op: 'set', id: 'p-t-mom', data: { first: 'Mom', last: 'T' } },
  { col: 'unions', op: 'set', id: 'u-t-married', data: { a: 'p-t-dad', b: 'p-t-mom' } }]);
r = await link({ rel: 'child', anchor: 'p-t-mom', target: 'p-t-kid' });
let t5 = await tree();
ok(r.ok && JSON.stringify(parentsOf(t5, 'p-t-kid')) === JSON.stringify(['p-t-dad', 'p-t-mom']), 'linking Mom → Kid makes Kid the child of Mom and Dad');
ok(t5.people['p-t-kid'].parentUnion === 'u-t-married' && !t5.unions['u-t-solo'], 'Kid moves to the existing marriage; the leftover one-parent entry is tidied away');
r = await link({ rel: 'child', anchor: 'p-t-mom', target: 'p-t-kid' }); ok((await r.json()).result === 'already', 'linking again is harmless');
r = await link({ rel: 'parent', anchor: 'p-t-dad', target: 'p-t-kid' }); ok(r.status >= 400, 'cannot make a child their own parent’s parent (no loops)');
// Lone parent marries: children can become shared
await W([{ col: 'people', op: 'set', id: 'p-t-p1', data: { first: 'Pat' } }, { col: 'unions', op: 'set', id: 'u-t-p1', data: { a: 'p-t-p1', b: null } },
  { col: 'people', op: 'set', id: 'p-t-c1', data: { first: 'Cam', parentUnion: 'u-t-p1' } }, { col: 'people', op: 'set', id: 'p-t-p2', data: { first: 'Robin' } }]);
await link({ rel: 'spouse', anchor: 'p-t-p1', target: 'p-t-p2', shareChildren: true });
t5 = await tree(); ok(JSON.stringify(parentsOf(t5, 'p-t-c1')) === JSON.stringify(['p-t-p1', 'p-t-p2']), 'marrying with “also the parent of” shares the existing children');
// siblings
await W([{ col: 'people', op: 'set', id: 'p-t-sib', data: { first: 'Sib' } }]);
await link({ rel: 'sibling', anchor: 'p-t-sib', target: 'p-t-kid' });
t5 = await tree(); ok(t5.people['p-t-sib'].parentUnion === t5.people['p-t-kid'].parentUnion, 'linking a sibling puts them under the same parents');
// duplicates
await W([{ col: 'people', op: 'set', id: 'p-t-dup', data: { first: 'Mom', last: 'T', born: '1967', parentUnion: null } },
  { col: 'heirlooms', op: 'set', id: 'h-t-1', data: { person: 'p-t-dup', title: 'Ring', by: 'x', at: 1 } },
  { col: 'gallery', op: 'set', id: 'g-t-dup', data: { person: 'p-t-dup', photo: 'ph-none', stage: 'wedding', at: 2 } }]);
r = await link({ rel: 'same', anchor: 'p-t-dup', target: 'p-t-mom' });
t5 = await tree();
ok(r.ok && !t5.people['p-t-dup'] && t5.people['p-t-mom'].born === '1967', 'merging a duplicate keeps one person and fills in missing details');
ok(t5.heirlooms['h-t-1'] && t5.heirlooms['h-t-1'].person === 'p-t-mom', 'the duplicate’s keepsakes move to the kept person');
ok(t5.gallery['g-t-dup'] && t5.gallery['g-t-dup'].person === 'p-t-mom', 'the duplicate’s photos move to the kept person');
// photo gallery: relatives send photos for review; nothing shows until approved
const up = async () => (await (await fetch(BASE + '/api/photos', { method: 'POST', headers: { ...fam, 'content-type': 'image/jpeg' }, body: jpg })).json()).id;
const g1 = await up(), g2 = await up();
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'gallery', anchor: 'p-t-kid', submitter: 'Cousin', items: [
  { photo: g1, stage: 'baby', year: '1967', caption: 'First birthday' }, { photo: g2, stage: 'not-a-stage', year: '1985', caption: 'Football' }] }) });
const gs = await r.json();
let tg = await tree(); ok(gs.id && !Object.values(tg.gallery).some((g) => g.person === 'p-t-kid'), 'gallery photos wait for review');
r = await fetch(BASE + '/_blob/' + g1, { headers: fam }); ok(r.status === 404, 'a gallery photo stays hidden until approved');
r = await fetch(BASE + `/api/admin/submissions/${gs.id}/approve`, { method: 'POST', headers: admin });
tg = await tree(); const mine = Object.values(tg.gallery).filter((g) => g.person === 'p-t-kid');
ok(r.ok && mine.length === 2 && mine.some((g) => g.stage === 'baby' && g.year === '1967' && g.caption === 'First birthday' && g.by === 'Cousin'), 'approved photos land in the gallery with stage, year, caption and who shared them');
ok(mine.some((g) => g.stage === 'other'), 'an unknown stage is filed under Other');
r = await fetch(BASE + '/_blob/' + g1, { headers: fam }); ok(r.ok, 'approved gallery photo is visible to family');
// relatives can only ask
r = await fetch(BASE + '/api/admin/link', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ rel: 'spouse', anchor: 'p-t-kid', target: 'p-t-sib' }) });
ok(r.status === 401, 'family link cannot link people directly');
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'link', rel: 'other', anchor: 'p-t-kid', text: 'cousin through Ida' }) });
const ls = await r.json();
r = await fetch(BASE + `/api/admin/submissions/${ls.id}/approve`, { method: 'POST', headers: admin });
t5 = await tree(); ok(r.ok && /cousin through Ida/.test(t5.people['p-t-kid'].verify || ''), '“other relative” requests are noted on the profile for the organizer');
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'link', rel: 'same', anchor: 'p-t-kid', target: 'p-t-sib' }) });
const ms = await r.json(); r = await fetch(BASE + `/api/admin/submissions/${ms.id}/approve`, { method: 'POST', headers: admin });
ok(r.status >= 400 && (await tree()).people['p-t-sib'], 'only the organizer can merge; a relative’s merge request cannot delete anyone');
await fetch(BASE + `/api/admin/submissions/${ms.id}/decline`, { method: 'POST', headers: admin });
// undo a wrong link (the Jessica case): a child put under the wrong namesake gets fixed without removing anyone
const unlink = (b) => fetch(BASE + '/api/admin/unlink', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify(b) });
await W([{ col: 'people', op: 'set', id: 'p-u-sr', data: { first: 'Amos', last: 'Test', suffix: 'Sr.' } },
  { col: 'people', op: 'set', id: 'p-u-jr', data: { first: 'Amos', middle: 'Lee', last: 'Test', suffix: 'Jr.' } },
  { col: 'unions', op: 'set', id: 'u-u-bad', data: { a: 'p-u-sr', b: 'p-u-jr' } },
  { col: 'people', op: 'set', id: 'p-u-kid', data: { first: 'Ida', last: 'Test', parentUnion: 'u-u-bad' } }]);
let tu = await tree();
ok(tu.people['p-u-jr'].middle === 'Lee' && tu.people['p-u-jr'].suffix === 'Jr.', 'middle name and suffix are saved');
r = await unlink({ kind: 'spouse', person: 'p-u-jr', spouse: 'p-u-sr', kids: 'person' });
tu = await tree(); let ku = tu.unions[tu.people['p-u-kid'].parentUnion] || {};
ok(r.ok && [ku.a, ku.b].filter(Boolean).join() === 'p-u-jr', 'removing a wrong couple keeps the child with the right parent only');
r = await unlink({ kind: 'parent', child: 'p-u-kid', parent: 'p-u-jr' });
tu = await tree(); ok(r.ok && !tu.people['p-u-kid'].parentUnion && tu.people['p-u-kid'] && tu.people['p-u-jr'], 'removing a parent link leaves both people on the tree');
r = await link({ rel: 'parent', anchor: 'p-u-kid', target: 'p-u-jr' });
tu = await tree(); ku = tu.unions[tu.people['p-u-kid'].parentUnion] || {};
ok(r.ok && [ku.a, ku.b].includes('p-u-jr'), 'the link tool still works after an unlink');
r = await fetch(BASE + '/api/admin/unlink', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'parent', child: 'p-u-kid', parent: 'p-u-jr' }) });
ok(r.status === 401, 'family members cannot unlink');
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'intake', submitter: 'T', person: { first: 'Zed', middle: 'Q', last: 'Test', suffix: 'III' }, parents: ['p-u-jr'] }) });
const iu = await r.json(); r = await fetch(BASE + `/api/admin/submissions/${iu.id}/approve`, { method: 'POST', headers: admin });
tu = await tree(); const zed = Object.entries(tu.people).find(([, p]) => p.first === 'Zed');
ok(zed && zed[1].middle === 'Q' && zed[1].suffix === 'III', 'the add-yourself form keeps middle name and suffix');
await W(['p-u-sr', 'p-u-jr', 'p-u-kid', zed && zed[0]].filter(Boolean).map((id) => ({ col: 'people', op: 'delete', id })));
// a parent who isn't on the tree yet is added as a placeholder under the grandparents the relative named
await W([{ col: 'people', op: 'set', id: 'p-g-gpa', data: { first: 'Amos', last: 'Gee' } }, { col: 'people', op: 'set', id: 'p-g-gma', data: { first: 'Ruth', last: 'Gee' } },
  { col: 'unions', op: 'set', id: 'u-g-gp', data: { a: 'p-g-gpa', b: 'p-g-gma' } }]);
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'intake', submitter: 'Jeff', person: { first: 'Jeff', last: 'Cee' },
  parents: [], motherText: 'Mira Cee Jr.', motherParents: ['p-g-gpa', 'p-g-gma'], fatherText: 'Otto Cee', fatherParents: [] }) });
const jg = await r.json(); r = await fetch(BASE + `/api/admin/submissions/${jg.id}/approve`, { method: 'POST', headers: admin });
let tj = await tree(); const jeff = Object.entries(tj.people).find(([, p]) => p.first === 'Jeff' && p.last === 'Cee');
const ju = jeff && tj.unions[jeff[1].parentUnion]; const mira = ju && [ju.a, ju.b].map((x) => [x, tj.people[x]]).find(([, p]) => p && p.first === 'Mira');
const otto = ju && [ju.a, ju.b].map((x) => tj.people[x]).find((p) => p && p.first === 'Otto');
const mu = mira && tj.unions[mira[1].parentUnion];
ok(r.ok && mira && otto && mira[1].suffix === 'Jr.' && mira[1].last === 'Cee', 'missing parents are added as placeholders (name split into first / last / suffix)');
ok(mu && [mu.a, mu.b].includes('p-g-gpa') && [mu.a, mu.b].includes('p-g-gma'), 'the placeholder mother sits under the grandparents the relative named');
ok(/please confirm/i.test(mira[1].verify || '') && /weren’t known/.test(otto.verify || ''), 'placeholders are flagged for checking');
await W(['p-g-gpa', 'p-g-gma', jeff && jeff[0], mira && mira[0], ...Object.entries(tj.people).filter(([, p]) => p.first === 'Otto' && p.last === 'Cee').map(([id]) => id)].filter(Boolean).map((id) => ({ col: 'people', op: 'delete', id })));
// "Is this you?": a relative takes over the placeholder someone else made for them
await W([{ col: 'people', op: 'set', id: 'p-h-kid', data: { first: 'Hal', last: 'Tee' } },
  { col: 'people', op: 'set', id: 'p-h-mom', data: { first: 'Mae', last: 'Tee', verify: 'Added by Hal Tee as their mother. Please confirm.' } },
  { col: 'unions', op: 'set', id: 'u-h', data: { a: 'p-h-mom', b: null } }, { col: 'people', op: 'set', id: 'p-h-kid', data: { parentUnion: 'u-h' } }]);
const before = Object.keys((await tree()).people).length;
r = await fetch(BASE + '/api/submissions', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'intake', submitter: 'Mae', claim: 'p-h-mom',
  person: { first: 'Mae', middle: 'Lou', last: 'Tee', born: '1950' }, parents: [] }) });
const cl = await r.json(); r = await fetch(BASE + `/api/admin/submissions/${cl.id}/approve`, { method: 'POST', headers: admin });
let th = await tree(); const mae = th.people['p-h-mom'];
ok(r.ok && Object.keys(th.people).length === before && mae.middle === 'Lou' && mae.born === '1950', 'claiming an entry fills it in instead of adding a second person');
ok(!mae.verify, 'the placeholder’s “please confirm” note is cleared once they confirm');
ok(th.unions[th.people['p-h-kid'].parentUnion].a === 'p-h-mom', 'their children stay connected');
await W(['p-h-kid', 'p-h-mom'].map((id) => ({ col: 'people', op: 'delete', id })));
// estate intake lives in Olive now: the tree (and its organizer) has no part in it
const post = (path, body, h = fam) => fetch(BASE + path, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(body) });
r = await post('/api/intakes', { reason: 'plan', consent: true }); ok(r.status === 404, 'the tree no longer takes estate requests');
r = await fetch(BASE + '/api/admin/intakes', { headers: admin }); ok(r.status === 404, 'the organizer has no estate-request inbox');
r = await fetch(BASE + '/plan'); ok(r.ok && (await r.text()).includes('Opening Olive'), 'the old estate address now hands over to Olive instead of “Not found”');
r = await fetch(BASE + '/olive'); ok(r.ok && (await r.text()).includes('Opening Olive'), '“Open Olive” has a page that hands you over');
r = await fetch(BASE + '/api/admin/olive-status', { headers: admin }); const os = await r.json();
ok(r.ok && 'secret' in os && 'urlLooksRight' in os, 'the organizer can see whether Olive is connected');
r = await fetch(BASE + '/api/admin/olive-status', { headers: fam }); ok(r.status === 401, 'family members cannot see Olive’s settings');
// personal sign-in: a one-time link signs a phone in as that relative
await W([{ col: 'people', op: 'set', id: 'p-si', data: { first: 'Sigrid', last: 'Test' } }]);
r = await fetch(BASE + '/api/admin/invite', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ person: 'p-si' }) });
ok(r.status === 401, 'family members cannot make sign-in links');
r = await fetch(BASE + '/api/admin/invite', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ person: 'p-si' }) });
const inv = await r.json(); const tok = new URL(inv.url).searchParams.get('t');
ok(r.ok && tok && inv.url.includes('/me?t='), 'the organizer can make a personal link');
const claim = () => fetch(BASE + '/api/claim-invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: tok }) });
r = await claim();
const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
const jar = cookies.map((c) => c.split(';')[0]).join('; ');
ok(r.ok && jar.includes('who=') && jar.includes('fam='), 'tapping the link signs the phone in and joins the family');
let me = await (await fetch(BASE + '/api/me', { headers: { cookie: jar } })).json();
ok(me.person === 'p-si' && me.member && me.name === 'Sigrid Test', 'the app knows who this phone belongs to');
r = await claim();
ok(r.status === 410, 'a personal link works only once');
me = await (await fetch(BASE + '/api/me', { headers: fam })).json();
ok(!me.person, 'the shared family code alone does not say who someone is');
await fetch(BASE + '/api/admin/signout-person', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ person: 'p-si' }) });
me = await (await fetch(BASE + '/api/me', { headers: { cookie: jar } })).json();
ok(!me.person, 'the organizer can sign a relative out of every phone');
await W([{ col: 'people', op: 'delete', id: 'p-si' }]);
// passing heirlooms down: only the owner (or organizer), and private ones stay private on the server
await W([{ col: 'people', op: 'set', id: 'p-ow', data: { first: 'Opal', last: 'Test' } }, { col: 'people', op: 'set', id: 'p-rc', data: { first: 'Remy', last: 'Test' } },
  { col: 'heirlooms', op: 'set', id: 'h-ring', data: { person: 'p-ow', title: 'Ring' } }, { col: 'heirlooms', op: 'set', id: 'h-quilt', data: { person: 'p-ow', title: 'Quilt' } }]);
const linkFor = async (pid) => { const j = await (await fetch(BASE + '/api/admin/invite', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ person: pid }) })).json();
  const rr = await fetch(BASE + '/api/claim-invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: new URL(j.url).searchParams.get('t') }) });
  const jar = (rr.headers.getSetCookie ? rr.headers.getSetCookie() : [rr.headers.get('set-cookie')]).map((c) => c.split(';')[0]).join('; ');
  // Estate actions need the person's own passkey (see passkey-test.mjs), so each relative here saves one on their phone.
  const pp = (path, body) => fetch(BASE + path, { method: 'POST', headers: { cookie: jar, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((x) => x.json());
  const o = await pp('/api/passkey/register-options');
  await pp('/api/passkey/register', { id: o.id, response: await new SoftPasskey(BASE).create(o.options) });
  return jar; };
const opal = await linkFor('p-ow'), remy = await linkFor('p-rc');
const desig = (h, b) => fetch(BASE + '/api/designations', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(b) });
r = await desig(fam, { heirloom: 'h-ring', recipient: 'p-rc', visibility: 'family' });
ok(r.status === 403, 'someone who isn’t the owner cannot pass an heirloom down');
r = await desig({ cookie: remy }, { heirloom: 'h-ring', recipient: 'p-rc', visibility: 'family' });
ok(r.status === 403, 'the recipient cannot assign it to themselves');
r = await desig({ cookie: opal }, { heirloom: 'h-ring', recipient: 'p-rc', visibility: 'family' });
ok(r.ok, 'the owner can pass an heirloom down');
r = await desig({ cookie: opal }, { heirloom: 'h-quilt', recipientText: 'A cousin not on the tree', visibility: 'after' });
const seen = async (h) => Object.values((await (await fetch(BASE + '/api/tree', { headers: h })).json()).designations || {});
let fv = await seen(fam);
ok(fv.some((d) => d.heirloom === 'h-ring' && d.recipient === 'p-rc' && d.setBy === 'owner') && !fv.some((d) => d.heirloom === 'h-quilt'),
  'the family sees the open designation, and the private one never reaches their phones');
ok((await seen({ cookie: opal })).some((d) => d.heirloom === 'h-quilt' && d.hidden), 'the owner sees their private designation');
ok(!(await seen({ cookie: remy })).some((d) => d.heirloom === 'h-quilt'), 'other relatives do not');
await W([{ col: 'people', op: 'set', id: 'p-ow', data: { first: 'Opal', last: 'Test', died: '2026' } }]);
ok((await seen(fam)).some((d) => d.heirloom === 'h-quilt' && !d.hidden), 'once the owner has passed, the private designation is shown to the family');
r = await desig(admin, { heirloom: 'h-ring', recipient: 'p-rc', visibility: 'family' });
ok(r.ok && (await seen(fam)).find((d) => d.heirloom === 'h-ring').setBy === 'organizer', 'the organizer can record one, marked as on the owner’s behalf');
await fetch(BASE + '/api/designations/h-ring', { method: 'DELETE', headers: admin }); await fetch(BASE + '/api/designations/h-quilt', { method: 'DELETE', headers: admin });
await W([{ col: 'heirlooms', op: 'delete', id: 'h-ring' }, { col: 'heirlooms', op: 'delete', id: 'h-quilt' }, { col: 'people', op: 'delete', id: 'p-ow' }, { col: 'people', op: 'delete', id: 'p-rc' }]);
// private plans: the owner's rules decide; the organizer has no way in
await W([{ col: 'people', op: 'set', id: 'p-po', data: { first: 'Pearl', last: 'Test' } }, { col: 'people', op: 'set', id: 'p-pr', data: { first: 'Reese', last: 'Test' } },
  { col: 'people', op: 'set', id: 'p-px', data: { first: 'Xena', last: 'Test' } }]);
const pearl = await linkFor('p-po'), reese = await linkFor('p-pr'), xena = await linkFor('p-px');
const pvPost = (h, b) => fetch(BASE + '/api/private', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify(b) });
const view = async (h) => (await fetch(BASE + '/api/private', { headers: h })).json();
r = await pvPost(admin, { title: 'Trust', recipient: 'p-pr' });
ok(r.status === 403, 'the organizer cannot create a private plan for anyone');
r = await pvPost({ cookie: pearl }, { kind: 'trust', title: 'Family trust', details: 'Papers at the lawyer', recipient: 'p-pr', timing: 'after', recipientSees: 'after', familySees: 'no' });
const pvId = (await r.json()).id;
await pvPost({ cookie: pearl }, { kind: 'land', title: 'Hwy 80 land', details: 'Secret detail', recipient: 'p-pr', timing: 'life', recipientSees: 'now', familySees: 'now' });
let vw = await view({ cookie: pearl });
ok(vw.mine.length === 2 && vw.mine[0].details, 'the owner sees all of their plans in full');
vw = await view(admin);
ok(!vw.mine.length && !vw.toMe.length && !vw.family.some((x) => x.title === 'Family trust') && !JSON.stringify(vw).includes('Papers at the lawyer'), 'the organizer sees nothing private');
vw = await view({ cookie: reese });
ok(vw.toMe.some((x) => x.title === 'Hwy 80 land' && x.details === 'Secret detail') && !vw.toMe.some((x) => x.title === 'Family trust'), 'the recipient sees only what the owner allowed now');
vw = await view({ cookie: xena });
ok(vw.family.some((x) => x.title === 'Hwy 80 land' && x.recipient === 'p-pr' && !('details' in x)) && !JSON.stringify(vw).includes('Family trust'), 'other relatives see only "who receives it" where allowed, never details');
r = await pvPost({ cookie: reese }, { id: pvId, title: 'Mine now', recipient: 'p-pr' });
ok(r.status === 403, 'the recipient cannot change the owner’s plan');
r = await fetch(BASE + '/api/private/' + pvId, { method: 'DELETE', headers: admin });
ok(r.status === 403, 'the organizer cannot remove a private plan');
await W([{ col: 'people', op: 'set', id: 'p-po', data: { first: 'Pearl', last: 'Test', died: '2026' } }]);
vw = await view({ cookie: reese });
ok(vw.toMe.some((x) => x.title === 'Family trust'), 'after the owner passes, the recipient sees the plan held until then');
vw = await view({ cookie: xena });
ok(!JSON.stringify(vw).includes('Family trust'), 'a plan the family was never allowed to see stays hidden');
await W(['p-po', 'p-pr', 'p-px'].map((id) => ({ col: 'people', op: 'delete', id })));
// home-screen app: carrying membership and sign-in into the installed app or out of Facebook's browser
const cookiesOf = (rr) => (rr.headers.getSetCookie ? rr.headers.getSetCookie() : [rr.headers.get('set-cookie')]).filter(Boolean).map((c) => c.split(';')[0]);
r = await fetch(BASE + '/api/handoff'); ok(r.status === 401, 'a stranger cannot get a handoff link');
const famH = await (await fetch(BASE + '/api/handoff?personal=1', { headers: fam })).json();
ok(/^f\./.test(famH.token), 'a family-only phone hands off family membership only');
r = await fetch(BASE + '/?h=' + famH.token + '&x=1', { redirect: 'manual' });
ok(r.status === 302 && r.headers.get('location') === '/?x=1', 'the token is dropped from the address');
const jar1 = cookiesOf(r).join('; ');
ok(/^fam=/.test(jar1) && (await fetch(BASE + '/api/tree', { headers: { cookie: jar1 } })).ok, 'a fresh app is let into the tree');
r = await fetch(BASE + '/?h=f.' + '0'.repeat(32), { redirect: 'manual' });
ok(r.status === 302 && !cookiesOf(r).length, 'a forged token gets nothing');
await W([{ col: 'people', op: 'set', id: 'p-ho', data: { first: 'Hollis', last: 'Test' } }]);
const hollis = await linkFor('p-ho');
const persH = await (await fetch(BASE + '/api/handoff?personal=1', { headers: { cookie: hollis } })).json();
const plainH = await (await fetch(BASE + '/api/handoff', { headers: { cookie: hollis } })).json();
ok(/^[0-9a-f]{64}\./.test(persH.token) && /^f\./.test(plainH.token), 'a copied link carries membership only; a direct handoff carries the sign-in');
r = await fetch(BASE + '/?h=' + persH.token, { redirect: 'manual' });
const jar2 = cookiesOf(r).join('; ');
let me2 = await (await fetch(BASE + '/api/me', { headers: { cookie: jar2 } })).json();
ok(me2.member && me2.person === 'p-ho', 'the new app is signed in as the same relative');
r = await fetch(BASE + '/?h=' + persH.token, { redirect: 'manual', headers: { cookie: jar2 } });
ok(!cookiesOf(r).length, 'opening the app again does not mint new sign-ins');
const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
let html = await (await fetch(BASE + '/', { headers: { cookie: hollis, 'user-agent': ios } })).text();
const mh = /manifest\.webmanifest\?v=2&h=([^"]+)"/.exec(html);
ok(mh && mh[1] === persH.token, 'on iPhone the page points to a manifest that carries the sign-in');
const man = await (await fetch(BASE + '/manifest.webmanifest?h=' + persH.token)).json();
ok(man.start_url === '/?h=' + persH.token && man.id === '/' && !!man.short_name, 'that manifest opens the app with the handoff');
html = await (await fetch(BASE + '/', { headers: { cookie: hollis, 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' } })).text();
ok(html.includes('<link rel="manifest" href="/manifest.webmanifest?v=2">'), 'Android keeps the plain manifest (its app shares Chrome’s sign-in)');
html = await (await fetch(BASE + '/', { headers: { 'user-agent': ios } })).text();
ok(!html.includes('?h='), 'a stranger’s page carries no handoff');
await fetch(BASE + '/api/admin/signout-person', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ person: 'p-ho' }) });
r = await fetch(BASE + '/?h=' + persH.token, { redirect: 'manual' });
me2 = await (await fetch(BASE + '/api/me', { headers: { cookie: cookiesOf(r).join('; ') } })).json();
ok(!me2.person, 'after "sign out all phones", the handoff no longer signs anyone in');
await W([{ col: 'people', op: 'delete', id: 'p-ho' }]);
// clean up
await W(['p-t-dad', 'p-t-kid', 'p-t-mom', 'p-t-p1', 'p-t-p2', 'p-t-c1', 'p-t-sib'].map((id) => ({ col: 'people', op: 'delete', id })));

// bringing in a family-tree file (GEDCOM)
{
  const { createRequire } = await import('node:module');
  const G = createRequire(import.meta.url)('../public/gedcom.js');
  r = await fetch(BASE + '/gedcom.js'); ok(r.ok && (await r.text()).includes('relativesOf'), 'the file reader is served to the organizer page');
  const ged = ['0 HEAD', '1 SOUR Test', '0 @I1@ INDI', '1 NAME Nelson /Parker/', '1 FAMC @F1@', '0 @I2@ INDI', '1 NAME Ezra /Parker/', '1 BIRT', '2 DATE ABT 1870', '1 FAMS @F1@',
    '0 @I3@ INDI', '1 NAME Ada /Lowe/', '1 DEAT Y', '1 FAMS @F1@', '0 @F1@ FAM', '1 HUSB @I2@', '1 WIFE @I3@', '1 CHIL @I1@', '0 TRLR'].join('\n');
  const tree0 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
  const g = G.parse(ged), keep = new Set(Object.keys(g.people)), same = G.matches(g, keep, tree0.people);
  ok(same['@I1@'] === 'p-nelson-parker', 'the file’s Nelson Parker is recognised as the one already on the tree');
  const plan = G.plan(g, keep, same), body = JSON.stringify({ ...plan, source: 'Test', filename: 'parker.ged' });
  r = await fetch(BASE + '/api/admin/import', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body });
  ok(r.status === 401, 'the family link cannot import a file');
  r = await fetch(BASE + '/api/admin/import', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body });
  const imp = await r.json(); ok(r.ok && imp.people === 2 && imp.unions === 1 && imp.linked === 1, 'import adds his parents and their marriage');
  const tree1 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
  const nelson = tree1.people['p-nelson-parker'], u = tree1.unions[nelson.parentUnion];
  ok(u && [u.a, u.b].map((x) => tree1.people[x].first).sort().join() === 'Ada,Ezra', 'Nelson now sits under Ezra and Ada');
  ok(Object.values(tree1.people).some((p) => p.first === 'Ezra' && p.born === 'c. 1870') && Object.values(tree1.people).some((p) => p.first === 'Ada' && p.died === '?'), 'years and “has died” come through');
  ok(Object.keys(tree1.people).length === Object.keys(tree0.people).length + 2, 'no one is added twice');
  const hist = await (await fetch(BASE + '/api/admin/imports', { headers: admin })).json();
  ok(hist.imports[0].id === imp.id && hist.imports[0].filename === 'parker.ged', 'the import is listed for the organizer');
  r = await fetch(BASE + `/api/admin/imports/${imp.id}/undo`, { method: 'POST', headers: admin });
  const und = await r.json(); ok(r.ok && und.removed === 2, 'undo takes the imported people back off');
  const tree2 = await (await fetch(BASE + '/api/tree', { headers: fam })).json();
  ok(Object.keys(tree2.people).length === Object.keys(tree0.people).length && !tree2.people['p-nelson-parker'].parentUnion, 'after undo the tree is as it was');
}

// the tree's own name
{
  let page = await (await fetch(BASE + '/', { headers: fam })).text();
  ok(!page.includes('{{TREE_NAME}}') && page.includes('window.TREE=') , 'pages are served with the family’s name filled in');
  r = await fetch(BASE + '/api/admin/settings', { method: 'POST', headers: { ...fam, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hijack' }) });
  ok(r.status === 401, 'only an organizer can rename the tree');
  r = await fetch(BASE + '/api/admin/settings', { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'The Test <Family> & Kin', short: 'Test & Kin', family: 'Test' }) });
  ok(r.ok, 'the organizer names the tree');
  page = await (await fetch(BASE + '/', { headers: fam })).text();
  ok(page.includes('<h1>The Test &lt;Family&gt; &amp; Kin</h1>') && !page.includes('<Family>'), 'the name shows on the welcome page, safely escaped');
  const mf = await (await fetch(BASE + '/manifest.webmanifest')).json();
  ok(mf.name === 'The Test <Family> & Kin' && mf.short_name === 'Test & Kin', 'the home-screen app takes the name too');
  const jp = await (await fetch(BASE + '/join')).text(); ok(jp.includes('The Test &lt;Family&gt; &amp; Kin'), 'the join page shows it');
}

console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

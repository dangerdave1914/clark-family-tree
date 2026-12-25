// Clark Family Tree — Cloudflare Worker
// Serves the static site (public/) and a small JSON API backed by D1.
//
// Who can do what
//   Family members  — anyone who opened the family link / QR code (it sets a cookie).
//                     They can read the tree and SUBMIT additions. Nothing they send
//                     appears on the tree until the organizer approves it.
//   Organizer       — sends `Authorization: Bearer <ADMIN_TOKEN>`. Approves/declines
//                     submissions and can edit the tree directly.
//
// Secrets (set in the Cloudflare dashboard or with `wrangler secret put`):
//   FAMILY_CODE  — the code inside the family link / QR code
//   ADMIN_TOKEN  — the organizer's password for /admin

// The pages are built into the Worker (no separate static-assets upload to go missing).
import indexHtml from '../public/index.html';
import joinHtml from '../public/join.html';
import oliveHtml from '../public/olive.html';
import addHtml from '../public/add.html';
import meHtml from '../public/me.html';
import adminHtml from '../public/admin.html';
import familyCss from '../public/family.css';
import shimJs from '../public/shim.js';
import passkeyJs from '../public/passkey.js';
import i18nJs from '../public/i18n.js';
import gedcomJs from '../public/gedcom.js';
import swJs from '../public/sw.js';
import manifestJson from '../public/manifest.webmanifest';
import howtoHtml from '../public/howto.html';
import icon192 from '../public/icons/icon-192.png';
import icon512 from '../public/icons/icon-512.png';
import iconMask from '../public/icons/maskable-512.png';
import iconApple from '../public/icons/apple-touch-icon.png';
import icon32 from '../public/icons/favicon-32.png';

export const PAGES = {
  '/': [indexHtml, 'text/html; charset=utf-8'], '/index.html': [indexHtml, 'text/html; charset=utf-8'],
  '/join': [joinHtml, 'text/html; charset=utf-8'], '/join.html': [joinHtml, 'text/html; charset=utf-8'],
  // The way into Olive (signed in as you). /estate and the old /plan address land on Olive's estate help.
  '/olive': [oliveHtml, 'text/html; charset=utf-8'], '/estate': [oliveHtml, 'text/html; charset=utf-8'], '/plan': [oliveHtml, 'text/html; charset=utf-8'], '/plan.html': [oliveHtml, 'text/html; charset=utf-8'],
  '/add': [addHtml, 'text/html; charset=utf-8'], '/add.html': [addHtml, 'text/html; charset=utf-8'],
  '/me': [meHtml, 'text/html; charset=utf-8'],
  '/admin': [adminHtml, 'text/html; charset=utf-8'], '/admin.html': [adminHtml, 'text/html; charset=utf-8'],
  '/family.css': [familyCss, 'text/css; charset=utf-8'],
  '/shim.js': [shimJs, 'text/javascript; charset=utf-8'],
  '/passkey.js': [passkeyJs, 'text/javascript; charset=utf-8'],
  '/i18n.js': [i18nJs, 'text/javascript; charset=utf-8'],
  '/gedcom.js': [gedcomJs, 'text/javascript; charset=utf-8'],
  // Home-screen app: manifest, service worker, icons
  '/manifest.webmanifest': [manifestJson, 'application/manifest+json'],
  '/how-to': [howtoHtml, 'text/html; charset=utf-8'], '/howto': [howtoHtml, 'text/html; charset=utf-8'], '/help': [howtoHtml, 'text/html; charset=utf-8'],
  '/sw.js': [swJs, 'text/javascript; charset=utf-8'],
  '/icons/icon-192.png': [icon192, 'image/png', true], '/icons/icon-512.png': [icon512, 'image/png', true],
  '/icons/maskable-512.png': [iconMask, 'image/png', true], '/icons/apple-touch-icon.png': [iconApple, 'image/png', true],
  '/apple-touch-icon.png': [iconApple, 'image/png', true], '/favicon.ico': [icon32, 'image/png', true], '/icons/favicon-32.png': [icon32, 'image/png', true],
};
export const ICON_HEADERS = { 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff' };
export const PAGE_HEADERS = { 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex' };

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
export const fail = (message, status = 400) => json({ error: message }, status);
const newId = (prefix) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;

const PERSON_FIELDS = ['first', 'middle', 'last', 'suffix', 'nick', 'born', 'died', 'notes', 'verify', 'photo'];
const MAX_PHOTO_BYTES = 1_500_000; // the pages shrink photos before upload; this is a safety cap
const MAX_SUBMISSION_BYTES = 20_000;

// Estate intake moved to Olive (the estate layer): the family organizer never sees estate requests.
const SUBMISSION_KINDS = new Set(['intake', 'person', 'edit', 'heirloom', 'link', 'gallery']);
// Stages of life a gallery photo can be filed under (keep in step with the tree page).
const STAGES = new Set(['baby', 'child', 'teen', 'school', 'young', 'wedding', 'family', 'work', 'later', 'other']);
const MAX_GALLERY_BATCH = 24;

// ---------- auth helpers ----------
export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export const normalizeCode = (c) => String(c || '').trim().toUpperCase().replace(/[\s-]/g, '');
export async function memberCookieValue(env) { return hmacHex(normalizeCode(env.MEMBER_KEY || env.FAMILY_CODE), 'clark-family-member-v1'); }
export function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
async function isMember(request, env) {
  if (!env.FAMILY_CODE) return false;
  const c = readCookie(request, 'fam');
  if (c && safeEqual(c, await memberCookieValue(env))) return true;
  // Someone signed in as themselves is family, even after the organizer signs out everyone who came in by code.
  return !!(await whoAmI(request, env));
}
// ---------- home-screen handoff ----------
// iPhones (and Macs) give a home-screen app its own cookie jar, separate from Safari, and links opened inside
// Facebook's browser keep their cookies there. A handoff token carries this phone's membership (and, when it is
// personal, its sign-in) into the new place. Tokens are signed, not stored: "f" means family membership only;
// otherwise it names a session by its hash, so signing that phone out (or changing the family code) kills it.
const handoffKey = (env) => `${normalizeCode(env.MEMBER_KEY || env.FAMILY_CODE)}|${env.ADMIN_TOKEN || ''}`;
const HANDOFF_RE = /^(f|[0-9a-f]{64})\.([0-9a-f]{32})$/;
async function makeHandoff(request, env, personal) {
  if (!env.FAMILY_CODE || !(await isMember(request, env))) return null;
  let subject = 'f';
  const c = personal ? readCookie(request, 'who') : null;
  if (c && c.length <= 64) {
    const h = await sha256(c);
    if (await env.DB.prepare('SELECT 1 FROM sessions WHERE id_hash=? AND revoked=0').bind(h).first()) subject = h;
  }
  return `${subject}.${(await hmacHex(handoffKey(env), 'handoff-v1:' + subject)).slice(0, 32)}`;
}
// Returns the Set-Cookie values to send, or [] when the token is bad, spent, or nothing is needed.
async function claimHandoff(request, env, token) {
  const m = HANDOFF_RE.exec(String(token || ''));
  if (!m || !env.FAMILY_CODE) return [];
  if (!safeEqual((await hmacHex(handoffKey(env), 'handoff-v1:' + m[1])).slice(0, 32), m[2])) return [];
  const out = [];
  if (!(await isMember(request, env))) out.push(`fam=${await memberCookieValue(env)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
  if (m[1] !== 'f') {
    const row = await env.DB.prepare('SELECT person FROM sessions WHERE id_hash=? AND revoked=0').bind(m[1]).first();
    if (row && (await whoAmI(request, env)) !== row.person) {
      const sid = randomToken(), now = Date.now();
      await env.DB.prepare('INSERT INTO sessions (id_hash,person,created_at,last_seen,revoked) VALUES (?,?,?,?,0)').bind(await sha256(sid), row.person, now, now).run();
      out.push(`who=${sid}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
    }
  }
  return out;
}
// Olive's address must be a plain web address (https://host), or localhost while developing.
const oliveUrlOk = (u) => /^https:\/\/[^/\s]+\/?$/.test(String(u || '')) || /^http:\/\/localhost(:\d+)?\/?$/.test(String(u || ''));
// Olive is connected by a shared secret (a single-family deployment), or, on the platform, by a private binding
// between the two Workers (no secret: Olive redeems one-use passes and reads trees through OneClade's OliveGate).
const oliveConnected = (env) => oliveUrlOk(env.OLIVE_URL) && !!(env.OLIVE_SECRET || (env.FAMILY_ID && env.PLATFORM));
// The family's shape for Olive: names, birth/death years, who is whose child and who married whom. Nothing else.
export async function oliveTreeShape(env) {
  const people = {}, unions = {};
  for (const p of (await env.DB.prepare('SELECT id,first,middle,last,suffix,born,died,parent_union FROM people').all()).results)
    people[p.id] = { first: p.first, middle: p.middle, last: p.last, suffix: p.suffix, born: p.born, died: p.died, parentUnion: p.parent_union };
  for (const u of (await env.DB.prepare('SELECT id,a,b FROM unions').all()).results) unions[u.id] = { a: u.a, b: u.b };
  return { treeId: env.TREE_ID || 'clark', people, unions };
}
// Safari-family browsers, where a home-screen app starts with empty cookies.
const separateAppJar = (ua) => /iPhone|iPad|iPod|Macintosh/.test(ua || '') && !/Chrome\/|Chromium|Edg\/|Firefox\//.test(ua || '');

// ---------- personal sign-in ----------
const INVITE_DAYS = 14;
const COUSIN_DAYS = 14, COUSIN_USES = 3;   // a relative's invite link: two weeks, up to three people (a couple, a parent and child)
const LOOKS = new Set(['roomy', 'balanced', 'quick']);
async function guestInvite(request, env) {
  const t = readCookie(request, 'ginv');
  if (!t || t.length > 100) return null;
  const r = await env.DB.prepare('SELECT * FROM cousin_invites WHERE token_hash=?').bind(await sha256(t)).first();
  return r && r.expires_at > Date.now() && r.uses < COUSIN_USES ? r : null;
}
export const sha256 = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
export const randomToken = () => { const b = crypto.getRandomValues(new Uint8Array(24)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
// Which person on the tree this phone is signed in as, or null.
async function whoAmI(request, env) {
  const c = readCookie(request, 'who');
  if (!c || c.length > 64) return null;
  const row = await env.DB.prepare('SELECT s.person, s.last_seen FROM sessions s JOIN people p ON p.id = s.person WHERE s.id_hash=? AND s.revoked=0').bind(await sha256(c)).first();
  if (!row) return null;
  if (Date.now() - row.last_seen > 864e5) await env.DB.prepare('UPDATE sessions SET last_seen=? WHERE id_hash=?').bind(Date.now(), await sha256(c)).run();
  return row.person;
}
// The organizer: the organizer key, or (Clark tree) a session from an organizer passkey sign-in.
async function isAdmin(request, env) {
  const h = request.headers.get('authorization') || '';
  if (!h.startsWith('Bearer ')) return false;
  const t = h.slice(7);
  if (env.ADMIN_TOKEN && safeEqual(t, env.ADMIN_TOKEN)) return true;
  return !env.FAMILY_ID && (await orgSessionValid(env.DB, t));
}

// ---------- data helpers ----------
const clean = (v, max = 2000) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
function personRow(r) {
  const o = { first: r.first, last: r.last };
  for (const k of ['middle', 'suffix', 'nick', 'born', 'died', 'notes', 'verify', 'photo']) if (r[k]) o[k] = r[k];
  if (r.parent_union) o.parentUnion = r.parent_union;
  if (r.ord !== null && r.ord !== undefined) o.order = r.ord;
  return o;
}
async function loadTree(env) {
  const [p, u, h, g] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM people'),
    env.DB.prepare('SELECT * FROM unions'),
    env.DB.prepare('SELECT * FROM heirlooms ORDER BY created_at'),
    env.DB.prepare('SELECT * FROM gallery ORDER BY created_at'),
  ]);
  const people = {}, unions = {}, heirlooms = {}, gallery = {};
  for (const r of p.results) people[r.id] = personRow(r);
  for (const r of u.results) { const o = { a: r.a, b: r.b }; if (r.notes) o.notes = r.notes; if (r.ord !== null) o.order = r.ord; unions[r.id] = o; }
  for (const r of h.results) heirlooms[r.id] = { person: r.person, title: r.title, story: r.story, photo: r.photo, by: r.attested_by, at: r.created_at };
  for (const r of g.results) gallery[r.id] = { person: r.person, photo: r.photo, stage: r.stage, year: r.year, caption: r.caption, by: r.added_by, at: r.created_at };
  return { people, unions, heirlooms, gallery };
}
// Who may see which designation. 'family' ones: everyone in the family. 'after' ones: hidden until the owner has
// passed (a death date on the tree), except from the owner themself and the organizer. Filtered here, on the server,
// so hidden ones never reach other phones.
async function visibleDesignations(env, tree, me, admin) {
  const rows = (await env.DB.prepare('SELECT * FROM designations').all()).results;
  const out = {};
  for (const r of rows) {
    const owner = tree.people[r.owner];
    const passed = !!(owner && owner.died);
    if (!(r.visibility === 'family' || passed || admin || me === r.owner)) continue;
    out[r.id] = { heirloom: r.heirloom, owner: r.owner, recipient: r.recipient, recipientText: r.recipient_text, visibility: r.visibility,
      note: r.note, setBy: r.set_by, at: r.updated_at, hidden: r.visibility === 'after' && !passed };
  }
  return out;
}
// ---------- private plans: the owner's own rules decide who sees what. No organizer path. ----------
const PRIVATE_KINDS = ['trust', 'money', 'land', 'insurance', 'business', 'other'];
async function privateView(env, me) {
  const rows = (await env.DB.prepare('SELECT i.*, p.died AS owner_died FROM private_items i LEFT JOIN people p ON p.id = i.owner').all()).results;
  const mine = [], toMe = [], family = [];
  for (const r of rows) {
    const passed = !!r.owner_died;
    const full = { id: r.id, owner: r.owner, kind: r.kind, title: r.title, details: r.details, recipient: r.recipient, recipientText: r.recipient_text,
      timing: r.timing, recipientSees: r.recipient_sees, familySees: r.family_sees, at: r.updated_at };
    if (me && r.owner === me) { mine.push(full); continue; }
    if (me && r.recipient === me && (r.recipient_sees === 'now' || passed)) { toMe.push({ ...full, recipientSees: undefined, familySees: undefined }); continue; }
    if (r.family_sees === 'now' || (r.family_sees === 'after' && passed))
      family.push({ id: r.id, owner: r.owner, kind: r.kind, title: r.title, recipient: r.recipient, recipientText: r.recipient_text });   // never details
  }
  return { me: me || null, mine, toMe, family };
}
async function getPerson(env, id) { return id ? env.DB.prepare('SELECT * FROM people WHERE id=?').bind(id).first() : null; }
async function getUnion(env, id) { return id ? env.DB.prepare('SELECT * FROM unions WHERE id=?').bind(id).first() : null; }
async function insertPerson(env, id, data, parentUnion) {
  await env.DB.prepare('INSERT INTO people (id,first,middle,last,suffix,nick,born,died,notes,verify,photo,parent_union,ord,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)')
    .bind(id, clean(data.first, 80) || 'Unnamed', clean(data.middle, 80), clean(data.last, 80), clean(data.suffix, 12), clean(data.nick, 80), clean(data.born, 10), clean(data.died, 10),
      clean(data.notes), clean(data.verify, 500), clean(data.photo, 80), parentUnion || null, Date.now()).run();
}
async function approvePhotos(env, ids) {
  for (const pid of ids.filter(Boolean)) await env.DB.prepare('UPDATE photos SET approved=1 WHERE id=?').bind(pid).run();
}
const addNote = (base, extra) => [base, extra].filter(Boolean).join('\n');

// Mirrors the tree page's own "add relative" rules.
async function applyRelative(env, rel, anchorId, unionChoice, data) {
  const pid = newId('p');
  if (!rel) { await insertPerson(env, pid, data, null); return pid; }
  const anchor = await getPerson(env, anchorId);
  if (!anchor) throw new Error('That relative is no longer on the tree.');
  if (rel === 'child') {
    let uid = unionChoice && unionChoice !== '__new' && (await getUnion(env, unionChoice)) ? unionChoice : null;
    if (!uid) { uid = newId('u'); await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,NULL)').bind(uid, anchorId).run(); }
    await insertPerson(env, pid, data, uid);
  } else if (rel === 'spouse') {
    await insertPerson(env, pid, data, null);
    await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,?)').bind(newId('u'), anchorId, pid).run();
  } else if (rel === 'parent') {
    const u = await getUnion(env, anchor.parent_union);
    if (u) {
      const slot = !u.a ? 'a' : !u.b ? 'b' : null;
      if (!slot) throw new Error('This person already has two parents recorded.');
      await insertPerson(env, pid, data, null);
      await env.DB.prepare(`UPDATE unions SET ${slot}=? WHERE id=?`).bind(pid, u.id).run();
    } else {
      await insertPerson(env, pid, data, null);
      const uid = newId('u');
      await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,NULL)').bind(uid, pid).run();
      await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, anchorId).run();
    }
  } else if (rel === 'sibling') {
    let uid = anchor.parent_union && (await getUnion(env, anchor.parent_union)) ? anchor.parent_union : null;
    if (!uid) {
      uid = newId('u');
      await env.DB.prepare("INSERT INTO unions (id,a,b,notes) VALUES (?,NULL,NULL,'Parents unknown')").bind(uid).run();
      await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, anchorId).run();
    }
    await insertPerson(env, pid, data, uid);
  } else throw new Error('Unknown relationship.');
  return pid;
}

// ---------- linking people who are already on the tree ----------
// rel says what TARGET is to ANCHOR: 'parent' | 'child' | 'spouse' | 'sibling' | 'same' | 'other'
const fullName = (p) => (p ? [p.first, p.last, p.suffix].filter(Boolean).join(' ') : 'someone');
async function ancestorsOf(env, id, seen = new Set()) {
  const p = await getPerson(env, id);
  if (!p || !p.parent_union) return seen;
  const u = await getUnion(env, p.parent_union);
  for (const q of [u && u.a, u && u.b]) if (q && !seen.has(q)) { seen.add(q); await ancestorsOf(env, q, seen); }
  return seen;
}
async function unionOf(env, x, y) {
  return env.DB.prepare('SELECT * FROM unions WHERE (a=?1 AND b=?2) OR (a=?2 AND b=?1)').bind(x, y).first();
}
// Remove unions that no longer mean anything: no children and fewer than two partners.
async function tidyUnions(env) {
  await env.DB.prepare(`DELETE FROM unions WHERE (a IS NULL OR b IS NULL)
    AND id NOT IN (SELECT parent_union FROM people WHERE parent_union IS NOT NULL)`).run();
}
async function linkChild(env, parentId, childId, unionChoice) {
  if (parentId === childId) throw new Error('Someone can’t be their own parent.');
  if ((await ancestorsOf(env, parentId)).has(childId)) throw new Error('That would make someone their own ancestor. Check who is the parent and who is the child.');
  const parent = await getPerson(env, parentId), child = await getPerson(env, childId);
  let chosen = unionChoice && unionChoice !== '__alone' ? await getUnion(env, unionChoice) : null;
  if (chosen && chosen.a !== parentId && chosen.b !== parentId) chosen = null;
  const cu = child.parent_union ? await getUnion(env, child.parent_union) : null;
  if (cu) {
    const partners = [cu.a, cu.b].filter(Boolean);
    if (partners.includes(parentId) && (!chosen || chosen.id === cu.id)) return 'already';
    // The child's current parents all belong to the chosen couple: move the child to that couple.
    if (chosen && partners.every((q) => q === chosen.a || q === chosen.b)) {
      await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(chosen.id, childId).run();
      return 'moved';
    }
    // The child has room for another parent: add this one.
    if (partners.length < 2 && !partners.includes(parentId)) {
      const slot = !cu.a ? 'a' : 'b';
      const other = partners[0];
      // If these two parents are already a couple elsewhere, use that couple instead of a second one.
      const existing = other ? await unionOf(env, parentId, other) : null;
      if (existing) await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(existing.id, childId).run();
      else await env.DB.prepare(`UPDATE unions SET ${slot}=? WHERE id=?`).bind(parentId, cu.id).run();
      return 'added';
    }
    const names = await Promise.all(partners.map((q) => getPerson(env, q)));
    throw new Error(`${fullName(child)} already has two parents recorded (${names.map(fullName).join(' and ')}). Fix those first.`);
  }
  let uid = chosen && chosen.id;
  if (!uid) {
    const solo = await env.DB.prepare('SELECT id FROM unions WHERE (a=?1 AND b IS NULL) OR (b=?1 AND a IS NULL)').bind(parentId).first();
    uid = solo ? solo.id : newId('u');
    if (!solo) await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,NULL)').bind(uid, parentId).run();
  }
  await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, childId).run();
  return 'linked';
}
// Undo a wrong connection. Organizer only.
//   { kind: 'parent', child, parent }  — that person is not this child's parent.
//   { kind: 'spouse', person, spouse, kids: 'person' | 'spouse' } — they were not a couple;
//     any children recorded under the couple stay with the one named in `kids`.
async function applyUnlink(env, s) {
  if (s.kind === 'parent') {
    const child = await getPerson(env, s.child);
    if (!child) throw new Error('That person is no longer on the tree.');
    const cu = child.parent_union ? await getUnion(env, child.parent_union) : null;
    if (!cu || (cu.a !== s.parent && cu.b !== s.parent)) return 'already';
    const other = cu.a === s.parent ? cu.b : cu.a;
    let uid = null;
    if (other) {
      const solo = await env.DB.prepare('SELECT id FROM unions WHERE (a=?1 AND b IS NULL) OR (b=?1 AND a IS NULL)').bind(other).first();
      uid = solo ? solo.id : newId('u');
      if (!solo) await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,NULL)').bind(uid, other).run();
    }
    await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, s.child).run();
    await tidyUnions(env);
    return 'unlinked';
  }
  if (s.kind === 'spouse') {
    const u = await unionOf(env, s.person, s.spouse);
    if (!u) return 'already';
    const kids = await env.DB.prepare('SELECT COUNT(*) AS n FROM people WHERE parent_union=?').bind(u.id).first();
    if (!kids || !kids.n) await env.DB.prepare('DELETE FROM unions WHERE id=?').bind(u.id).run();
    else {
      const drop = s.kids === 'spouse' ? s.person : s.spouse;
      const keep = drop === s.person ? s.spouse : s.person;
      // The kept parent may already have a single-parent group; gather the children there.
      const solo = await env.DB.prepare('SELECT id FROM unions WHERE id<>?2 AND ((a=?1 AND b IS NULL) OR (b=?1 AND a IS NULL))').bind(keep, u.id).first();
      if (solo) await env.DB.prepare('UPDATE people SET parent_union=? WHERE parent_union=?').bind(solo.id, u.id).run();
      await env.DB.prepare(`UPDATE unions SET ${u.a === drop ? 'a' : 'b'}=NULL WHERE id=?`).bind(u.id).run();
    }
    await tidyUnions(env);
    return 'unlinked';
  }
  throw new Error('Unknown kind of link.');
}
async function mergePeople(env, keepId, dupId) {
  if (keepId === dupId) throw new Error('That’s the same entry.');
  const keep = await getPerson(env, keepId), dup = await getPerson(env, dupId);
  if (!keep || !dup) throw new Error('One of those entries is no longer on the tree.');
  // a relative signed in as the duplicate stays signed in, now as the kept entry
  await env.DB.batch([env.DB.prepare('UPDATE sessions SET person=? WHERE person=?').bind(keepId, dupId), env.DB.prepare('UPDATE invites SET person=? WHERE person=?').bind(keepId, dupId),
    env.DB.prepare('UPDATE designations SET owner=? WHERE owner=?').bind(keepId, dupId), env.DB.prepare('UPDATE designations SET recipient=? WHERE recipient=?').bind(keepId, dupId),
    env.DB.prepare('UPDATE private_items SET owner=? WHERE owner=?').bind(keepId, dupId), env.DB.prepare('UPDATE private_items SET recipient=? WHERE recipient=?').bind(keepId, dupId)]);
  // Fill gaps in the kept record from the duplicate.
  const sets = [], vals = [];
  for (const k of ['middle', 'last', 'suffix', 'nick', 'born', 'died', 'notes', 'photo']) if (!keep[k] && dup[k]) { sets.push(`${k}=?`); vals.push(dup[k]); }
  if (!keep.parent_union && dup.parent_union) { sets.push('parent_union=?'); vals.push(dup.parent_union); }
  else if (keep.parent_union && dup.parent_union && keep.parent_union !== dup.parent_union) {
    const a = await getUnion(env, keep.parent_union), b = await getUnion(env, dup.parent_union);
    const pa = [a && a.a, a && a.b].filter(Boolean), pb = [b && b.a, b && b.b].filter(Boolean);
    if (pb.length > pa.length) { sets.push('parent_union=?'); vals.push(dup.parent_union); }
  }
  if (sets.length) await env.DB.prepare(`UPDATE people SET ${sets.join(',')} WHERE id=?`).bind(...vals, keepId).run();
  // Re-point the duplicate's marriages and keepsakes.
  for (const col of ['a', 'b']) {
    const rows = (await env.DB.prepare(`SELECT * FROM unions WHERE ${col}=?`).bind(dupId).all()).results;
    for (const u of rows) {
      const other = col === 'a' ? u.b : u.a;
      const same = other ? await unionOf(env, keepId, other) : null;
      if (other === keepId) { await env.DB.prepare(`UPDATE unions SET ${col}=NULL WHERE id=?`).bind(u.id).run(); continue; }
      if (same && same.id !== u.id) {
        await env.DB.prepare('UPDATE people SET parent_union=? WHERE parent_union=?').bind(same.id, u.id).run();
        await env.DB.prepare('DELETE FROM unions WHERE id=?').bind(u.id).run();
      } else await env.DB.prepare(`UPDATE unions SET ${col}=? WHERE id=?`).bind(keepId, u.id).run();
    }
  }
  await env.DB.prepare('UPDATE heirlooms SET person=? WHERE person=?').bind(keepId, dupId).run();
  await env.DB.prepare('UPDATE gallery SET person=? WHERE person=?').bind(keepId, dupId).run();
  // Passkeys never move in a merge: otherwise someone could save a passkey on a made-up duplicate and merge it into a
  // real person to open their plans. The duplicate's passkeys are removed instead.
  await env.DB.prepare('DELETE FROM passkeys WHERE person=?').bind(dupId).run();
  await env.DB.prepare('DELETE FROM people WHERE id=?').bind(dupId).run();
  return 'merged';
}
async function applyLink(env, s) {
  const anchorId = s.anchor, targetId = s.target;
  const anchor = await getPerson(env, anchorId);
  if (!anchor) throw new Error('That person is no longer on the tree.');
  if (s.rel === 'other') {
    const note = `Says they are related to ${clean(s.text, 300) || 'someone'}${s.target ? '' : ''} — needs placing.`;
    await env.DB.prepare('UPDATE people SET verify=? WHERE id=?').bind(addNote(anchor.verify, note), anchorId).run();
    return 'noted';
  }
  const target = await getPerson(env, targetId);
  if (!target) throw new Error('The person they picked is no longer on the tree.');
  let r;
  if (s.rel === 'parent') r = await linkChild(env, targetId, anchorId, s.union);
  else if (s.rel === 'child') r = await linkChild(env, anchorId, targetId, s.union);
  else if (s.rel === 'spouse') {
    if (anchorId === targetId) throw new Error('Someone can’t marry themselves.');
    if (await unionOf(env, anchorId, targetId)) r = 'already';
    else {
      // If one of them is a lone parent, make that the couple so existing children get both parents.
      const solo = await env.DB.prepare('SELECT id,a,b FROM unions WHERE ((a=?1 AND b IS NULL) OR (b=?1 AND a IS NULL)) AND id IN (SELECT parent_union FROM people)').bind(anchorId).first();
      if (solo && s.shareChildren) await env.DB.prepare(`UPDATE unions SET ${solo.a ? 'b' : 'a'}=? WHERE id=?`).bind(targetId, solo.id).run();
      else await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,?)').bind(newId('u'), anchorId, targetId).run();
      r = 'linked';
    }
  } else if (s.rel === 'sibling') {
    if (anchorId === targetId) throw new Error('That’s the same person.');
    const ua = anchor.parent_union, ut = target.parent_union;
    if (ua && ut && ua === ut) r = 'already';
    else if (ua && !ut) { await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(ua, targetId).run(); r = 'linked'; }
    else if (!ua && ut) { await env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(ut, anchorId).run(); r = 'linked'; }
    else if (!ua && !ut) {
      const uid = newId('u');
      await env.DB.prepare("INSERT INTO unions (id,a,b,notes) VALUES (?,NULL,NULL,'Parents unknown')").bind(uid).run();
      await env.DB.batch([env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, anchorId), env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(uid, targetId)]);
      r = 'linked';
    } else {
      const a = await getUnion(env, ua), t = await getUnion(env, ut);
      const na = [a.a, a.b].filter(Boolean).length, nt = [t.a, t.b].filter(Boolean).length;
      if (na === 0) { await env.DB.prepare('UPDATE people SET parent_union=? WHERE parent_union=?').bind(ut, ua).run(); r = 'linked'; }
      else if (nt === 0) { await env.DB.prepare('UPDATE people SET parent_union=? WHERE parent_union=?').bind(ua, ut).run(); r = 'linked'; }
      else throw new Error('They each already have different parents recorded. Link them through their parents instead.');
    }
  } else if (s.rel === 'same') r = await mergePeople(env, targetId, anchorId);
  else throw new Error('Unknown relationship.');
  await tidyUnions(env);
  return r;
}

// ── Move someone ─────────────────────────────────────────────────────────────────────────────────────────────
// A relative drags `person` onto `target` as their parent, child, brother/sister or spouse. Whatever directly linked
// the two before is taken away first, then the new link is made with the organizer's own link tools. Only the rows
// that changed are kept (before and after), so an undo puts back exactly those and nothing else.
const MOVE_RELS = ['parent', 'child', 'sibling', 'spouse'];
async function treeRows(env) {
  const people = {}, unions = {};
  for (const r of (await env.DB.prepare('SELECT id,parent_union FROM people').all()).results) people[r.id] = r.parent_union || null;
  for (const r of (await env.DB.prepare('SELECT id,a,b,notes FROM unions').all()).results) unions[r.id] = { a: r.a || null, b: r.b || null, notes: r.notes || null };
  return { people, unions };
}
function rowDiff(before, after) {
  const people = {}, unions = {};
  for (const id of new Set([...Object.keys(before.people), ...Object.keys(after.people)]))
    if ((before.people[id] ?? null) !== (after.people[id] ?? null) && id in before.people && id in after.people) people[id] = [before.people[id], after.people[id]];
  for (const id of new Set([...Object.keys(before.unions), ...Object.keys(after.unions)])) {
    const b = before.unions[id] || null, a = after.unions[id] || null;
    if (JSON.stringify(b) !== JSON.stringify(a)) unions[id] = [b, a];
  }
  return { people, unions };
}
// Put the "before" side of a change back; `check` first makes sure nobody has changed those rows since.
async function revertChange(env, change, check) {
  if (check) {
    const now = await treeRows(env);
    for (const [id, [, after]] of Object.entries(change.people)) if (!(id in now.people) || (now.people[id] ?? null) !== (after ?? null)) return false;
    for (const [id, [, after]] of Object.entries(change.unions)) if (JSON.stringify(now.unions[id] || null) !== JSON.stringify(after)) return false;
  }
  const st = [];
  for (const [id, [before]] of Object.entries(change.unions)) if (before) st.push(env.DB.prepare('INSERT INTO unions (id,a,b,notes) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET a=excluded.a, b=excluded.b, notes=excluded.notes').bind(id, before.a, before.b, before.notes));
  for (const [id, [before]] of Object.entries(change.people)) st.push(env.DB.prepare('UPDATE people SET parent_union=? WHERE id=?').bind(before, id));
  for (const [id, [before]] of Object.entries(change.unions)) if (!before) st.push(env.DB.prepare('DELETE FROM unions WHERE id=?').bind(id));
  if (st.length) await env.DB.batch(st);
  return true;
}
const parentsIn = (rows, pid) => { const u = rows.people[pid] && rows.unions[rows.people[pid]]; return u ? [u.a, u.b].filter(Boolean) : []; };
const childrenIn = (rows, pid) => Object.keys(rows.people).filter((k) => { const u = rows.unions[rows.people[k]]; return u && (u.a === pid || u.b === pid); });
const spousesIn = (rows, pid) => Object.values(rows.unions).filter((u) => (u.a === pid && u.b) || (u.b === pid && u.a)).map((u) => (u.a === pid ? u.b : u.a));
const siblingsIn = (rows, pid) => Object.keys(rows.people).filter((k) => k !== pid && rows.people[pid] && rows.people[k] === rows.people[pid]);
// Who `pid` is to whom, as plain lists, for the before/after the relative sees.
function relationsOf(rows, pid) {
  return { parents: parentsIn(rows, pid).sort(), children: childrenIn(rows, pid).sort(), spouses: [...new Set(spousesIn(rows, pid))].sort(), siblings: siblingsIn(rows, pid).sort() };
}
async function doMove(env, m) {
  const P = m.person, T = m.target;
  const before = await treeRows(env);
  if (!(P in before.people) || !(T in before.people)) throw new Error('That person is no longer on the tree.');
  if (P === T) throw new Error('Drop them on someone else.');
  // 1. Take away whatever directly linked the two.
  if (parentsIn(before, P).includes(T)) await applyUnlink(env, { kind: 'parent', child: P, parent: T });
  if (parentsIn(before, T).includes(P)) await applyUnlink(env, { kind: 'parent', child: T, parent: P });
  if (m.rel !== 'spouse' && spousesIn(before, P).includes(T)) await applyUnlink(env, { kind: 'spouse', person: P, spouse: T, kids: 'spouse' });
  if (m.rel !== 'sibling' && before.people[P] && before.people[P] === before.people[T]) await env.DB.prepare('UPDATE people SET parent_union=NULL WHERE id=?').bind(P).run();
  // 2. Make the new link. applyLink reads "target is anchor's <rel>".
  try {
    await applyLink(env, { anchor: T, target: P, rel: m.rel, union: m.union || undefined, shareChildren: false });
  } catch (e) {
    await revertChange(env, rowDiff(before, await treeRows(env)), false);
    throw e;
  }
  await tidyUnions(env);
  const after = await treeRows(env);
  return { before, after, change: rowDiff(before, after) };
}
// The before/after, in names, for the confirm sheet and the organizer.
async function moveStory(env, P, before, after) {
  const ids = new Set();
  const b = relationsOf(before, P), a = relationsOf(after, P);
  for (const r of [b, a]) for (const k in r) r[k].forEach((x) => ids.add(x));
  const names = {};
  for (const id of ids) { const q = await getPerson(env, id); if (q) names[id] = fullName(q); }
  const diff = {};
  for (const k of ['parents', 'children', 'spouses', 'siblings']) {
    const gained = a[k].filter((x) => !b[k].includes(x)), lost = b[k].filter((x) => !a[k].includes(x));
    if (gained.length || lost.length) diff[k] = { gained: gained.map((x) => ({ id: x, name: names[x] || '' })), lost: lost.map((x) => ({ id: x, name: names[x] || '' })) };
  }
  return diff;
}
// Which family group a new child would go under, when the target has more than one partner.
async function moveChoices(env, m) {
  if (m.rel !== 'child') return [];
  const us = (await env.DB.prepare('SELECT * FROM unions WHERE a=?1 OR b=?1').bind(m.target).all()).results;
  if (us.length < 2) return [];
  const out = [];
  for (const u of us) { const other = u.a === m.target ? u.b : u.a; const o = other ? await getPerson(env, other) : null; out.push({ union: u.id, with: o ? fullName(o) : null }); }
  return out;
}

// "Miriam Cox Jr." -> first / last / suffix. Anything fancier is left for the organizer to tidy.
function splitName(text) {
  const t = clean(text, 120).replace(/\s+/g, ' ').split(' ').filter(Boolean);
  let suffix = null;
  if (t.length > 1 && /^(jr|sr|ii|iii|iv|v)\.?$/i.test(t[t.length - 1])) {
    const x = t.pop().replace(/\.$/, '').toLowerCase();
    suffix = x === 'jr' ? 'Jr.' : x === 'sr' ? 'Sr.' : x.toUpperCase();
  }
  return { first: t.shift() || 'Unnamed', last: t.join(' ') || null, suffix };
}
// The family group for one or two parents: their couple if recorded, otherwise a new one.
async function unionForParents(env, parents, checks) {
  if (parents.length === 2) {
    const u = await unionOf(env, parents[0], parents[1]);
    if (u) return u.id;
    const id = newId('u');
    await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,?)').bind(id, parents[0], parents[1]).run();
    return id;
  }
  if (parents.length === 1) {
    const us = (await env.DB.prepare('SELECT * FROM unions WHERE a=?1 OR b=?1').bind(parents[0]).all()).results;
    if (us.length === 1) {
      const other = us[0].a === parents[0] ? us[0].b : us[0].a;
      if (other && checks) { const o = await getPerson(env, other); checks.push(`Only one parent was picked; placed under ${o ? fullName(o) : 'their recorded partner'} as the other parent.`); }
      return us[0].id;
    }
    const id = newId('u');
    await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,NULL)').bind(id, parents[0]).run();
    if (us.length > 1 && checks) checks.push('Only one parent was picked and that parent had more than one partner — confirm the other parent.');
    return id;
  }
  return null;
}
// A parent who isn't on the tree yet: added as a placeholder ("needs checking"),
// under their own parents when the relative knew them (e.g. Jeffrey's mother Miriam under Moses & Lucille).
async function placeholderParent(env, text, ups, role, childName) {
  const nm = splitName(text);
  const known = [];
  for (const id of (Array.isArray(ups) ? ups : []).filter(Boolean).slice(0, 2)) if (await getPerson(env, id)) known.push(id);
  const pu = await unionForParents(env, known, null);
  const pid = newId('p');
  const note = `Added by ${childName} as their ${role}${known.length ? '' : '; their own parents weren’t known'}. Please confirm.`;
  await insertPerson(env, pid, { ...nm, verify: note }, pu);
  return pid;
}

// The guided "add yourself" form: one person plus who their parents / spouse are.
async function applyIntake(env, s, submitter) {
  if (s.claim) return applyClaim(env, s, submitter);
  const person = s.person || {};
  const checks = [];
  const parents = (Array.isArray(s.parents) ? s.parents : []).filter(Boolean).slice(0, 2);
  for (const p of parents) if (!(await getPerson(env, p))) throw new Error('A parent they picked is no longer on the tree.');
  const childName = [clean(person.first, 80), clean(person.last, 80)].filter(Boolean).join(' ') || 'a relative';
  if (!s.mother && clean(s.motherText, 120) && parents.length < 2) parents.push(await placeholderParent(env, s.motherText, s.motherParents, 'mother', childName));
  if (!s.father && clean(s.fatherText, 120) && parents.length < 2) parents.push(await placeholderParent(env, s.fatherText, s.fatherParents, 'father', childName));
  const parentUnion = await unionForParents(env, parents, checks);
  if (s.spouseText) checks.push(`Spouse named as "${clean(s.spouseText, 120)}" (not on the tree yet).`);
  const pid = newId('p');
  await insertPerson(env, pid, { ...person, verify: checks.join(' ') || null, notes: person.notes }, parentUnion);
  if (s.spouse && (await getPerson(env, s.spouse))) await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,?)').bind(newId('u'), s.spouse, pid).run();
  if (s.heirloom && clean(s.heirloom.title, 200)) {
    await env.DB.prepare('INSERT INTO heirlooms (id,person,title,story,photo,attested_by,created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(newId('h'), pid, clean(s.heirloom.title, 200), clean(s.heirloom.story, 5000), clean(s.heirloom.photo, 80), submitter, Date.now()).run();
  }
  await approvePhotos(env, [person.photo, s.heirloom && s.heirloom.photo]);
  return pid;
}

// "Is this you?" — yes: the relative takes over the entry that's already there
// (often a placeholder someone else added) instead of making a second one.
async function applyClaim(env, s, submitter) {
  const id = s.claim, person = s.person || {};
  const cur = await getPerson(env, id);
  if (!cur) throw new Error('The entry they said was them is no longer on the tree.');
  const sets = [], vals = [], checks = [];
  for (const k of ['first', 'middle', 'last', 'suffix', 'nick', 'born', 'photo']) {
    const v = clean(person[k], k === 'suffix' ? 12 : 80);
    if (v) { sets.push(`${k}=?`); vals.push(v); }
  }
  // Their own parents, only if the tree didn't have any yet.
  const parents = (Array.isArray(s.parents) ? s.parents : []).filter(Boolean).slice(0, 2);
  for (const p of parents) if (!(await getPerson(env, p))) throw new Error('A parent they picked is no longer on the tree.');
  const childName = fullName({ first: clean(person.first, 80) || cur.first, last: clean(person.last, 80) || cur.last });
  if (!cur.parent_union) {
    if (!s.mother && clean(s.motherText, 120) && parents.length < 2) parents.push(await placeholderParent(env, s.motherText, s.motherParents, 'mother', childName));
    if (!s.father && clean(s.fatherText, 120) && parents.length < 2) parents.push(await placeholderParent(env, s.fatherText, s.fatherParents, 'father', childName));
    const pu = await unionForParents(env, parents.filter((p) => p !== id), checks);
    if (pu) { sets.push('parent_union=?'); vals.push(pu); }
  }
  if (s.spouseText) checks.push(`Spouse named as "${clean(s.spouseText, 120)}" (not on the tree yet).`);
  // The placeholder note is answered; keep anything else that still needs a look.
  const leftover = String(cur.verify || '').split(/(?<=\.)\s+/).filter((t) => t && !/^Added by .* Please confirm\.?$/.test(t) && !/^Added by /.test(t) && !/^Please confirm\.?$/.test(t));
  const verify = [...leftover, ...checks].join(' ') || null;
  sets.push('verify=?'); vals.push(verify);
  await env.DB.prepare(`UPDATE people SET ${sets.join(',')} WHERE id=?`).bind(...vals, id).run();
  if (s.spouse && s.spouse !== id && (await getPerson(env, s.spouse)) && !(await unionOf(env, id, s.spouse)))
    await env.DB.prepare('INSERT INTO unions (id,a,b) VALUES (?,?,?)').bind(newId('u'), s.spouse, id).run();
  if (s.heirloom && clean(s.heirloom.title, 200)) {
    await env.DB.prepare('INSERT INTO heirlooms (id,person,title,story,photo,attested_by,created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(newId('h'), id, clean(s.heirloom.title, 200), clean(s.heirloom.story, 5000), clean(s.heirloom.photo, 80), submitter, Date.now()).run();
  }
  await approvePhotos(env, [person.photo, s.heirloom && s.heirloom.photo]);
  await tidyUnions(env);
  return id;
}

// "This is me": the relative sent the form from a phone holding a passkey that isn't tied to anyone yet. Approving it
// ties that passkey to the entry (new, or the existing one they said was them). Never to someone who already has a passkey.
async function linkIntakePasskey(env, sub, pid) {
  if (!sub.cred || !pid) return;
  const has = (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE person=?').bind(pid).first()).n;
  if (has) {
    await logEvent(env, { type: 'identity.claim_conflict', severity: 'warning', needs: 'review', subject: { person: pid },
      summary: 'A "This is me" request was approved for someone who already has a passkey, so the new passkey was not linked.' });
    return;
  }
  await env.DB.prepare('UPDATE passkeys SET person=? WHERE cred_id=? AND person IS NULL').bind(pid, sub.cred).run();
  await logEvent(env, { type: 'identity.claim_linked', severity: 'notice', subject: { person: pid }, summary: 'A "This is me" request was approved and the passkey linked.' });
}
async function approveSubmission(env, sub) {
  const s = JSON.parse(sub.payload);
  const who = sub.submitter || 'a family member';
  if (sub.kind === 'intake') { const pid = await applyIntake(env, s, who); await linkIntakePasskey(env, sub, pid); return pid; }
  if (sub.kind === 'link') { if (s.rel === 'same') throw new Error('Only the organizer can merge duplicates.'); await applyLink(env, s); return s.anchor; }
  if (sub.kind === 'person') { const id = await applyRelative(env, s.rel, s.anchor, s.union, s.data || {}); await approvePhotos(env, [s.data && s.data.photo]); return id; }
  if (sub.kind === 'edit') {
    if (!(await getPerson(env, s.anchor))) throw new Error('That person is no longer on the tree.');
    const sets = [], vals = [];
    for (const k of PERSON_FIELDS) if (s.data && typeof s.data[k] === 'string' && s.data[k].trim()) { sets.push(`${k}=?`); vals.push(clean(s.data[k])); }
    if (sets.length) await env.DB.prepare(`UPDATE people SET ${sets.join(',')} WHERE id=?`).bind(...vals, s.anchor).run();
    await approvePhotos(env, [s.data && s.data.photo]);
    return s.anchor;
  }
  if (sub.kind === 'heirloom') {
    const d = s.data || {}; const person = s.anchor || d.person;
    if (!(await getPerson(env, person))) throw new Error('That person is no longer on the tree.');
    await env.DB.prepare('INSERT INTO heirlooms (id,person,title,story,photo,attested_by,created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(newId('h'), person, clean(d.title, 200), clean(d.story, 5000), clean(d.photo, 80), who, Date.now()).run();
    await approvePhotos(env, [d.photo]);
    return person;
  }
  if (sub.kind === 'gallery') {
    const person = s.anchor;
    if (!(await getPerson(env, person))) throw new Error('That person is no longer on the tree.');
    const items = (Array.isArray(s.items) ? s.items : []).slice(0, MAX_GALLERY_BATCH).filter((i) => i && typeof i.photo === 'string' && /^[\w-]{1,80}$/.test(i.photo));
    if (!items.length) throw new Error('No photos in this entry.');
    let t = Date.now();
    for (const i of items) {
      await env.DB.prepare('INSERT INTO gallery (id,person,photo,stage,year,caption,added_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .bind(newId('g'), person, i.photo, STAGES.has(i.stage) ? i.stage : 'other', clean(i.year, 10), clean(i.caption, 300), who, t++).run();
    }
    await approvePhotos(env, items.map((i) => i.photo));
    return person;
  }
  throw new Error('Unknown entry type.');
}

// Direct edits by the organizer from the tree page (add / edit / remove).
const WRITABLE = {
  people: { cols: ['first', 'middle', 'last', 'suffix', 'nick', 'born', 'died', 'notes', 'verify', 'photo', 'parentUnion', 'order'], map: { parentUnion: 'parent_union', order: 'ord' } },
  unions: { cols: ['a', 'b', 'notes', 'order'], map: { order: 'ord' } },
  heirlooms: { cols: ['person', 'title', 'story', 'photo', 'by', 'at'], map: { by: 'attested_by', at: 'created_at' } },
  gallery: { cols: ['person', 'photo', 'stage', 'year', 'caption', 'by', 'at'], map: { by: 'added_by', at: 'created_at' } },
};
async function adminWrite(env, op) {
  const spec = WRITABLE[op.col];
  if (!spec || typeof op.id !== 'string' || !/^[\w.-]{1,80}$/.test(op.id)) throw new Error('Bad write.');
  if (op.op === 'delete') {
    await env.DB.prepare(`DELETE FROM ${op.col} WHERE id=?`).bind(op.id).run();
    if (op.col === 'people') await env.DB.prepare('DELETE FROM passkeys WHERE person=?').bind(op.id).run();
    return;
  }
  const data = op.data || {};
  const cols = Object.keys(data).filter((k) => spec.cols.includes(k));
  const dbCols = cols.map((k) => spec.map[k] || k);
  const vals = cols.map((k) => (data[k] === null || data[k] === undefined || data[k] === '' ? null : typeof data[k] === 'number' ? data[k] : String(data[k]).slice(0, 5000)));
  if (op.op === 'set') {
    await env.DB.prepare(`DELETE FROM ${op.col} WHERE id=?`).bind(op.id).run();
    const extra = op.col === 'people' ? ',created_at' : '';
    await env.DB.prepare(`INSERT INTO ${op.col} (id${dbCols.map((c) => ',' + c).join('')}${extra}) VALUES (?${dbCols.map(() => ',?').join('')}${extra ? ',?' : ''})`)
      .bind(op.id, ...vals, ...(extra ? [Date.now()] : [])).run();
  } else if (op.op === 'update') {
    if (!cols.length) return;
    await env.DB.prepare(`UPDATE ${op.col} SET ${dbCols.map((c) => c + '=?').join(',')} WHERE id=?`).bind(...vals, op.id).run();
  } else throw new Error('Bad write.');
  if (op.col === 'people' && data.photo) await approvePhotos(env, [data.photo]);
  if (op.col === 'heirlooms' && data.photo) await approvePhotos(env, [data.photo]);
}

// ---------- the family's own name for its tree (organizer sets it in Settings, or after an import) ----------
export const NAME_DEFAULTS = { name: 'Our Family Tree', short: 'OneClade', family: '' };
async function treeNames(env) {
  const out = { ...NAME_DEFAULTS };
  try { for (const r of (await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('name','short','family')").all()).results) if (r.value) out[r.key] = r.value; } catch (e) {}
  return out;
}
export const htmlEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function fillNames(html, n) {
  const data = JSON.stringify({ name: n.name, short: n.short, family: n.family, named: !!n.named, platform: !!n.platform }).replace(/</g, '\\u003c');
  return html.replaceAll('{{TREE_NAME}}', htmlEsc(n.name)).replaceAll('{{TREE_SHORT}}', htmlEsc(n.short)).replace('<head>', `<head>\n<script>window.TREE=${data};</script>`);
}
async function manifestFor(env, start) {
  const n = await treeNames(env), m = JSON.parse(manifestJson);
  m.name = n.name; m.short_name = n.short; if (start) m.start_url = start; else if (env.FAMILY_ID) m.start_url = '/?f=' + env.FAMILY_ID;
  return m;
}

// ---------- bringing in an existing family tree (GEDCOM, read in the organizer's browser by /gedcom.js) ----------
const MAX_IMPORT = 2500;
const REF_RE = /^@?[\w.-]{1,40}@?$/;
async function importTree(env, body) {
  const people = Array.isArray(body.people) ? body.people : [], unions = Array.isArray(body.unions) ? body.unions : [];
  const same = body.same && typeof body.same === 'object' ? body.same : {}, children = Array.isArray(body.children) ? body.children : [];
  if (!people.length && !unions.length) throw new Error('There is no one new to add from this file.');
  if (people.length > MAX_IMPORT || unions.length > MAX_IMPORT) throw new Error(`That is more than ${MAX_IMPORT} people. Choose “Only blood relatives” to bring in a smaller part.`);
  const existing = new Set((await env.DB.prepare('SELECT id FROM people').all()).results.map((r) => r.id));
  const batch = newId('imp'), now = Date.now();
  const pid = {}, uid = {};
  for (const [ref, id] of Object.entries(same)) { if (!REF_RE.test(ref) || !existing.has(String(id))) throw new Error('Someone matched in the file is no longer on the tree. Start the import again.'); pid[ref] = String(id); }
  let n = 0;
  for (const p of people) { if (!p || !REF_RE.test(String(p.ref)) || pid[p.ref]) throw new Error('The file has a person twice.'); pid[p.ref] = `p-${batch.slice(4)}-${++n}`; }
  n = 0;
  for (const u of unions) { if (!u || !REF_RE.test(String(u.ref)) || uid[u.ref]) throw new Error('The file has a family twice.'); uid[u.ref] = `u-${batch.slice(4)}-${++n}`; }
  // a couple already on the tree is used, not doubled
  const pairs = {};
  for (const r of (await env.DB.prepare('SELECT id,a,b FROM unions').all()).results) pairs[[r.a || '', r.b || ''].sort().join('|')] = r.id;
  const stmts = [], newUnions = [];
  for (const u of unions) {
    const a = u.a ? pid[u.a] : null, b = u.b ? pid[u.b] : null;
    if ((u.a && !a) || (u.b && !b)) throw new Error('A family in the file names someone who is not in it.');
    const known = a && b && pairs[[a, b].sort().join('|')];
    if (known) { uid[u.ref] = known; continue; }
    newUnions.push(u.ref);
    stmts.push(env.DB.prepare('INSERT INTO unions (id,a,b,notes,ord,import_batch) VALUES (?,?,?,?,?,?)').bind(uid[u.ref], a, b, clean(u.notes, 500), null, batch));
  }
  let ord = 0;
  for (const p of people) {
    const pu = p.parentUnion ? uid[p.parentUnion] : null;
    if (p.parentUnion && !pu) throw new Error('Someone in the file has parents who are not in it.');
    stmts.push(env.DB.prepare('INSERT INTO people (id,first,middle,last,suffix,nick,born,died,notes,verify,photo,parent_union,ord,created_at,import_batch) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(pid[p.ref], clean(p.first, 80) || 'Unnamed', clean(p.middle, 80), clean(p.last, 80), clean(p.suffix, 12), clean(p.nick, 80), clean(p.born, 10), clean(p.died, 10), clean(p.notes, 1000), null, null, pu, ord++, now, batch));
  }
  // people already on the tree who have no parents yet get the parents this file brings; anyone who already has parents keeps them
  const linked = [];
  for (const c of children.slice(0, MAX_IMPORT)) {
    const person = String(c.person || ''), pu = uid[c.parentUnion];
    if (!existing.has(person) || !pu) continue;
    const cur = await env.DB.prepare('SELECT parent_union FROM people WHERE id=?').bind(person).first();
    if (cur && cur.parent_union) continue;
    linked.push({ person, parent_union: pu });
    stmts.push(env.DB.prepare('UPDATE people SET parent_union=? WHERE id=? AND parent_union IS NULL').bind(pu, person));
  }
  stmts.push(env.DB.prepare('INSERT INTO imports (id,source,filename,people,unions,linked,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(batch, clean(body.source, 120), clean(body.filename, 160), people.length, newUnions.length, JSON.stringify(linked), now));
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return { id: batch, people: people.length, unions: newUnions.length, linked: linked.length, matched: Object.keys(same).length };
}
// Undo: take the import's people and couples back off the tree. Anyone who has since gained photos, heirlooms,
// a sign-in or private plans stays, so nothing a relative added is lost.
async function undoImport(env, id) {
  const imp = await env.DB.prepare('SELECT * FROM imports WHERE id=?').bind(id).first();
  if (!imp) throw new Error('That import was not found.');
  if (imp.undone_at) return { removed: 0, kept: 0 };
  const ids = (await env.DB.prepare('SELECT id FROM people WHERE import_batch=?').bind(id).all()).results.map((r) => r.id);
  const kept = new Set();
  for (const [table, col] of [['heirlooms', 'person'], ['gallery', 'person'], ['invites', 'person'], ['sessions', 'person'], ['private_items', 'owner'], ['private_items', 'recipient'], ['designations', 'recipient'], ['passkeys', 'person']]) {
    for (const r of (await env.DB.prepare(`SELECT DISTINCT ${col} AS p FROM ${table} WHERE ${col} IN (SELECT id FROM people WHERE import_batch=?)`).bind(id).all()).results) kept.add(r.p);
  }
  const unionIds = (await env.DB.prepare('SELECT id,a,b FROM unions WHERE import_batch=?').bind(id).all()).results;
  const keepUnion = new Set(unionIds.filter((u) => kept.has(u.a) || kept.has(u.b)).map((u) => u.id));
  const goUnions = unionIds.map((u) => u.id).filter((u) => !keepUnion.has(u));
  const stmts = [];
  for (const l of JSON.parse(imp.linked || '[]')) if (!keepUnion.has(l.parent_union)) stmts.push(env.DB.prepare('UPDATE people SET parent_union=NULL WHERE id=? AND parent_union=?').bind(l.person, l.parent_union));
  for (const u of goUnions) stmts.push(env.DB.prepare('UPDATE people SET parent_union=NULL WHERE parent_union=?').bind(u), env.DB.prepare('DELETE FROM unions WHERE id=?').bind(u));
  for (const p of ids) if (!kept.has(p)) stmts.push(env.DB.prepare('DELETE FROM people WHERE id=?').bind(p));
  stmts.push(env.DB.prepare('UPDATE imports SET undone_at=? WHERE id=?').bind(Date.now(), id));
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  return { removed: ids.length - kept.size, kept: kept.size };
}

// ---------- router ----------
// One family's tree: everything below runs against env.DB (that family's database) and the family's own settings.
// Single-family deployments call it directly; the multi-family platform (src/platform.js) calls it inside each family's store.
export async function handleFamily(request, env) {
  {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    try {
      { const pk = await passkeyRoute(request, env, PK); if (pk) return pk; }
      if (path === '/api/join' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (!env.FAMILY_CODE) return fail('The family code has not been set up yet.', 503);
        if (!env.FAMILY_ID && await tooManyTries(env.DB, 'join:' + clientKey(request), 15)) { await logCodeFailure(env, request); return fail('Too many tries. Wait a few minutes and try again.', 429); }
        if (!safeEqual(normalizeCode(body.code), normalizeCode(env.FAMILY_CODE))) { await logCodeFailure(env, request); return fail('That code didn’t match. Check the card and try again.', 403); }
        await logEvent(env, { type: 'auth.code_join', severity: 'info', summary: 'A phone joined with the family code.', group: 'codejoin:' + new Date().toISOString().slice(0, 13) , summaryFor: (n) => `${n} phones joined with the family code this hour.` });
        const v = await memberCookieValue(env);
        return json({ ok: true }, 200, { 'set-cookie': `fam=${v}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` });
      }
      if (path === '/api/me') {
        let person = await whoAmI(request, env);
        const member = await isMember(request, env);
        let link = null, headers = {};
        if (!person && member) {
          const t = await ticketPasskey(request, env, PK);
          if (t && t.person && (await getPerson(env, t.person))) {
            // The organizer approved "This is me": this phone (which proved it holds that passkey) is now signed in as them.
            // Their estate still asks for the passkey itself (no pk_at here).
            const sid = randomToken(), now = Date.now();
            await env.DB.prepare('INSERT INTO sessions (id_hash,person,created_at,last_seen,revoked) VALUES (?,?,?,?,0)').bind(await sha256(sid), t.person, now, now).run();
            await dropTicket(request, env, PK);
            headers = new Headers(JSON_HEADERS);
            headers.append('set-cookie', `who=${sid}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
            headers.append('set-cookie', 'pkc=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
            person = t.person;
          } else if (t) {
            const sub = await env.DB.prepare("SELECT status FROM submissions WHERE cred=? AND kind='intake' ORDER BY created_at DESC LIMIT 1").bind(t.cred_id).first();
            link = { ready: true, pending: !!(sub && sub.status === 'pending') };
          } else link = { ready: false, pending: false };
        }
        const p = person ? await getPerson(env, person) : null;
        const body = { member, admin: await isAdmin(request, env), person, name: p ? fullName(p) : null, olive: oliveConnected(env), passkey: await passkeyStatus(request, env, PK, person), link };
        if (headers instanceof Headers) return new Response(JSON.stringify(body), { status: 200, headers });
        return json(body);
      }
      // A personal link: one use, then this phone is signed in as that relative (and joined to the family).
      if (path === '/api/claim-invite' && method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const t = String(body.token || '');
        if (!t || t.length > 64) return fail('That link isn’t complete. Ask the organizer for a new one.');
        const inv = await env.DB.prepare('SELECT * FROM invites WHERE token_hash=?').bind(await sha256(t)).first();
        if (!inv) return fail('That link isn’t valid. Ask the organizer for a new one.', 404);
        if (inv.used_at) return fail('That link was already used. Ask the organizer for a new one.', 410);
        if (inv.expires_at < Date.now()) return fail('That link has expired. Ask the organizer for a new one.', 410);
        const p = await getPerson(env, inv.person);
        if (!p) return fail('That person is no longer on the tree.', 404);
        const sid = randomToken(), now = Date.now();
        await env.DB.batch([
          env.DB.prepare('UPDATE invites SET used_at=? WHERE token_hash=? AND used_at IS NULL').bind(now, inv.token_hash),
          env.DB.prepare('INSERT INTO sessions (id_hash,person,created_at,last_seen,revoked) VALUES (?,?,?,?,0)').bind(await sha256(sid), inv.person, now, now),
        ]);
        const headers = new Headers(JSON_HEADERS);
        headers.append('set-cookie', `who=${sid}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
        if (env.FAMILY_CODE) headers.append('set-cookie', `fam=${await memberCookieValue(env)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
        return new Response(JSON.stringify({ ok: true, person: inv.person, name: fullName(p) }), { status: 200, headers });
      }
      // For leaving Facebook's browser: ?personal=1 carries this phone's sign-in (opened straight into the browser on Android);
      // without it only family membership travels (for a link the relative copies and pastes by hand).
      if (path === '/api/handoff' && method === 'GET') {
        const token = await makeHandoff(request, env, url.searchParams.get('personal') === '1');
        if (!token) return fail('Join the family first.', 401);
        return json({ token, url: `${url.origin}/?h=${token}` });
      }
      // ---- Olive (the estate layer, a separate app) ----
      // Olive reads only the family's shape: names, birth/death years, who is whose child and who married whom.
      // No photos, stories, notes, heirlooms, private plans or intakes ever leave through here.
      if (path === '/api/olive/tree' && method === 'GET') {
        if (!env.OLIVE_SECRET) return fail('Olive is not connected.', 404);
        const auth = request.headers.get('authorization') || '';
        if (!safeEqual(auth, 'Olive ' + (await hmacHex(env.OLIVE_SECRET, 'tree-read-v1')))) return fail('Not allowed.', 401);
        return json(await oliveTreeShape(env));
      }
      // A five-minute, single-use pass that signs the person this phone is signed in as into Olive.
      if (path === '/api/olive/link' && method === 'GET') {
        if (!oliveConnected(env)) return fail('Olive is not connected yet.', 404);
        const pid = await whoAmI(request, env);
        const p = pid ? await getPerson(env, pid) : null;
        if (!p) return fail('Open your personal sign-in link first, so Olive knows it’s you.', 403);
        { const g = await estateGate(request, env, PK, pid); if (g) return g; }
        const to = ({ 'estate-help': '/estate-help', 'plan-file': '/plan-file' })[url.searchParams.get('to')];
        const olive = String(env.OLIVE_URL).replace(/\/$/, '');
        // On the platform: a one-use pass that Olive redeems through the private binding. No shared secret.
        if (env.FAMILY_ID && env.PLATFORM && !env.OLIVE_SECRET) {
          const token = await issueOlivePass(env, env.FAMILY_ID, pid, fullName(p), url.origin);
          return json({ url: `${olive}/enter?p=${token}${to ? '&next=' + encodeURIComponent(to) : ''}` });
        }
        const body = btoa(JSON.stringify({ aud: 'olive', p: pid, n: fullName(p), t: url.origin, k: env.TREE_ID || 'clark', jti: randomToken(), exp: Date.now() + 5 * 60e3 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const sig = await hmacHex(env.OLIVE_SECRET, 'enter-v1.' + body);
        return json({ url: `${String(env.OLIVE_URL).replace(/\/$/, '')}/enter?t=${body}.${sig}${to ? '&next=' + encodeURIComponent(to) : ''}` });
      }
      if (path === '/api/signout-me' && method === 'POST') {
        const c = readCookie(request, 'who');
        if (c) await env.DB.prepare('UPDATE sessions SET revoked=1 WHERE id_hash=?').bind(await sha256(c)).run();
        const all = url.searchParams.get('all') === '1';   // all the way out: the family code (or a passkey) is needed again
        if (all) await dropTicket(request, env, PK);
        const headers = new Headers(JSON_HEADERS);
        for (const k of all ? ['who', 'fam', 'pkc'] : ['who']) headers.append('set-cookie', `${k}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
      }

      // A relative's invite link: let the person who opens it add themselves, and nothing else.
      if (path === '/invited' && method === 'GET') {
        const t = url.searchParams.get('t') || '';
        const row = t && t.length < 100 ? await env.DB.prepare('SELECT * FROM cousin_invites WHERE token_hash=?').bind(await sha256(t)).first() : null;
        if (!row || row.expires_at < Date.now() || row.uses >= COUSIN_USES) return new Response(null, { status: 302, headers: { location: '/join?why=invite', 'cache-control': 'no-store' } });
        const h = new Headers({ location: '/add?invited=1', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        h.append('set-cookie', `ginv=${t}; Path=/; Max-Age=${COUSIN_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`);
        return new Response(null, { status: 302, headers: h });
      }

      const member = await isMember(request, env);
      const admin = await isAdmin(request, env);

      if (path === '/api/invite-info' && method === 'GET') {
        const g = await guestInvite(request, env);
        if (!g) return json({ guest: false });
        const p = await getPerson(env, g.by_person);
        return json({ guest: true, from: p ? fullName(p) : 'A relative' });
      }
      if (path === '/api/invite-cousin' && method === 'POST') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const me = await whoAmI(request, env);
        if (!me) return fail('Tap “This is me” on your own card first, so the family knows who sent the invite.', 403);
        if (await tooManyTries(env.DB, 'cousin:' + me, 10, 864e5)) return fail('That’s a lot of invites in one day. Try again tomorrow.', 429);
        const t = randomToken(), now = Date.now();
        await env.DB.prepare('INSERT INTO cousin_invites (id,token_hash,by_person,created_at,expires_at,uses) VALUES (?,?,?,?,?,0)').bind(newId('ci'), await sha256(t), me, now, now + COUSIN_DAYS * 864e5).run();
        const p = await getPerson(env, me);
        return json({ url: `${url.origin}/invited?t=${t}${env.FAMILY_ID ? '&f=' + env.FAMILY_ID : ''}`, days: COUSIN_DAYS, from: p ? fullName(p) : '' });
      }
      // Which look someone picked (Roomy / Balanced / Quick). Saved per person so it follows them to their other phones.
      if (path === '/api/prefs') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const me = await whoAmI(request, env);
        if (method === 'GET') {
          if (!me) return json({ prefs: {} });
          const rows = (await env.DB.prepare('SELECT key, value FROM prefs WHERE person=?').bind(me).all()).results;
          return json({ prefs: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
        }
        if (method === 'POST') {
          if (!me) return fail('Tap “This is me” on your own card first.', 403);
          const b = await request.json().catch(() => ({}));
          if (b.look !== undefined && !LOOKS.has(b.look)) return fail('That look isn’t one of the three.');
          if (b.look) await env.DB.prepare('INSERT INTO prefs (person,key,value,updated_at) VALUES (?,?,?,?) ON CONFLICT(person,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').bind(me, 'look', b.look, Date.now()).run();
          return json({ ok: true });
        }
      }
      // "This week": new photos, heirlooms and people from the last month, newest first.
      if (path === '/api/news' && method === 'GET') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const since = Date.now() - 30 * 864e5, items = [];
        const gal = (await env.DB.prepare('SELECT person, added_by, COUNT(*) AS n, MAX(created_at) AS at, MAX(photo) AS photo FROM gallery WHERE created_at>? GROUP BY person, added_by ORDER BY at DESC LIMIT 12').bind(since).all()).results;
        for (const g of gal) { const p = await getPerson(env, g.person); if (p) items.push({ kind: 'photos', at: g.at, person: p.id, name: fullName(p), first: p.first || fullName(p), n: g.n, by: g.added_by || '', photo: g.photo }); }
        const hs = (await env.DB.prepare('SELECT id, person, title, photo, created_at AS at FROM heirlooms WHERE created_at>? ORDER BY created_at DESC LIMIT 8').bind(since).all()).results;
        for (const h of hs) { const p = await getPerson(env, h.person); if (p) items.push({ kind: 'heirloom', at: h.at, person: p.id, name: fullName(p), first: p.first || fullName(p), title: h.title || '', photo: h.photo || null }); }
        const joined = (await env.DB.prepare("SELECT payload, created_at AS at FROM submissions WHERE kind='intake' AND status='approved' AND created_at>? ORDER BY created_at DESC LIMIT 8").bind(since).all()).results;
        for (const j of joined) { let pl = {}; try { pl = JSON.parse(j.payload); } catch {} const nm = [pl.first, pl.last].filter(Boolean).join(' '); if (nm) items.push({ kind: 'joined', at: j.at, name: nm, first: pl.first || nm }); }
        items.sort((a, b) => b.at - a.at);
        return json({ items: items.slice(0, 20) });
      }

      // Device diagnostics from the tree page: screen size, phone model and painting events only.
      if (path === '/api/diag' && method === 'POST') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const body = (await request.text()).slice(0, 6000);
        await env.DB.prepare('INSERT INTO diag (id,at,ua,data) VALUES (?,?,?,?)').bind(newId('d'), Date.now(), (request.headers.get('user-agent') || '').slice(0, 300), body).run();
        await env.DB.prepare('DELETE FROM diag WHERE id NOT IN (SELECT id FROM diag ORDER BY at DESC LIMIT 200)').run();
        return json({ ok: true });
      }
      if (path === '/api/tree' && method === 'GET') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const t = await loadTree(env);
        t.designations = await visibleDesignations(env, t, admin ? null : await whoAmI(request, env), admin);
        return json(t);
      }
      // Private plans. Note: no isAdmin() branch anywhere here, on purpose — the organizer gets the same view as any relative.
      if (path === '/api/private' && method === 'GET') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const me = await whoAmI(request, env);
        const view = await privateView(env, me);
        // Your own plans and what's been left to you open only after a passkey check; what the family may see stays visible.
        const g = me ? await estateGate(request, env, PK, me) : null;
        if (g) { const j = await g.json(); return json({ ...view, mine: [], toMe: [], locked: j.code }); }
        return json(view);
      }
      if (path === '/api/private' && method === 'POST') {
        const me = await whoAmI(request, env);
        if (!me) return fail('Private plans need your personal sign-in link, so only you can see them.', 403);
        { const g = await estateGate(request, env, PK, me); if (g) return g; }
        const b = await request.json().catch(() => ({}));
        if (b.id) {
          const own = await env.DB.prepare('SELECT owner FROM private_items WHERE id=?').bind(String(b.id)).first();
          if (!own || own.owner !== me) return fail('Only the owner can change this.', 403);
        }
        const title = clean(b.title, 140);
        if (!title) return fail('Give it a short name, like “Life insurance” or “The land on Hwy 80”.');
        const recipient = b.recipient && (await getPerson(env, b.recipient)) ? b.recipient : null;
        const recipientText = recipient ? null : clean(b.recipientText, 120);
        if (!recipient && !recipientText) return fail('Pick who it goes to, or type their name.');
        if (recipient === me) return fail('Pick who it goes to — not yourself.');
        const kind = PRIVATE_KINDS.includes(b.kind) ? b.kind : 'other';
        const timing = b.timing === 'life' ? 'life' : 'after';
        const rs = b.recipientSees === 'now' ? 'now' : 'after';
        const fs = ['now', 'after'].includes(b.familySees) ? b.familySees : 'no';
        const now = Date.now();
        if (b.id) {
          const cur = await env.DB.prepare('SELECT owner FROM private_items WHERE id=?').bind(String(b.id)).first();
          if (!cur || cur.owner !== me) return fail('Only the owner can change this.', 403);
          await env.DB.prepare('UPDATE private_items SET kind=?,title=?,details=?,recipient=?,recipient_text=?,timing=?,recipient_sees=?,family_sees=?,updated_at=? WHERE id=?')
            .bind(kind, title, clean(b.details, 2000), recipient, recipientText, timing, rs, fs, now, String(b.id)).run();
          return json({ ok: true, id: b.id });
        }
        const id = newId('pv');
        await env.DB.prepare('INSERT INTO private_items (id,owner,kind,title,details,recipient,recipient_text,timing,recipient_sees,family_sees,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(id, me, kind, title, clean(b.details, 2000), recipient, recipientText, timing, rs, fs, now, now).run();
        return json({ ok: true, id });
      }
      const pvm = path.match(/^\/api\/private\/([\w-]+)$/);
      if (pvm && method === 'DELETE') {
        const me = await whoAmI(request, env);
        const cur = await env.DB.prepare('SELECT owner FROM private_items WHERE id=?').bind(pvm[1]).first();
        if (!cur) return json({ ok: true });
        if (!me || cur.owner !== me) return fail('Only the owner can remove this.', 403);
        { const g = await estateGate(request, env, PK, me); if (g) return g; }
        await env.DB.prepare('DELETE FROM private_items WHERE id=?').bind(pvm[1]).run();
        return json({ ok: true });
      }
      // Pass an heirloom down: only its owner (signed in as themselves) or the organizer, marked as such.
      if (path === '/api/designations' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const h = await env.DB.prepare('SELECT * FROM heirlooms WHERE id=?').bind(String(b.heirloom || '')).first();
        if (!h) return fail('That heirloom is no longer on the tree.', 404);
        const me = admin ? null : await whoAmI(request, env);
        if (!admin && me !== h.person) return fail('Only the owner can decide who this passes to. Ask the family organizer for your personal sign-in link.', 403);
        if (!admin) { const g = await estateGate(request, env, PK, me); if (g) return g; }
        const recipient = b.recipient && (await getPerson(env, b.recipient)) ? b.recipient : null;
        const recipientText = recipient ? null : clean(b.recipientText, 120);
        if (!recipient && !recipientText) return fail('Pick who it goes to, or type their name.');
        if (recipient === h.person) return fail('That’s the owner — pick who it passes to.');
        const visibility = b.visibility === 'after' ? 'after' : 'family';
        const setBy = admin && me !== h.person ? 'organizer' : 'owner', now = Date.now();
        await env.DB.prepare(`INSERT INTO designations (id,heirloom,owner,recipient,recipient_text,visibility,note,set_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(heirloom) DO UPDATE SET owner=excluded.owner, recipient=excluded.recipient, recipient_text=excluded.recipient_text, visibility=excluded.visibility,
          note=excluded.note, set_by=excluded.set_by, updated_at=excluded.updated_at`)
          .bind(newId('ds'), h.id, h.person, recipient, recipientText, visibility, clean(b.note, 500), setBy, now, now).run();
        return json({ ok: true });
      }
      const dm = path.match(/^\/api\/designations\/([\w-]+)$/);
      if (dm && method === 'DELETE') {
        const d = await env.DB.prepare('SELECT * FROM designations WHERE heirloom=? OR id=?').bind(dm[1], dm[1]).first();
        if (!d) return json({ ok: true });
        if (!admin && (await whoAmI(request, env)) !== d.owner) return fail('Only the owner can change this.', 403);
        if (!admin) { const g = await estateGate(request, env, PK, d.owner); if (g) return g; }
        await env.DB.prepare('DELETE FROM designations WHERE id=?').bind(d.id).run();
        return json({ ok: true });
      }

      const blob = path.match(/^\/(?:api\/photos|_blob)\/([\w-]{1,80})$/);
      if (blob && method === 'GET') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const row = await env.DB.prepare('SELECT mime,data,approved FROM photos WHERE id=?').bind(blob[1]).first();
        if (!row || (!row.approved && !admin)) return new Response('Not found', { status: 404 });
        return new Response(new Uint8Array(row.data), { headers: { 'content-type': row.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
      }

      if (path === '/api/photos' && method === 'POST') {
        if (!member && !admin && !(await guestInvite(request, env))) return fail('Open the family link first.', 401);
        const mime = (request.headers.get('content-type') || '').split(';')[0];
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return fail('Please send a photo (JPEG, PNG or WebP).');
        const buf = await request.arrayBuffer();
        if (!buf.byteLength) return fail('The photo was empty.');
        if (buf.byteLength > MAX_PHOTO_BYTES) return fail('That photo is too large.', 413);
        const id = newId('ph');
        await env.DB.prepare('INSERT INTO photos (id,mime,data,approved,created_at) VALUES (?,?,?,?,?)').bind(id, mime, buf, admin ? 1 : 0, Date.now()).run();
        return json({ id });
      }

      // Move someone (relatives): preview, make the move, undo it. The organizer is told and can put it back.
      if ((path === '/api/move/preview' || path === '/api/move') && method === 'POST') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const b = await request.json().catch(() => ({}));
        const m = { person: String(b.person || ''), target: String(b.target || ''), rel: String(b.rel || ''), union: b.union ? String(b.union) : null };
        if (!MOVE_RELS.includes(m.rel) || !m.person || !m.target) return fail('Drop them on someone.');
        const choices = await moveChoices(env, m);
        if (choices.length && !(m.union && choices.some((c) => c.union === m.union))) return json({ choices });
        if (await tooManyTries(env.DB, (path === '/api/move' ? 'move:' : 'mvp:') + clientKey(request), path === '/api/move' ? 30 : 120)) return fail('That’s a lot of moves. Wait a few minutes and try again.', 429);
        let r;
        try { r = await doMove(env, m); } catch (e) { return fail(e.message || 'That move doesn’t work.'); }
        const story = await moveStory(env, m.person, r.before, r.after);
        if (path === '/api/move/preview' || !Object.keys(r.change.people).length && !Object.keys(r.change.unions).length) {
          if (path === '/api/move/preview') await revertChange(env, r.change, false);
          return json({ ok: true, preview: path === '/api/move/preview', unchanged: !Object.keys(r.change.people).length && !Object.keys(r.change.unions).length, story });
        }
        const by = await whoAmI(request, env);
        const id = newId('mv'), P = await getPerson(env, m.person), T = await getPerson(env, m.target), B = by ? await getPerson(env, by) : null;
        const summary = { person: fullName(P), target: fullName(T), by: B ? fullName(B) : null, rel: m.rel, story };
        await env.DB.prepare("INSERT INTO moves (id,at,by_person,person,target,rel,summary,change,status) VALUES (?,?,?,?,?,?,?,?,'applied')")
          .bind(id, Date.now(), by, m.person, m.target, m.rel, JSON.stringify(summary), JSON.stringify(r.change)).run();
        const word = { parent: 'parent', child: 'child', sibling: 'brother or sister', spouse: 'spouse' }[m.rel];
        await logEvent(env, { type: 'tree.move', severity: 'notice', needs: 'review', subject: { person: m.person, move: id },
          summary: `${B ? fullName(B) : 'A relative'} moved ${fullName(P)}: now ${fullName(T)}’s ${word}.` });
        return json({ ok: true, id, story });
      }
      const mvu = path.match(/^\/api\/move\/(mv-[\w]{1,24})\/undo$/);
      if (mvu && method === 'POST') {
        if (!member && !admin) return fail('Open the family link first.', 401);
        const mv = await env.DB.prepare('SELECT * FROM moves WHERE id=?').bind(mvu[1]).first();
        if (!mv) return fail('That change is gone.', 404);
        if (mv.status === 'undone') return json({ ok: true, already: true });
        const by = await whoAmI(request, env);
        if (!admin && !(mv.by_person ? mv.by_person === by : Date.now() - mv.at < 30 * 60e3)) return fail('Only the person who made that change can undo it here. The family organizer can put it back.', 403);
        if (!(await revertChange(env, JSON.parse(mv.change), true))) return fail('The tree has changed there since, so it can’t be undone in one step. The family organizer can fix it.', 409);
        await env.DB.prepare("UPDATE moves SET status='undone', done_by='relative', done_at=? WHERE id=?").bind(Date.now(), mv.id).run();
        return json({ ok: true });
      }
      // Your own recent moves, so this phone can say when the organizer put one back.
      if (path === '/api/move/mine' && method === 'GET') {
        const by = await whoAmI(request, env);
        if (!by) return json({ moves: [] });
        const rows = (await env.DB.prepare('SELECT id,at,status,done_by,done_at,summary FROM moves WHERE by_person=? AND at>? ORDER BY at DESC LIMIT 20').bind(by, Date.now() - 14 * 864e5).all()).results;
        return json({ moves: rows.map((r) => ({ id: r.id, at: r.at, status: r.status, doneBy: r.done_by, doneAt: r.done_at, ...JSON.parse(r.summary) })) });
      }

      if (path === '/api/submissions' && method === 'POST') {
        const guest = !member && !admin ? await guestInvite(request, env) : null;
        if (!member && !admin && !guest) return fail('Open the family link first.', 401);
        const text = await request.text();
        if (text.length > MAX_SUBMISSION_BYTES) return fail('That entry is too long.', 413);
        let body; try { body = JSON.parse(text); } catch { return fail('Bad entry.'); }
        if (!SUBMISSION_KINDS.has(body.kind)) return fail('Bad entry type.');
        const submitter = clean(body.submitter, 100);
        const { submitter: _s, by: _b, at: _a, ...payload } = body;
        if (guest) {
          // An invite link only lets someone add themselves; the organizer still approves them.
          if (body.kind !== 'intake' || body.helper) return fail('An invite can only be used to add yourself.', 403);
          const from = await getPerson(env, guest.by_person);
          payload.invitedBy = from ? fullName(from) : 'a relative';
          delete payload.claim;
          await env.DB.prepare('UPDATE cousin_invites SET uses=uses+1 WHERE id=?').bind(guest.id).run();
          await logEvent(env, { type: 'invite.used', severity: 'notice', needs: 'approve', subject: { person: guest.by_person },
            summary: `${String(submitter || 'Someone').slice(0, 80)} added themselves from ${payload.invitedBy}’s invite. Check they’re family before you approve.` });
        }
        const id = newId('s');
        // Someone adding themselves (not for a relative) from a phone with a passkey not tied to anyone yet: carry the passkey.
        let cred = null;
        if (body.kind === 'intake' && !body.helper) { const t = await ticketPasskey(request, env, PK); if (t && !t.person) cred = t.cred_id; }
        await env.DB.prepare("INSERT INTO submissions (id,kind,payload,submitter,status,created_at,cred) VALUES (?,?,?,?,'pending',?,?)")
          .bind(id, body.kind, JSON.stringify(payload), submitter, Date.now(), cred).run();
        if (cred) await logEvent(env, { type: 'identity.claim_pending', severity: 'notice', needs: 'approve', subject: { display_name: String(submitter || '').slice(0, 80) },
          summary: 'A relative added themselves from their own phone with a passkey. Approve only if you’re sure it’s really them.' });
        return json({ ok: true, id });
      }

      // ----- organizer only -----
      // Organizer passkey sign-in (Clark tree; OneClade organizers sign in at the front door).
      if (!env.FAMILY_ID && path === '/api/org-passkey/login-options' && method === 'POST') {
        if (await tooManyTries(env.DB, 'orgpk:' + clientKey(request), 20)) return fail('Too many tries. Wait a few minutes and try again.', 429);
        const o = await orgLoginOptions(env.DB, url, 'organizer');
        return o.error ? fail(o.error, o.status) : json(o);
      }
      if (!env.FAMILY_ID && path === '/api/org-passkey/login' && method === 'POST') {
        const r = await orgLogin(env.DB, url, await request.json().catch(() => ({})));
        if (r.error) {
          const dev = await tag(clientKey(request));
          await logEvent(env, { type: 'org.signin_failures', severity: 'notice', needs: 'review', group: 'orgfail:' + dev, subject: { device: 'd_' + dev },
            summary: '1 failed organizer passkey sign-in.', summaryFor: (n) => `${n} failed organizer sign-ins from one device in the last hour.`, raise: (n) => (n >= 10 ? 'critical' : n >= 3 ? 'warning' : 'notice') });
          return fail(r.error, r.status);
        }
        await logEvent(env, { type: 'org.signin', severity: 'notice', summary: 'The organizer signed in with a passkey.' });
        return json({ ok: true, token: await newOrgSession(env.DB) });
      }
      // Sign out on all my phones: ends every sign-in for the person this phone is signed in as.
      // Languages (beta): a relative says a translated phrase sounds wrong. It lands in the organizer's Activity.
      if (path === '/api/i18n-report' && method === 'POST') {
        if (!(await isMember(request, env))) return fail('Join the family first.', 401);
        if (await tooManyTries(env.DB, 'i18n:' + clientKey(request), 10)) return fail('Thanks, that’s plenty for now.', 429);
        const b = await request.json().catch(() => ({}));
        const lang = String(b.lang || '').replace(/[^a-z]/g, '').slice(0, 5), text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 150);
        if (!text) return fail('Say what sounds wrong.', 400);
        await logEvent(env, { type: 'i18n.report', severity: 'notice', needs: 'review', summary: `Translation report (${lang}): ${text}` });
        return json({ ok: true });
      }
      if (path === '/api/signout-everywhere' && method === 'POST') {
        const me = await whoAmI(request, env);
        if (!me) return fail('This phone isn’t signed in as anyone.', 401);
        await env.DB.prepare('UPDATE sessions SET revoked=1 WHERE person=? AND revoked=0').bind(me).run();
        await logEvent(env, { type: 'auth.signout_all', severity: 'notice', summary: 'Someone signed out on all of their phones.', subject: { person: me } });
        const hd = new Headers(JSON_HEADERS); hd.append('set-cookie', 'who=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: hd });
      }
      if (path.startsWith('/api/admin/')) {
        if (!admin) {
          if ((request.headers.get('authorization') || '').startsWith('Bearer ')) {
            const dev = await tag(clientKey(request));
            await logEvent(env, { type: 'org.signin_failures', severity: 'notice', needs: 'review', group: 'orgfail:' + dev, subject: { device: 'd_' + dev },
              summary: '1 wrong organizer key.', summaryFor: (n) => `${n} wrong organizer keys from one device in the last hour.`, raise: (n) => (n >= 10 ? 'critical' : n >= 3 ? 'warning' : 'notice') });
          }
          return fail('Organizer password needed.', 401);
        }
        // ---- security: family code, activity, organizer passkeys ----
        if (path === '/api/admin/family-code' && method === 'POST') {
          if (!env.setFamilyCode) return fail('This family’s code can’t be changed here.', 400);
          const b = await request.json().catch(() => ({}));
          const code = newJoinCode(), memberKey = b.everyone ? newMemberKey() : null;
          await env.setFamilyCode(code, memberKey);
          await logEvent(env, b.everyone
            ? { type: 'org.code_rotated', severity: 'warning', summary: 'The organizer made a new family code and signed out everyone who came in with the old one.' }
            : { type: 'org.code_rotated', severity: 'notice', summary: 'The organizer made a new family code.' });
          return json({ ok: true, code, url: `${url.origin}/join?code=${encodeURIComponent(code)}`, everyone: !!b.everyone });
        }
        if (path === '/api/admin/events' && method === 'GET') return json({ events: await listEvents(env, { limit: Number(url.searchParams.get('limit')) || 200 }) });
        if (!env.FAMILY_ID && path === '/api/admin/org-passkeys' && method === 'GET') return json({ passkeys: (await orgPasskeys(env.DB, 'organizer')).map((c) => ({ id: c.cred_id, label: c.label, created_at: c.created_at, last_used: c.last_used })) });
        if (!env.FAMILY_ID && path === '/api/admin/org-passkey/register-options' && method === 'POST') {
          const names = await treeNames(env);
          return json(await orgRegisterOptions(env.DB, url, { account: 'organizer', userName: `${names.short} organizer`, rpName: names.short }));
        }
        if (!env.FAMILY_ID && path === '/api/admin/org-passkey/register' && method === 'POST') {
          const b = await request.json().catch(() => ({}));
          const r = await orgRegister(env.DB, url, b, 'organizer', b.label);
          if (r.error) return fail(r.error, r.status);
          await logEvent(env, { type: 'org.passkey_added', severity: 'notice', summary: 'An organizer passkey was added.' });
          return json({ ok: true });
        }
        const delOrgPk = path.match(/^\/api\/admin\/org-passkeys\/([A-Za-z0-9_-]{8,200})$/);
        if (!env.FAMILY_ID && delOrgPk && method === 'DELETE') {
          await orgDeletePasskey(env.DB, 'organizer', delOrgPk[1]);
          await logEvent(env, { type: 'org.passkey_removed', severity: 'warning', summary: 'An organizer passkey was removed.' });
          return json({ ok: true });
        }
        if (!env.FAMILY_ID && path === '/api/admin/signout-organizers' && method === 'POST') {
          await endAllOrgSessions(env.DB);
          await logEvent(env, { type: 'org.signout_all', severity: 'notice', summary: 'All organizer sign-ins were ended.' });
          return json({ ok: true });
        }
        if (!env.FAMILY_ID && path === '/api/admin/signout' && method === 'POST') {
          await endOrgSession(env.DB, (request.headers.get('authorization') || '').slice(7));
          return json({ ok: true });
        }
        if (path === '/api/admin/check') return json({ ok: true });
        if (path === '/api/admin/invite' && method === 'POST') {
          const b = await request.json().catch(() => ({}));
          const p = await getPerson(env, b.person);
          if (!p) return fail('That person is no longer on the tree.', 404);
          const t = randomToken(), now = Date.now();
          await env.DB.prepare('INSERT INTO invites (token_hash,person,created_at,expires_at,used_at) VALUES (?,?,?,?,NULL)').bind(await sha256(t), p.id, now, now + INVITE_DAYS * 864e5).run();
          return json({ ok: true, url: `${url.origin}/me?t=${t}${env.FAMILY_ID ? '&f=' + env.FAMILY_ID : ''}`, name: fullName(p), days: INVITE_DAYS });
        }
        if (path === '/api/admin/signin-status' && method === 'GET') {
          const id = url.searchParams.get('person');
          const s = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(last_seen) AS seen FROM sessions WHERE person=? AND revoked=0').bind(id).first();
          const i = await env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE person=? AND used_at IS NULL AND expires_at>?').bind(id, Date.now()).first();
          return json({ phones: s.n, lastSeen: s.seen, openLinks: i.n });
        }
        if (path === '/api/admin/signout-person' && method === 'POST') {
          const b = await request.json().catch(() => ({}));
          await env.DB.batch([
            env.DB.prepare('UPDATE sessions SET revoked=1 WHERE person=?').bind(b.person),
            env.DB.prepare('DELETE FROM invites WHERE person=? AND used_at IS NULL').bind(b.person),
          ]);
          return json({ ok: true });
        }
        if (path === '/api/admin/olive-status') {
          const url = String(env.OLIVE_URL || '');
          return json({ secret: !!env.OLIVE_SECRET, url: url || null, urlLooksRight: oliveUrlOk(url) });
        }
        if (path === '/api/admin/joinlink') return json({ code: env.FAMILY_CODE || null, url: `${url.origin}/join?code=${encodeURIComponent(env.FAMILY_CODE || '')}` });
        if (path === '/api/admin/submissions' && method === 'GET') {
          const rows = (await env.DB.prepare("SELECT * FROM submissions WHERE status='pending' ORDER BY created_at").all()).results;
          return json({ submissions: rows.map((r) => ({ id: r.id, kind: r.kind, submitter: r.submitter, at: r.created_at, passkey: !!r.cred, payload: JSON.parse(r.payload) })) });
        }
        const act = path.match(/^\/api\/admin\/submissions\/([\w-]{1,80})\/(approve|decline)$/);
        if (act && method === 'POST') {
          const sub = await env.DB.prepare("SELECT * FROM submissions WHERE id=? AND status='pending'").bind(act[1]).first();
          if (!sub) return fail('That entry was already handled.', 404);
          let person = null;
          if (act[2] === 'approve') person = await approveSubmission(env, sub);
          await env.DB.prepare('UPDATE submissions SET status=? WHERE id=?').bind(act[2] === 'approve' ? 'approved' : 'declined', sub.id).run();
          return json({ ok: true, person });
        }
        if (path === '/api/admin/moves' && method === 'GET') {
          const rows = (await env.DB.prepare('SELECT id,at,status,done_by,done_at,summary FROM moves ORDER BY at DESC LIMIT 60').all()).results;
          return json({ moves: rows.map((r) => ({ id: r.id, at: r.at, status: r.status, doneBy: r.done_by, doneAt: r.done_at, ...JSON.parse(r.summary) })) });
        }
        const amv = path.match(/^\/api\/admin\/moves\/(mv-[\w]{1,24})\/(keep|undo)$/);
        if (amv && method === 'POST') {
          const mv = await env.DB.prepare('SELECT * FROM moves WHERE id=?').bind(amv[1]).first();
          if (!mv) return fail('That change is gone.', 404);
          if (amv[2] === 'keep') { await env.DB.prepare("UPDATE moves SET status='kept', done_by='organizer', done_at=? WHERE id=? AND status='applied'").bind(Date.now(), mv.id).run(); return json({ ok: true }); }
          if (mv.status === 'undone') return json({ ok: true, already: true });
          if (!(await revertChange(env, JSON.parse(mv.change), true))) return fail('The tree has changed there since, so this can’t be put back in one step. Fix it on the person’s card.', 409);
          await env.DB.prepare("UPDATE moves SET status='undone', done_by='organizer', done_at=? WHERE id=?").bind(Date.now(), mv.id).run();
          await logEvent(env, { type: 'tree.move_undone', severity: 'info', subject: { move: mv.id }, summary: 'The organizer put back a relative’s move.' });
          return json({ ok: true });
        }
        if (path === '/api/admin/link' && method === 'POST') {
          const body = await request.json();
          const result = await applyLink(env, body);
          return json({ ok: true, result });
        }
        if (path === '/api/admin/unlink' && method === 'POST') {
          const result = await applyUnlink(env, await request.json());
          return json({ ok: true, result });
        }
        if (path === '/api/admin/settings' && method === 'POST') {
          const b = await request.json().catch(() => ({}));
          const name = clean(b.name, 80), short = clean(b.short, 24), family = clean(b.family, 40);
          if (!name) return fail('Give the tree a name.');
          await env.DB.batch([['name', name], ['short', short || name.slice(0, 24)], ['family', family || '']].map(([k, v]) => env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, v)));
          return json({ ok: true, ...(await treeNames(env)) });
        }
        if (path === '/api/admin/import' && method === 'POST') {
          const r = await importTree(env, await request.json());
          await logEvent(env, { type: 'data.import', severity: 'notice', summary: `A family file was imported${r && r.people ? ` (${r.people} people)` : ''}.` });
          return json(r);
        }
        if (path === '/api/admin/imports' && method === 'GET') return json({ imports: (await env.DB.prepare('SELECT id,source,filename,people,unions,created_at,undone_at FROM imports ORDER BY created_at DESC LIMIT 20').all()).results });
        const undo = path.match(/^\/api\/admin\/imports\/(imp-[\w]{1,20})\/undo$/);
        if (undo && method === 'POST') {
          const r = await undoImport(env, undo[1]);
          await logEvent(env, { type: 'data.bulk_delete', severity: 'warning', needs: 'review', summary: 'An import was undone, removing the people it added.' });
          return json(r);
        }
        if (path === '/api/admin/write' && method === 'POST') {
          const body = await request.json();
          const ops = Array.isArray(body.ops) ? body.ops.slice(0, 20) : [];
          for (const op of ops) await adminWrite(env, op);
          return json({ ok: true });
        }
        return fail('Not found', 404);
      }

      if (path.startsWith('/api/')) return fail('Not found', 404);
      const page = PAGES[path] || PAGES[path.replace(/\/$/, '')];
      // The installed app (or a link carried out of Facebook's browser) arrives with ?h=: trade it for cookies, then drop it from the address.
      if (page && method === 'GET' && url.searchParams.has('h') && page[1].startsWith('text/html')) {
        const cookies = await claimHandoff(request, env, url.searchParams.get('h'));
        url.searchParams.delete('h');
        const headers = new Headers({ location: url.pathname + url.search, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        cookies.forEach((c) => headers.append('set-cookie', c));
        return new Response(null, { status: 302, headers });
      }
      // A home-screen app on iPhone starts with the address in its manifest; a personal manifest carries this phone's sign-in into it.
      if (path === '/manifest.webmanifest' && method === 'GET' && HANDOFF_RE.test(url.searchParams.get('h') || '')) {
        const m = await manifestFor(env, '/?h=' + url.searchParams.get('h') + (env.FAMILY_ID ? '&f=' + env.FAMILY_ID : ''));
        return new Response(JSON.stringify(m), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
      }
      if (path === '/manifest.webmanifest' && (method === 'GET' || method === 'HEAD')) return new Response(method === 'HEAD' ? null : JSON.stringify(await manifestFor(env)), { headers: { 'content-type': 'application/manifest+json', ...PAGE_HEADERS } });
      const isHtml = page && page[1].startsWith('text/html');
      const names = isHtml ? await treeNames(env) : null;
      if (names) names.platform = !!env.FAMILY_ID;
      if (names) { const set = await env.DB.prepare("SELECT 1 AS x FROM settings WHERE key='name'").first().catch(() => null); names.named = !!set; }
      if (page && method === 'GET' && page[1].startsWith('text/html') && separateAppJar(request.headers.get('user-agent'))) {
        const h = await makeHandoff(request, env, true);
        if (h) return new Response(fillNames(page[0], names).replace('<link rel="manifest" href="/manifest.webmanifest?v=2">', `<link rel="manifest" href="/manifest.webmanifest?v=2&h=${h}">`), { headers: { 'content-type': page[1], ...PAGE_HEADERS, 'cache-control': 'private, no-cache' } });
      }
      if (page && (method === 'GET' || method === 'HEAD')) return new Response(method === 'HEAD' ? null : isHtml ? fillNames(page[0], names) : page[0], { headers: { 'content-type': page[1], ...(page[2] ? ICON_HEADERS : PAGE_HEADERS) } });
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    } catch (err) {
      return fail(err && err.message ? err.message : 'Something went wrong.', 500);
    }
  }
}

import { platformFetch, Family, OliveGate, issueOlivePass } from './platform.js';
import { passkeyRoute, estateGate, passkeyStatus, ticketPasskey, dropTicket } from './passkeys.js';
import { clarkFamilyKeys, newJoinCode, newMemberKey, tooManyTries, clientKey, tag, logEvent, listEvents, logCodeFailure,
  orgPasskeys, orgRegisterOptions, orgRegister, orgLoginOptions, orgLogin, orgDeletePasskey, newOrgSession, orgSessionValid, endOrgSession, endAllOrgSessions } from './security.js';
// What the passkey module needs from here (passed in, so it stays a separate file).
const PK = { whoAmI: (r, e) => whoAmI(r, e), isMember: (r, e) => isMember(r, e), memberCookieValue: (e) => memberCookieValue(e), getPerson: (e, id) => getPerson(e, id),
  fullName: (p) => fullName(p), treeNames: (e) => treeNames(e), readCookie: (r, n) => readCookie(r, n), sha256: (t) => sha256(t), randomToken: () => randomToken(), logEvent: (e, ev) => logEvent(e, ev) };
export { Family, OliveGate };
import { serveMedia } from './media.js';
export default {
  fetch(request, env) {
    // One web address only (passkeys belong to the address they were saved on): when CANONICAL_HOST is set,
    // www. and the workers.dev address send people there, keeping the path.
    const host = new URL(request.url).hostname, canon = env.CANONICAL_HOST;
    if (canon && host !== canon && (host === 'www.' + canon || host.endsWith('.workers.dev'))) {
      const to = new URL(request.url); to.protocol = 'https:'; to.hostname = canon; to.port = '';
      return new Response(null, { status: 308, headers: { location: to.toString(), 'cache-control': 'max-age=3600' } });
    }
    // How-to videos are the same for every family, so they're served before any family is chosen.
    if (new URL(request.url).pathname.startsWith('/media/') && env.ASSETS && (request.method === 'GET' || request.method === 'HEAD')) return serveMedia(request, env);
    return env.FAMILIES ? platformFetch(request, env) : clarkFamilyKeys(env).then((e) => handleFamily(request, e));
  },
};

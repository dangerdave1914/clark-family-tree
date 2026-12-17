// Passkeys for Branch — carried over from the HBCU silo's device-key design (dtl-hbcu-sandbox/device-key,
// governance/access-control.md), minus the PRF vault encryption, which waits for a key-recovery plan.
//
// What a passkey does here:
//   - It replaces the family code after the first time. A relative types the code once, saves a passkey, and from then
//     on Face ID / a fingerprint / the phone's PIN signs them in on any phone that has their Apple or Google passwords.
//   - The passkey's user handle names the family ("<family id>.<person or random>"), so the Branch front page knows
//     which family a passkey belongs to without the relative choosing one.
//   - A passkey saved while signed in as yourself is bound to you. From then on your estate (private plans, heirloom
//     pass-downs, the way into Olive) opens only after a passkey check in the last 15 minutes. A personal link alone,
//     even a fresh one from the organizer, no longer opens it.
//
// Rules kept from the silo's real-phone tests: one passkey prompt per tap (the pages start every prompt from a button),
// user verification required, and only public keys are stored. Each family's passkeys live in that family's own store.
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

export const FRESH_MS = 15 * 60e3;
const CHALLENGE_MS = 5 * 60e3;

const reply = (body, status = 200, cookies = []) => {
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers });
};
const refuse = (error, status = 400, code) => reply(code ? { error, code } : { error }, status);
const cookie = (k, v) => `${k}=${v}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
const randomId = () => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(18)));

// The family a passkey's user handle names (platform front page), or null.
export function familyFromUserHandle(userHandle) {
  try {
    const s = new TextDecoder().decode(isoBase64URL.toBuffer(String(userHandle || '')));
    const fid = s.split('.')[0];
    return /^f[0-9a-f]{20}$/.test(fid) ? fid : null;
  } catch { return null; }
}

async function sessionRow(request, env, h) {
  const c = h.readCookie(request, 'who');
  if (!c || c.length > 64) return null;
  return env.DB.prepare('SELECT id_hash, person, pk_at FROM sessions WHERE id_hash=? AND revoked=0').bind(await h.sha256(c)).first();
}
const myPasskeys = async (env, person) => (await env.DB.prepare('SELECT cred_id, transports FROM passkeys WHERE person=?').bind(person).all()).results;

// Passkey facts for /api/me.
export async function passkeyStatus(request, env, h, me) {
  if (!me) return { mine: 0, fresh: false };
  const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE person=?').bind(me).first()).n;
  const s = await sessionRow(request, env, h);
  return { mine: n, fresh: !!(n && s && s.pk_at && Date.now() - s.pk_at < FRESH_MS) };
}

// The estate gate. Returns null when this phone may act on `me`'s estate now, or the refusal to send.
export async function estateGate(request, env, h, me) {
  if (!me) return refuse('This needs your personal sign-in, so only you can see it.', 403, 'personal');
  const st = await passkeyStatus(request, env, h, me);
  if (!st.mine) return refuse('Your plans are protected by a passkey. Save one on this phone first: it takes Face ID, a fingerprint or your phone’s PIN.', 403, 'passkey-setup');
  if (!st.fresh) return refuse('Confirm it’s you with your passkey to open your plans.', 403, 'passkey-check');
  return null;
}

async function newChallenge(env, kind, person, challenge) {
  const id = randomId();
  await env.DB.prepare('DELETE FROM pk_challenges WHERE expires_at < ?').bind(Date.now()).run();
  await env.DB.prepare('INSERT INTO pk_challenges (id,challenge,kind,person,expires_at) VALUES (?,?,?,?,?)').bind(id, challenge, kind, person || null, Date.now() + CHALLENGE_MS).run();
  return id;
}
async function takeChallenge(env, id, kind) {
  const row = await env.DB.prepare('SELECT * FROM pk_challenges WHERE id=? AND kind=?').bind(String(id || ''), kind).first();
  if (!row) return null;
  await env.DB.prepare('DELETE FROM pk_challenges WHERE id=?').bind(row.id).run();   // one use, even if it fails below
  return row.expires_at >= Date.now() ? row : null;
}

async function checkAssertion(env, url, response, expectedChallenge) {
  const row = await env.DB.prepare('SELECT * FROM passkeys WHERE cred_id=?').bind(String(response && response.id || '')).first();
  if (!row) return { error: refuse('This passkey isn’t saved for this family. Use your family code instead.', 404, 'unknown-passkey') };
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response, expectedChallenge, expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: true,
      credential: { id: row.cred_id, publicKey: isoBase64URL.toBuffer(row.public_key), counter: row.counter, transports: row.transports ? JSON.parse(row.transports) : undefined },
    });
  } catch { v = null; }
  if (!v || !v.verified) return { error: refuse('That passkey check didn’t go through. Try again.', 401) };
  await env.DB.prepare('UPDATE passkeys SET counter=?, last_used=? WHERE cred_id=?').bind(v.authenticationInfo.newCounter, Date.now(), row.cred_id).run();
  return { row };
}


// ---- "This is me" tickets: this phone holds a passkey that isn't tied to anyone yet ----
const TICKET_MS = 30 * 864e5;
async function ticketCookie(env, h, credId) {
  const t = h.randomToken(), now = Date.now();
  await env.DB.prepare('DELETE FROM pk_tickets WHERE expires_at < ? OR cred_id = ?').bind(now, credId).run();
  await env.DB.prepare('INSERT INTO pk_tickets (id_hash,cred_id,created_at,expires_at) VALUES (?,?,?,?)').bind(await h.sha256(t), credId, now, now + TICKET_MS).run();
  return `pkc=${t}; Path=/; Max-Age=${TICKET_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
}
// The passkey this phone proved it holds (and whether it's tied to someone yet), or null.
export async function ticketPasskey(request, env, h) {
  const t = h.readCookie(request, 'pkc');
  if (!t || t.length > 64) return null;
  const row = await env.DB.prepare('SELECT k.cred_id, k.person FROM pk_tickets t JOIN passkeys k ON k.cred_id = t.cred_id WHERE t.id_hash=? AND t.expires_at > ?').bind(await h.sha256(t), Date.now()).first();
  return row || null;
}
export async function dropTicket(request, env, h) {
  const t = h.readCookie(request, 'pkc');
  if (t && t.length <= 64) await env.DB.prepare('DELETE FROM pk_tickets WHERE id_hash=?').bind(await h.sha256(t)).run();
}

// Handles /api/passkey/*. Returns a Response, or null when the path is not a passkey route.
export async function passkeyRoute(request, env, h) {
  const url = new URL(request.url), path = url.pathname;
  if (!path.startsWith('/api/passkey/') || request.method !== 'POST') return null;
  const body = await request.json().catch(() => ({}));
  const rpID = url.hostname;
  const me = await h.whoAmI(request, env);
  const member = await h.isMember(request, env);

  // ---- save a passkey on this phone ----
  if (path === '/api/passkey/register-options') {
    if (!member && !me) return refuse('Join the family first.', 401);
    const mine = me ? await myPasskeys(env, me) : [];
    // A second passkey for the same person needs the first one, so a personal link alone can't add a passkey for someone.
    if (me && mine.length && !(await passkeyStatus(request, env, h, me)).fresh) return refuse('Confirm it’s you with the passkey you already have, then add this one.', 403, 'passkey-check');
    const names = await h.treeNames(env);
    const p = me ? await h.getPerson(env, me) : null;
    const handle = `${env.FAMILY_ID || env.TREE_ID || 'family'}.${me || 'm' + randomId().slice(0, 12)}`.slice(0, 64);
    const options = await generateRegistrationOptions({
      rpName: names.short || 'OneClade', rpID,
      userName: p ? `${h.fullName(p)} · ${names.short}` : `${names.short} family member`,
      userDisplayName: p ? h.fullName(p) : `${names.short} family member`,
      userID: new TextEncoder().encode(handle),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: mine.map((c) => ({ id: c.cred_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
      supportedAlgorithmIDs: [-7, -257],
    });
    return reply({ id: await newChallenge(env, 'reg', me, options.challenge), options });
  }
  if (path === '/api/passkey/register') {
    const ch = await takeChallenge(env, body.id, 'reg');
    if (!ch) return refuse('That took too long. Tap the button again.', 400, 'expired');
    if (!member && !me) return refuse('Join the family first.', 401);
    if ((ch.person || null) !== (me || null)) return refuse('This phone’s sign-in changed. Tap the button again.', 409);
    let v;
    try {
      v = await verifyRegistrationResponse({ response: body.response, expectedChallenge: ch.challenge, expectedOrigin: url.origin, expectedRPID: rpID, requireUserVerification: true });
    } catch { v = null; }
    if (!v || !v.verified) return refuse('The passkey wasn’t saved. Try again.', 400);
    const c = v.registrationInfo.credential;
    await env.DB.prepare('INSERT INTO passkeys (cred_id,person,public_key,counter,transports,synced,created_at,last_used) VALUES (?,?,?,?,?,?,?,?)')
      .bind(c.id, me || null, isoBase64URL.fromBuffer(c.publicKey), c.counter, c.transports ? JSON.stringify(c.transports) : null, v.registrationInfo.credentialBackedUp ? 1 : 0, Date.now(), Date.now()).run();
    if (me) { const s = await sessionRow(request, env, h); if (s) await env.DB.prepare('UPDATE sessions SET pk_at=? WHERE id_hash=?').bind(Date.now(), s.id_hash).run(); }
    // Not signed in as anyone yet: remember on this phone which passkey it holds, for "This is me".
    const cookies = me ? [] : [await ticketCookie(env, h, c.id)];
    await h.logEvent(env, { type: 'auth.passkey_saved', severity: 'info', summary: me ? 'Someone saved a passkey for themselves.' : 'A phone saved a passkey (not linked to anyone yet).', ...(me ? { subject: { person: me } } : {}) });
    return reply({ ok: true, synced: !!v.registrationInfo.credentialBackedUp, personal: !!me }, 200, cookies);
  }

  // ---- sign in with a passkey (no code needed) ----
  if (path === '/api/passkey/login-options') {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: [] });
    return reply({ id: await newChallenge(env, 'login', null, options.challenge), options });
  }
  if (path === '/api/passkey/login') {
    // On the platform the front page may have issued the challenge (before it knew the family) and passes it in.
    let expected = null;
    if (env.FAMILY_ID && request.headers.get('x-branch-internal') === '1') expected = request.headers.get('x-branch-challenge');
    else { const ch = await takeChallenge(env, body.id, 'login'); expected = ch && ch.challenge; }
    if (!expected) return refuse('That took too long. Tap the button again.', 400, 'expired');
    const { row, error } = await checkAssertion(env, url, body.response, expected);
    if (error) return error;
    const cookies = [];
    if (env.FAMILY_CODE) cookies.push(cookie('fam', await h.memberCookieValue(env)));
    let person = null, name = null;
    const p = row.person ? await h.getPerson(env, row.person) : null;
    if (p) {
      const sid = h.randomToken(), now = Date.now();
      await env.DB.prepare('INSERT INTO sessions (id_hash,person,created_at,last_seen,revoked,pk_at) VALUES (?,?,?,?,0,?)').bind(await h.sha256(sid), p.id, now, now, now).run();
      cookies.push(cookie('who', sid));
      person = p.id; name = h.fullName(p);
      await h.logEvent(env, { type: 'auth.new_device', severity: 'notice', subject: { person: p.id }, summary: 'Someone signed in with their passkey on a phone.' });
    } else cookies.push(await ticketCookie(env, h, row.cred_id));   // a passkey not tied to anyone yet: ready for "This is me"
    return reply({ ok: true, person, name }, 200, cookies);
  }

  // ---- confirm it's you (opens your estate for 15 minutes) ----
  if (path === '/api/passkey/check-options') {
    if (!me) return refuse('This needs your personal sign-in, so only you can see it.', 403, 'personal');
    const mine = await myPasskeys(env, me);
    if (!mine.length) return refuse('Save a passkey on this phone first.', 403, 'passkey-setup');
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: mine.map((c) => ({ id: c.cred_id, transports: c.transports ? JSON.parse(c.transports) : undefined })) });
    return reply({ id: await newChallenge(env, 'check', me, options.challenge), options });
  }
  if (path === '/api/passkey/check') {
    const ch = await takeChallenge(env, body.id, 'check');
    if (!ch) return refuse('That took too long. Tap the button again.', 400, 'expired');
    if (!me || ch.person !== me) return refuse('This phone’s sign-in changed. Tap the button again.', 409);
    const { row, error } = await checkAssertion(env, url, body.response, ch.challenge);
    if (error) return error;
    if (row.person !== me) return refuse('That passkey belongs to someone else.', 403);
    const s = await sessionRow(request, env, h);
    if (s) await env.DB.prepare('UPDATE sessions SET pk_at=? WHERE id_hash=?').bind(Date.now(), s.id_hash).run();
    return reply({ ok: true, until: Date.now() + FRESH_MS });
  }
  return refuse('Not found', 404);
}

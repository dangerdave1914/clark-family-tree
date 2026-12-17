// Security pieces shared by the Clark tree and every OneClade family:
//   - family codes an organizer can change, without signing out family who joined with the old one
//   - organizer passkeys (their own list, never mixed with relatives' passkeys)
//   - a limit on tries, for the Clark tree (OneClade's front door has its own in the directory)
//   - the activity log, written in the Agent Watch event format (ai-commons/docs/agent-watch, schema/event.schema.json)
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

// ---------- family codes ----------
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L
export function newJoinCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  const c = [...r].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return c.slice(0, 4) + '-' + c.slice(4);
}
const randomKey = () => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(24)));
export const newMemberKey = randomKey;

// The Clark tree keeps its code in its own database once it has one. The first time, it starts from the FAMILY_CODE
// setting, and the family pass key starts as that same code, so nobody already in is signed out by this change.
export async function clarkFamilyKeys(env) {
  if (!env.FAMILY_CODE && !(await hasKeys(env))) return env;
  let row;
  try {
    row = await env.DB.prepare('SELECT code, member_key FROM family_keys WHERE id=1').first();
    if (!row) {
      await env.DB.prepare('INSERT OR IGNORE INTO family_keys (id,code,member_key,changed_at) VALUES (1,?,?,?)').bind(env.FAMILY_CODE, env.FAMILY_CODE, Date.now()).run();
      row = { code: env.FAMILY_CODE, member_key: env.FAMILY_CODE };
    }
  } catch { return env; }   // table not there yet: keep working from the setting
  return {
    ...env, FAMILY_CODE: row.code, MEMBER_KEY: row.member_key,
    setFamilyCode: async (code, memberKey) => {
      await env.DB.prepare('UPDATE family_keys SET code=?, member_key=COALESCE(?,member_key), changed_at=? WHERE id=1').bind(code, memberKey || null, Date.now()).run();
    },
  };
}
async function hasKeys(env) { try { return !!(await env.DB.prepare('SELECT 1 FROM family_keys WHERE id=1').first()); } catch { return false; } }

// ---------- limits on tries (Clark tree) ----------
export async function tooManyTries(db, key, max, windowMs = 15 * 60e3) {
  const now = Date.now();
  const r = await db.prepare('SELECT count, window_start FROM attempts WHERE key=?').bind(key).first();
  if (!r || now - r.window_start > windowMs) { await db.prepare('INSERT INTO attempts (key,count,window_start) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=1, window_start=excluded.window_start').bind(key, now).run(); return false; }
  if (r.count >= max) return true;
  await db.prepare('UPDATE attempts SET count=count+1 WHERE key=?').bind(key).run();
  return false;
}
export const clientKey = (request) => request.headers.get('cf-connecting-ip') || 'local';
// A short, one-way label for a device or address, so the log can group by it without keeping the address itself.
export async function tag(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ow-tag:' + text));
  return [...new Uint8Array(d)].slice(0, 5).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- activity log (Agent Watch events) ----------
// Never put private content in a summary: no plans, estate details, codes, passwords, keys, links, photos or stories.
const SEV = ['info', 'notice', 'warning', 'critical'];
export async function logEvent(env, ev) {
  try {
    const now = Date.now(), groupKey = ev.group || null;
    if (groupKey) {
      const g = await env.DB.prepare('SELECT id, count FROM events WHERE group_key=? AND at > ? ORDER BY at DESC LIMIT 1').bind(groupKey, now - 3600e3).first();
      if (g) {
        const count = g.count + 1;
        const sev = ev.raise ? ev.raise(count) : ev.severity;
        const summary = ev.summaryFor ? ev.summaryFor(count) : ev.summary;
        await env.DB.prepare('UPDATE events SET at=?, count=?, severity=?, summary=? WHERE id=?').bind(now, count, sev, summary, g.id).run();
        return;
      }
    }
    const id = 'ev_' + randomKey().replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
    await env.DB.prepare('INSERT INTO events (id,at,type,severity,summary,needs,subject,group_key,count) VALUES (?,?,?,?,?,?,?,?,1)')
      .bind(id, now, ev.type, SEV.includes(ev.severity) ? ev.severity : 'info', String(ev.summary || '').slice(0, 200), ev.needs || 'none', ev.subject ? JSON.stringify(ev.subject) : null, groupKey).run();
    if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY at DESC LIMIT 3000)').run();
  } catch { /* the log never breaks the thing being logged */ }
}
// Events in the shared format, newest first.
export async function listEvents(env, { limit = 200, since = 0 } = {}) {
  const rows = (await env.DB.prepare('SELECT * FROM events WHERE at >= ? ORDER BY at DESC LIMIT ?').bind(since, Math.min(500, limit)).all()).results || [];
  const app = env.FAMILY_ID ? 'oneclade' : 'clark-tree', scope = env.FAMILY_ID || 'clark';
  return rows.map((r) => ({
    id: r.id, at: new Date(r.at).toISOString(), app, scope, type: r.type, severity: r.severity, summary: r.summary,
    needs: r.needs, ...(r.subject ? { subject: JSON.parse(r.subject) } : {}), ...(r.count > 1 ? { count: r.count } : {}), ...(r.group_key ? { group: r.group_key } : {}),
  }));
}
// Wrong family codes from one device: one item per device per hour, louder as it grows.
export async function logCodeFailure(env, request) {
  const dev = await tag(clientKey(request));
  await logEvent(env, {
    type: 'auth.code_failures', severity: 'notice', needs: 'review', group: 'codefail:' + dev, subject: { device: 'd_' + dev },
    summary: '1 wrong family code from one device.',
    summaryFor: (n) => `${n} wrong family codes from one device in the last hour.`,
    raise: (n) => (n >= 50 ? 'critical' : n >= 10 ? 'warning' : 'notice'),
  });
}

// ---------- organizer passkeys ----------
// Kept in org_passkeys, apart from relatives' passkeys, with a user handle of "org.<account>", so a relative's passkey
// can never open the organizer page and an organizer passkey never signs anyone into a family as a relative.
const ORG_CHALLENGE_MS = 5 * 60e3;
async function orgChallenge(db, account, challenge) {
  const id = randomKey();
  await db.prepare('DELETE FROM org_pk_challenges WHERE expires_at < ?').bind(Date.now()).run();
  await db.prepare('INSERT INTO org_pk_challenges (id,challenge,account,expires_at) VALUES (?,?,?,?)').bind(id, challenge, account || null, Date.now() + ORG_CHALLENGE_MS).run();
  return id;
}
async function takeOrgChallenge(db, id) {
  const row = await db.prepare('SELECT * FROM org_pk_challenges WHERE id=?').bind(String(id || '')).first();
  if (!row) return null;
  await db.prepare('DELETE FROM org_pk_challenges WHERE id=?').bind(row.id).run();
  return row.expires_at >= Date.now() ? row : null;
}
export async function orgPasskeys(db, account) {
  return (await db.prepare('SELECT cred_id, label, created_at, last_used, transports FROM org_passkeys WHERE account=? ORDER BY created_at').bind(account).all()).results || [];
}
export async function orgRegisterOptions(db, url, { account, userName, rpName }) {
  const mine = await orgPasskeys(db, account);
  const options = await generateRegistrationOptions({
    rpName: rpName || 'OneClade', rpID: url.hostname, userName, userDisplayName: userName,
    userID: new TextEncoder().encode(('org.' + account).slice(0, 64)),
    attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: mine.map((c) => ({ id: c.cred_id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
    supportedAlgorithmIDs: [-7, -257],
  });
  return { id: await orgChallenge(db, account, options.challenge), options };
}
export async function orgRegister(db, url, body, account, label) {
  const ch = await takeOrgChallenge(db, body.id);
  if (!ch || ch.account !== account) return { error: 'That took too long. Tap the button again.', status: 400 };
  let v;
  try { v = await verifyRegistrationResponse({ response: body.response, expectedChallenge: ch.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: true }); } catch { v = null; }
  if (!v || !v.verified) return { error: 'The passkey wasn’t saved. Try again.', status: 400 };
  const c = v.registrationInfo.credential;
  await db.prepare('INSERT OR REPLACE INTO org_passkeys (cred_id,account,public_key,counter,transports,label,created_at,last_used) VALUES (?,?,?,?,?,?,?,NULL)')
    .bind(c.id, account, isoBase64URL.fromBuffer(c.publicKey), c.counter || 0, c.transports ? JSON.stringify(c.transports) : null, String(label || 'Organizer passkey').slice(0, 60), Date.now()).run();
  return { ok: true };
}
// account given: offer only that account's passkeys (Clark). No account: let the phone pick (OneClade front door).
export async function orgLoginOptions(db, url, account) {
  const allow = account ? (await orgPasskeys(db, account)).map((c) => ({ id: c.cred_id, transports: c.transports ? JSON.parse(c.transports) : undefined })) : undefined;
  if (account && !allow.length) return { error: 'No organizer passkey is saved yet. Sign in with the organizer key, then save one.', status: 404 };
  const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: 'required', ...(allow ? { allowCredentials: allow } : {}) });
  return { id: await orgChallenge(db, account, options.challenge), options };
}
export async function orgLogin(db, url, body) {
  const ch = await takeOrgChallenge(db, body.id);
  if (!ch) return { error: 'That took too long. Tap the button again.', status: 400 };
  const row = await db.prepare('SELECT * FROM org_passkeys WHERE cred_id=?').bind(String(body.response && body.response.id || '')).first();
  if (!row || (ch.account && ch.account !== row.account)) return { error: 'That passkey isn’t an organizer passkey here.', status: 404 };
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response: body.response, expectedChallenge: ch.challenge, expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: true,
      credential: { id: row.cred_id, publicKey: isoBase64URL.toBuffer(row.public_key), counter: row.counter, transports: row.transports ? JSON.parse(row.transports) : undefined },
    });
  } catch { v = null; }
  if (!v || !v.verified) return { error: 'That passkey check didn’t go through. Try again.', status: 401 };
  await db.prepare('UPDATE org_passkeys SET counter=?, last_used=? WHERE cred_id=?').bind(v.authenticationInfo.newCounter, Date.now(), row.cred_id).run();
  return { account: row.account };
}
export async function orgDeletePasskey(db, account, credId) {
  const n = (await orgPasskeys(db, account)).length;
  await db.prepare('DELETE FROM org_passkeys WHERE account=? AND cred_id=?').bind(account, String(credId || '')).run();
  return n;
}

// ---------- organizer sessions (Clark tree) ----------
// Signing in with an organizer passkey gives the organizer page a session instead of the permanent organizer key.
// Idle for 14 days, or 30 days old, and it ends.
const ORG_IDLE = 14 * 864e5, ORG_MAX = 30 * 864e5;
async function sha(s) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
export async function newOrgSession(db) {
  const t = randomKey() + randomKey(), now = Date.now();
  await db.prepare('INSERT INTO org_sessions (token_hash,created_at,last_seen,revoked) VALUES (?,?,?,0)').bind(await sha(t), now, now).run();
  return t;
}
export async function orgSessionValid(db, token) {
  if (!token || token.length < 40 || token.length > 100) return false;
  try {
    const h = await sha(token);
    const r = await db.prepare('SELECT created_at, last_seen FROM org_sessions WHERE token_hash=? AND revoked=0').bind(h).first();
    const now = Date.now();
    if (!r || now - r.last_seen > ORG_IDLE || now - r.created_at > ORG_MAX) return false;
    if (now - r.last_seen > 3600e3) await db.prepare('UPDATE org_sessions SET last_seen=? WHERE token_hash=?').bind(now, h).run();
    return true;
  } catch { return false; }
}
export async function endOrgSession(db, token) { if (token) await db.prepare('UPDATE org_sessions SET revoked=1 WHERE token_hash=?').bind(await sha(token)).run(); }
export async function endAllOrgSessions(db) { await db.prepare('UPDATE org_sessions SET revoked=1 WHERE revoked=0').run(); }

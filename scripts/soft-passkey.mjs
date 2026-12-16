// A software passkey for tests: makes and uses real WebAuthn credentials (ES256, "none" attestation), the way a phone
// would after Face ID. Never used outside tests.
import { webcrypto as wc } from 'node:crypto';
const subtle = wc.subtle;
const b64u = (u8) => Buffer.from(u8).toString('base64url');
const fromB64u = (s) => new Uint8Array(Buffer.from(s, 'base64url'));
const sha = async (u8) => new Uint8Array(await subtle.digest('SHA-256', u8));
const cat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; };
const u32 = (n) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

// Minimal CBOR: maps, negative/positive ints, byte strings, text strings.
function cbor(v) {
  const head = (major, n) => n < 24 ? new Uint8Array([major << 5 | n]) : n < 256 ? new Uint8Array([major << 5 | 24, n]) : new Uint8Array([major << 5 | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (v instanceof Uint8Array) return cat(head(2, v.length), v);
  if (typeof v === 'string') { const t = new TextEncoder().encode(v); return cat(head(3, t.length), t); }
  if (v instanceof Map) return cat(head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)]));
  throw new Error('cbor: unsupported');
}
// Web Crypto gives r||s; WebAuthn wants DER.
function der(sig) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); if (b[0] & 0x80) b = cat(new Uint8Array([0]), b); return cat(new Uint8Array([2, b.length]), b); };
  const r = int(sig.slice(0, 32)), s = int(sig.slice(32));
  return cat(new Uint8Array([0x30, r.length + s.length]), r, s);
}

export class SoftPasskey {
  constructor(origin) { this.origin = origin; this.creds = []; this.uv = true; }
  get rpId() { return new URL(this.origin).hostname; }
  async create(opts) {
    const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await subtle.exportKey('jwk', kp.publicKey);
    const id = wc.getRandomValues(new Uint8Array(32));
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, fromB64u(jwk.x)], [-3, fromB64u(jwk.y)]]));
    const flags = 0x01 | (this.uv ? 0x04 : 0) | 0x08 | 0x10 | 0x40;   // present, verified, backup-eligible, backed up (synced), attested data
    const authData = cat(await sha(new TextEncoder().encode(opts.rp.id || this.rpId)), new Uint8Array([flags]), u32(0), new Uint8Array(16), new Uint8Array([0, 32]), id, cose);
    const clientData = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.create', challenge: opts.challenge, origin: this.origin, crossOrigin: false }));
    const cred = { id: b64u(id), key: kp.privateKey, userHandle: opts.user.id, rpId: opts.rp.id || this.rpId, count: 0 };
    this.creds.push(cred);
    return { id: cred.id, rawId: cred.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))), transports: ['internal', 'hybrid'] } };
  }
  // Uses the first credential the request allows (or any, for sign-in without a family).
  async get(opts, pick) {
    const allowed = (opts.allowCredentials || []).map((c) => c.id);
    const cred = pick || this.creds.find((c) => !allowed.length || allowed.includes(c.id));
    if (!cred) throw Object.assign(new Error('no passkey'), { name: 'NotAllowedError' });
    cred.count = 0;   // synced passkeys report 0
    const authData = cat(await sha(new TextEncoder().encode(opts.rpId || this.rpId)), new Uint8Array([0x01 | (this.uv ? 0x04 : 0) | 0x08 | 0x10]), u32(cred.count));
    const clientData = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: opts.challenge, origin: this.origin, crossOrigin: false }));
    const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cred.key, cat(authData, await sha(clientData))));
    return { id: cred.id, rawId: cred.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(der(sig)), userHandle: cred.userHandle } };
  }
}

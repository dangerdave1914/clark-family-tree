// OneClade passkeys, the phone side. Every function here must be started by a tap (phones allow one passkey prompt per tap).
//   BranchPasskey.supported()  -> true when this browser can save and use passkeys
//   BranchPasskey.inAppBrowser() -> true inside Facebook, Instagram and similar apps, where passkeys don't work
//   BranchPasskey.save()       -> saves a passkey for this phone's sign-in (family, or you personally)
//   BranchPasskey.signIn()     -> signs in with a saved passkey; no family code needed
//   BranchPasskey.confirm()    -> "confirm it's you": opens your private plans and Olive for 15 minutes
(function () {
  const b64uToBuf = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  const bufToB64u = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const IN_APP = /FBAN|FBAV|Instagram|GroupMe|Snapchat|Line\/|TikTok|; wv\)/i;

  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'That didn’t work. Try again.'); e.code = j.code; throw e; }
    return j;
  }
  function creationOptions(o) {
    if (PublicKeyCredential.parseCreationOptionsFromJSON) return PublicKeyCredential.parseCreationOptionsFromJSON(o);
    return { ...o, challenge: b64uToBuf(o.challenge), user: { ...o.user, id: b64uToBuf(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })) };
  }
  function requestOptions(o) {
    if (PublicKeyCredential.parseRequestOptionsFromJSON) return PublicKeyCredential.parseRequestOptionsFromJSON(o);
    return { ...o, challenge: b64uToBuf(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })) };
  }
  function toJSON(cred) {
    try { if (cred.toJSON) return cred.toJSON(); } catch (e) { /* older Safari: fall through */ }
    const r = cred.response, out = { id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type, authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {}, response: { clientDataJSON: bufToB64u(r.clientDataJSON) } };
    if (r.attestationObject) { out.response.attestationObject = bufToB64u(r.attestationObject); out.response.transports = r.getTransports ? r.getTransports() : []; }
    else { out.response.authenticatorData = bufToB64u(r.authenticatorData); out.response.signature = bufToB64u(r.signature); if (r.userHandle) out.response.userHandle = bufToB64u(r.userHandle); }
    return out;
  }
  // A dismissed prompt is not an error: say so plainly.
  function friendly(e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) { const x = new Error('The passkey prompt was closed. Tap the button to try again.'); x.code = 'cancelled'; return x; }
    if (e && e.name === 'InvalidStateError') { const x = new Error('This phone already has a passkey for you. You’re all set.'); x.code = 'exists'; return x; }
    return e;
  }

  window.BranchPasskey = {
    supported: () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext) && !IN_APP.test(navigator.userAgent),
    inAppBrowser: () => IN_APP.test(navigator.userAgent),
    whyNot() {
      if (IN_APP.test(navigator.userAgent)) return 'This page is open inside another app. Tap the menu and choose “Open in Safari” (iPhone) or “Open in Chrome” (Android), then try again.';
      return 'This browser can’t use passkeys. Use Safari on iPhone or Chrome on Android, and keep the phone updated.';
    },
    async save() {
      const { id, options } = await post('/api/passkey/register-options');
      let cred; try { cred = await navigator.credentials.create({ publicKey: creationOptions(options) }); } catch (e) { throw friendly(e); }
      return post('/api/passkey/register', { id, response: toJSON(cred) });
    },
    async signIn() {
      const { id, options } = await post('/api/passkey/login-options');
      let cred; try { cred = await navigator.credentials.get({ publicKey: requestOptions(options) }); } catch (e) { throw friendly(e); }
      return post('/api/passkey/login', { id, response: toJSON(cred) });
    },
    // Organizer passkeys: their own list, apart from relatives'. platform=true on oneclade.com.
    //   org.save(token, platform, label)  -> saves a passkey for organizer sign-in (signed in already)
    //   org.signIn(platform)              -> returns { token } for the organizer page
    org: {
      async save(token, platform, label) {
        const base = platform ? '/api/platform/passkey' : '/api/admin/org-passkey';
        const auth = async (path, body) => { const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body || {}), credentials: 'same-origin' });
          const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'That didn’t work. Try again.'); return j; };
        const { id, options } = await auth(base + '/register-options');
        let cred; try { cred = await navigator.credentials.create({ publicKey: creationOptions(options) }); } catch (e) { throw friendly(e); }
        return auth(base + '/register', { id, response: toJSON(cred), label });
      },
      async signIn(platform) {
        const base = platform ? '/api/platform/passkey' : '/api/org-passkey';
        const { id, options } = await post(base + '/login-options');
        let cred; try { cred = await navigator.credentials.get({ publicKey: requestOptions(options) }); } catch (e) { throw friendly(e); }
        return post(base + '/login', { id, response: toJSON(cred) });
      },
    },
    async confirm() {
      const { id, options } = await post('/api/passkey/check-options');
      let cred; try { cred = await navigator.credentials.get({ publicKey: requestOptions(options) }); } catch (e) { throw friendly(e); }
      return post('/api/passkey/check', { id, response: toJSON(cred) });
    },
  };
})();

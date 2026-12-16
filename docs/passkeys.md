# Passkeys in Branch

Carried over from the HBCU silo's device-key work (`hbcu-federate-data-silo-architecture`, `dtl-hbcu-sandbox/device-key` and `governance/access-control.md`), which was tested on real iPhones and Android phones in December 2026.

## What relatives get

- **The family code is typed once.** Right after the code works, the phone offers to save a passkey. From then on, Face ID, a fingerprint or the phone's PIN signs them in. There is no code to keep.
- **New phones.** Passkeys are saved with the person's Apple or Google passwords, so a new phone on the same account already has them. Branch's front page has a "Sign in with a passkey" button, and the passkey itself says which family it belongs to.
- **Switching between iPhone and Android.** The phone's passkey prompt offers "use a phone or tablet nearby": scanning the QR code with the old phone signs the new one in, and the new phone can then save its own passkey. If the old phone is gone, the family code and a personal link still get them back into the tree. Their estate stays locked until they use a passkey they already have (see below).

## What a passkey protects

A passkey saved while signed in as yourself (by your personal link) is bound to you. From then on these open only after a passkey check in the last 15 minutes:

- your private plans, and what's been set aside for you (`/api/private`)
- passing your heirlooms down (`/api/designations`, owner path)
- the way into Olive (`/api/olive/link`)

A personal link alone, even a fresh one from the organizer, no longer opens them, and it cannot add a new passkey for you. This puts the decided rule into effect: once a person's identity is verified on their node, the organizer is shut out of their estate. Before someone saves their first passkey, their personal link is still the key. Organizers should get relatives to save a passkey early.

A passkey saved with only the family code (no personal link) restores family membership on a new phone. It opens nobody's estate.

## How it's built

- `src/passkeys.js`: registration, sign-in and "confirm it's you", with `@simplewebauthn/server`. User verification is required and only public keys are stored.
- Each family's passkeys live in that family's own store (`migrations/0013_passkeys.sql`), not in the platform directory. The passkey's user handle is `<family id>.<person>`. On the platform, the front door reads it to route the sign-in, and that family's store checks the signature.
- `public/passkey.js`: the phone side. Every prompt starts from a tap, because phones allow only one passkey prompt per tap (a finding from the silo).
- A merge never moves passkeys: the duplicate's passkeys are deleted. Removing a person removes their passkeys. Undoing an import keeps anyone who has one.
- Tests: `scripts/passkey-test.mjs` (platform, software passkey: replay, tampering, look-alike site, no user verification, wrong family, organizer shut-out) and `scripts/smoke-test.mjs` (single family). `scripts/soft-passkey.mjs` is the test passkey.

## Important before launch

- **Passkeys belong to the web address.** A passkey saved on `branch.<account>.workers.dev` won't work on `getbranch.app`. Pick the final domain before real families save passkeys.
- **Single-family Clark deployment:** apply `migrations/0013_passkeys.sql` to the production D1 when this merges (prod has no migration tracking).

## Not built yet: the PRF vault (the silo's other half)

In the silo, the passkey's PRF secret wraps device keys, so a copied database is useless. The same thing could encrypt Vault documents and private plans on the phone. In the silo, losing the passkey only lost single-use credentials. Here it would lock an estate document forever, including after the owner dies. That is the moment the family needs it. So the PRF vault waits for a recovery design along the lines of the silo's `governance/key-recovery.md`: a Shamir split between the owner, family trustees and an Olive or attorney escrow, plus an "exceptional pathway" for a deceased owner's estate. It also means Olive can read only what the owner re-shares with the Olive team.

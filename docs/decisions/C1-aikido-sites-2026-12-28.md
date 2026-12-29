# Aikido audit, client site findings (FW-C-263)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-263), not here.

Daniel asked on 2026-12-28 for zero Aikido warnings. Five findings were in the client site work. Four are fixed in code here. The fifth needs a key the Owner holds, so it is written up below with a recommendation. None of them touch a Tier 0 path.

## Fixed in this change

| Aikido id | Finding | What changed |
|---|---|---|
| 1579651692 | A publish was not bound to the content that was approved | Writes through the guard are refused (`SITE_BUSY`) while a copy is being published. Once it is live it is hashed again. If it differs from the grant, the previous live copy is put back and the publish is refused as `SITE_GRANT_STALE`. |
| 1579651745 | A helper could propose another member's playground | A copy whose name marks it as someone else's playground is refused as `PROPOSE_NOT_YOURS`. A copy with no playground marker, made by the Owner on the machine, is proposed as before. |
| 1579651764 | A built fix could change files its proposal did not name | `checkChange` takes the proposal's file list. Every changed file must be one of them or match one as a glob, or nothing is pushed. |
| 1579651683 | The hosted site list showed every member's playground | `/v1/sites` on flowweb.app keeps only the viewer's own playground, matched by `personKey` of their sign-in email. The site page never used any other. |

Proof: `pnpm probe security/aikido-sites`. All four of its tests fail on main and pass with this change. The probes `sites/propose`, `sites/playground`, `sites/site-publish-guard`, `sites/site-routes`, `adapters/site-platform`, `hosted/site-client` and `hosted/site-only` pass. So do the daemon's site tests and `hosted/test/sites.test.mjs`.

**Unrelated finding.** `sites/publish-undo` and `sites/publish-live-edits` fail on main as well. Their approvals are dated 2026-12-01 and the guard reads the real clock, so every grant has expired.

## For the Owner: a signed approval

| Aikido id | Finding | Why a code change is not enough |
|---|---|---|
| 1579651667 | fwd takes the approval the caller sends | `fw_site_approve` checks the role, the second factor and the content in the hosted database, and the relay carries its answer to fwd. fwd then checks the same fields, but it cannot tell that answer from one written by anyone else who holds the CLI token. |

**Recommendation:** `fw_site_approve` signs each approval with an Ed25519 key kept in the hosted database's vault. fwd pins the public key in the policy's `approvals.remote` block and refuses an approval whose signature does not verify. The policy file is Tier 0, and the key is the Owner's to make, so this is one `pair` row for the Owner.

**Default if nothing is decided:** this stays open in Aikido. Forging an approval needs the CLI token, which already lets its holder run fwd, so it adds no new way in today.

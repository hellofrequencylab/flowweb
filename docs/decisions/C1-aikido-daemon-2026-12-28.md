# Aikido audit, daemon findings (FW-C-259)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-259), not here.

Daniel asked on 2026-12-28 for zero Aikido warnings. These six findings were in `packages/daemon`. None of them touch a Tier 0 path.

| Aikido id | Finding | What changed |
|---|---|---|
| 1579651674 | A pairing code never expired | `PAIR_CODE_TTL_MS` (15 min) is measured from when the code file was written. An older code is removed and refused. `fwd --pair` prints a fresh one. |
| 1579651684 | `/v1/pair` had no clock and no cap | Each request gets 10 s. At most 8 may wait at once, and past that the route answers 503 `unavailable`. A new `rate_limited` error code would change the API contract, so it uses the existing code. |
| 1579651763 | A broken chain was only logged | `engageKillSwitchForChain` engages the kill switch and writes its event in one transaction. `updated_by` is `system`, as schema.core.sql section 10 allows. Only the Owner releases it. |
| 1579651691 | Change-request output was read in full | The walk stops at 5,000 entries or 32 levels deep. A file's size is checked before its bytes are read. Reading stops once 40 changed files are held. |
| 1579651780 | The run diff was unbounded | `execArgv` takes `maxOutput`. The run diff is capped at 20 M characters, and git is stopped past that. |
| 1579651774 | Two fires could take one slot | Fires are decided one at a time. An admitted flow fire joins the in-flight set before the next decision is made. |

Proof: `pnpm probe security/aikido-daemon-limits`. All six of its tests fail on main and pass with this change. The admission change has no test of its own, because it needs a running daemon with two simultaneous fires. `flows/supervisor` and `flows/fire` cover admission and still pass.

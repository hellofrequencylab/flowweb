# C1: Aikido security scan, 2026-12-28

The Owner asked for every Aikido finding to be fixed. This note sorts the 67 FlowWeb findings and names the two that need a Tier 0 change, which an agent may not make (AGENTS.md rules 3 and 5).

## Fixed in this PR (not Tier 0)

| Finding | File | Fix |
|---|---|---|
| Cross-site scripting | `packages/web/src/flows/Today.tsx:92` | `open_url` is opened only when it is an `http(s)://` or `mailto:` link, so a `javascript:` or `data:` URL in an action never runs |
| SQL injection | `packages/daemon/src/pipeline/records.ts:163` | `endRun` refuses a `set` key that is not a plain column name before it goes into the SQL text |

## Needs the Owner (Tier 0)

1. **A ledger row for this PR.** Rule 5 wants one row id and rule 3 keeps `ledger/rows/` Owner-only. Default: a P2 `FW-C-254` "Aikido scan fixes" row, probe = the two guards above exist.
2. **`.github/workflows/ci.yml`: checkouts keep the job token** (Aikido "persist-credentials", line 110 and every other `actions/checkout`). No job in `ci.yml` runs `git push`, so `with: persist-credentials: false` on each checkout changes nothing a job does and stops a later step from reading the token out of `.git/config`. Default: add it.

## False positives (no change)

| Finding | Why it is not a hole |
|---|---|
| OS command injection ×3 (`fw-relay.mjs:256`, `sdk/process.ts:152`, `runtime/exec.ts:37`) | All three spawn with an argv array and no shell (`shell: false`), so arguments are never parsed by a shell |
| SQL injection, `spend.ts:61` | the interpolated column and expressions come from the fixed `GROUPS` table, keyed by a validated `by` |
| SQL injection, `ledger/src/fsm.ts:130` | keys are checked against `SETTABLE` before they reach the SQL |
| SQL injection in `probes/hosted/*.mjs` | Tier 0 probes run by CI against a scratch database |
| File inclusion ×54 | file paths built from the daemon's own `FW_HOME` and row ids, not from a web request |
| Timing attack, `overseer/index.ts:928` | `dial_hash` is a hash of the flow's settings, not a secret |
| Timing attack, `probes/adapters/_shopify-cli-stub.mjs` | test stub |
| Secret in `e2e/walking-skeleton.test.ts:28` | fake value for the test |

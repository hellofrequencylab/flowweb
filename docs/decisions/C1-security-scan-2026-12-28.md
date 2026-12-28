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

## Second pass: the Aikido AI code audit (45 findings)

The Owner asked for zero warnings. The audit's 45 FlowWeb findings are split into one row per area, each with its own probe, so each PR stays small enough to review. Two findings touch Tier 0 files and are listed under "Needs the Owner" below.

### FW-C-257: the hosted site

| Aikido | File | Fix |
|---|---|---|
| 1579651769 | `hosted/server/assistant.mjs` | `looksLikeSecret` (server and page copies) refuses a URL with `user:password@`, a URL with a token-like query value, and AWS `AKIA`/`ASIA` keys |
| 1579651703 | `hosted/server/writing-coach-model.mjs` | section ids must be short plain tokens, and every field sent (ids, format, source) is screened |
| 1579651719 | `hosted/server/console.mjs` | email addresses and phone numbers are hidden in Kevin's mirror context |
| 1579651690 | `hosted/server/ai-quota.mjs`, `api/v1.mjs` | 6 model calls a minute and 60 an hour per person, 120 a minute per instance. Residual: the counts are per server instance. A meter that every instance shares needs a hosted migration, so it is the Owner's call |
| 1579651775 | `api/plugin.mjs` | the event body is read up to 16 KB and no further |
| 1579651710 | `api/plugin.mjs` | an event field that the documented list does not name is refused before the database |

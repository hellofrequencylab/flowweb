# Aikido retest, daemon bounds (FW-C-265)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-265), not here.

Aikido retested FW-C-259 on 2026-12-29 and kept three findings open. None of the fixes touch a Tier 0 path.

| Aikido id | What was still open | What changed |
|---|---|---|
| 1579651674 | A pairing code was good for 15 minutes; the finding asks for 10 at most | `PAIR_CODE_TTL_MS` is 10 minutes. |
| 1579651691 | The agent's folder was never removed, folders did not count against the walk limit, and the sizes were never added up | Each request works in its own folder under `workRoot`, removed on every way out. Every entry counts against `MAX_WALK_ENTRIES`, folders included. A folder is read one entry at a time. The sizes add up against `MAX_WALK_BYTES` (64 MB) from lstat, before anything is read. |
| 1579651780 | The policy-stage `branchPatch` was unbounded | `branchPatch` takes a `maxOutput`, and the run passes `MAX_DIFF_CHARS`. A patch past it fails the run as a `policy` failure. |

Proof: `pnpm probe security/aikido-daemon-bounds`. All five of its tests fail on main and pass with this change.

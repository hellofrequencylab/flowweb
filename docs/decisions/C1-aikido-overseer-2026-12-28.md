# Aikido audit, Supervisor findings (FW-C-260)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-260), not here.

Daniel asked on 2026-12-28 for zero Aikido warnings. These five findings were in the Supervisor and team code. None of them touch a Tier 0 path.

| Aikido id | Finding | What changed |
|---|---|---|
| 1579651708 | An edited draft kept its old gate result | `editDraft` runs the gate again on a waiting or blocked draft, and the new result replaces the old one. The text that last passed counts as its source, so a number the gate already accepted stays accepted, and only numbers the edit added must be sourced. The context is read from disk, with no fetch. |
| 1579651712 | Approval skipped the owner hold | `handOff` checks the owner hold right after the kill switch and pause, before the engine or the dial, approved or not. |
| 1579651724 | An unassigned flow was never held | `flowOwnerHolds` takes every flow key. Once any flow has an owner, a flow with none is held. With no assignments at all the rule stays off, as before. |
| 1579651700 | Two rewrites could double-spend | One rewrite per flow runs at a time. A second one gets CONFLICT `busy`. |
| 1579651786 | The model vouched for its own numbers | The cycle's gate no longer reads `payload`, `event` or `source_text` from the model's `drafts.json`. Numbers must be on the facts sheet. Hunt drafts are still gated from fwd's screened leads. |

**Trade-off to know about.** Under 1579651786, a draft whose number came only from what the model claimed now lands `gate_blocked`. The Owner can edit it (which re-runs the gate) or put the fact on the facts sheet.

Proof: `pnpm probe security/aikido-overseer`. All three of its tests fail on main and pass with this change.

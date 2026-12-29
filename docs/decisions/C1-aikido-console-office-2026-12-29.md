# Aikido retest, the office in the console (FW-C-271)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-271), not here.

Aikido retested the console on 2026-12-29 and kept 1579651719 open.

| Aikido id | What changed |
|---|---|
| 1579651719 | The office context (seats, holders, to-do names) and the page text in view now go through `hideSecrets` and `hideContacts`, like the flow context already did. |

What stays: ordinary business words (a to-do's name, a department) still reach the model, because answering questions about the business is what the console is for. Only someone who can see the business, signed in, can ask, and the Owner turned the console on. Keeping all business text away from the model would mean the console could not answer at all, so that remainder is a product decision for the Owner, not a filter.

Proof: `pnpm probe security/aikido-console-office`. It fails on main (an email in an office to-do reaches the model) and passes with this change.

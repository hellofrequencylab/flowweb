# Aikido retest, a floor under reported usage (FW-C-272)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-272), not here.

Aikido retested the adapters on 2026-12-29 and kept 1579651668 open.

| Aikido id | What changed |
|---|---|
| 1579651668 | The engine counts the characters it sees in each direction and turns them into a token floor (four characters a token). The caps check and the final cost use whichever is larger: what the vendor said, or the floor. |

Why four characters: it is the usual rough rate for English text and code. The floor is deliberately low, so an honest vendor's own figure is always the larger one and nothing changes for it. It only bites when a vendor reports much less than it plainly wrote.

What stays: text a vendor processes and never shows FlowWeb (hidden reasoning, cached context) cannot be counted from outside. The dollar and token caps still bound everything that is shown.

Proof: `pnpm probe security/aikido-adapters-floor`. It fails on main (a run that wrote 5 MB and reported 10 tokens completes) and passes with this change.

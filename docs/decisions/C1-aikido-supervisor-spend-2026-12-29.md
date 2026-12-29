# Aikido retest, Supervisor spend cap (FW-C-266)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-266), not here.

Aikido retested FW-C-259 on 2026-12-29 and kept 1579651774 open. Fires were already decided one at a time, but a flow's spend is counted only once a run ends. With a WIP limit above one, every fire admitted beside a running one saw the same unspent cap, so several runs could start under one remaining budget.

| Aikido id | What changed |
|---|---|
| 1579651774 | In `decide`, after the WIP check: when the flow has a run in flight and a dollar or turn cap, the next fire is held on the `budget` gate until that run's spend is counted. A flow with no cap keeps using its WIP limit as before. |

The cost: a capped flow runs one at a time. That is the price of knowing what it has spent. A per-run reservation would let capped flows run side by side again, but it needs a field the spec does not have.

Proof: `pnpm probe security/aikido-supervisor-spend`. The two hold tests fail on main and pass with this change; the third is the control (a capped flow with nothing running still starts).

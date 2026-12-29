# Aikido retest, the owner rule with no assignments (FW-C-268)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-268), not here.

Aikido retested FW-C-260 on 2026-12-29 and kept 1579651724 open. FW-C-260 held an unassigned flow once any flow had an owner, but an install with no assignments at all still ran every flow with nobody responsible. Daniel chose to build the rule (card, 2026-12-29 02:56Z).

| Aikido id | What changed |
|---|---|
| 1579651724 | With no assignments, the Owner's own seat (the CEO on the main team) is the responsible member for every flow. Turning that seat off holds every flow, approved items included. Once any flow has an owner, an unassigned flow is held, as before. The daemon's weekly review and host-moments checks now pass the flow they ask about, so they meet the same rule. |

Why not hold every unassigned flow outright: that would stop a new install until the Owner assigned each flow, and FW-C-260's probe pins that an install with no assignments and the CEO seat on is not held. Naming the CEO seat as the default keeps a responsible member on every flow without that cost.

Proof: `pnpm probe security/aikido-flow-owner`. Both tests fail on main and pass with this change. `security/aikido-overseer` (FW-C-260) still passes.

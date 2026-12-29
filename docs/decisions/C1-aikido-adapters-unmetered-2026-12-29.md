# Aikido retest, unmetered runs (FW-C-267)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-267), not here.

Aikido retested FW-C-262 on 2026-12-29 and kept 1579651668 open. FW-C-262 made a run that reports its usage only at the end trip the caps. A run whose vendor reports no usage at all still finished `completed` under a dollar or token cap, because nothing it spent could be checked.

| Aikido id | What changed |
|---|---|
| 1579651668 | `engine.ts` counts turns that arrive without usage. A run under a cap that took turns, whose final result carries neither usage nor dollars, and which had an unmetered turn (or never counted anything) ends `budget_exceeded` with failure `budget`. A vendor that reports usage only in its final result (Codex) is unaffected. The fake vendor gains a `silent_usage` scenario to prove it. |

Proof: `pnpm probe security/aikido-adapters-unmetered`. Its capped silent run fails on main (the scenario does not exist there, so the run is refused) and ends `budget_exceeded` with this change. The control, a run that reports usage, completes on both.

# Aikido, the kill switch stops running work (FW-C-273)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-273), not here.

| Aikido id | What changed |
|---|---|
| 1579651767 | `packages/daemon/src/kill-halt.ts`: an engaged kill switch aborts every run the RunHost holds, every flow cycle's controller and every office adapter run. fwd halts at once when it engages the switch itself (a chain that fails verification), and a watcher reads the setting every two seconds for any other engage. Each halt writes `system.kill_switch_engaged` with `runs_halted`. |

No Tier 0 file changed. The schema's cascade trigger already marks runs and leases; this is the daemon half that stops the processes.

Proof: `pnpm probe security/aikido-kill-halt`. It fails on main (there is no halt) and passes with this change.

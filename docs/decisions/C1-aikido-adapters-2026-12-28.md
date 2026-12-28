# Aikido audit, adapter findings (FW-C-262)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-262), not here.

Daniel asked on 2026-12-28 for zero Aikido warnings. Ten findings were in the vendor adapters. Five are fixed in code here. The other five need the run to be isolated by the operating system, which is a design choice for the Owner, so they are written up below with a recommendation. None of them touch a Tier 0 path.

## Fixed in this change

| Aikido id | Finding | What changed |
|---|---|---|
| 1579651668 | Vendor telemetry could get past the token and dollar caps | The final usage is the larger of what the turns added up to and what the vendor reported, field by field. The dollar figure is the larger of the reported and the estimated. The caps are checked once more on that total, so a run that only reports at the end still ends `budget_exceeded`. |
| 1579651738 | Codex loaded MCP servers from its config | Every Codex argv, fresh or resumed, passes `--config mcp_servers={}`. That holds even when the installed CLI has no `--ignore-user-config`. |
| 1579651709 | Short credentials were never redacted | A credential shorter than eight characters is redacted as a whole token, where no letter or digit touches either side. Longer ones are still replaced anywhere. |
| 1579651686 | An instruction file could be a link out of the worktree | The file must be a plain file, and its real path must sit inside the worktree's real path. A link is refused as `instruction_hash_mismatch`. |
| 1579651750 | Instruction files came before the platform's rules | The Rules come first. Each instruction file follows as `## Repository guidance (<path>, data)`, and a rule line says it cannot widen the scope or lift a forbidden path. |

Proof: `pnpm probe security/aikido-adapters`. All four of its tests fail on main and pass with this change. `packages/adapters/test` passes (143), and so do the probes `c0/fake-adapter`, `c0/adapter-contract` and `adapters/fake-vendor`. The fake adapter gains a `late_usage` scenario for the first finding.

## For the Owner: isolation the code cannot give

| Aikido id | Finding | Why a code change is not enough |
|---|---|---|
| 1579651714 | An empty egress allowlist is not enforced | `network_policy: deny_all` is passed to the vendor, but nothing in the process stops a child from opening a socket. |
| 1579651722 | Codex keeps a persistent `CODEX_HOME` | Its auth lives there, so a run can read or change what the next run sees. |
| 1579651689 | Office runs share the host | Office work runs under the daemon's user, with its files and its network. |
| 1579651758 | Hunt runs reach the open web | Hunts need the web, so they need a filtered route out rather than none. |
| 1579651737 | Probes run outside the sandbox | A probe runs the branch's own code with the daemon's rights. |

**Recommendation:** one row for an OS sandbox around every vendor child and every probe. On macOS that is `sandbox-exec` with a profile that denies network except a local proxy and limits writes to the worktree. On Linux it is `bwrap` with a fresh network namespace. Hunt runs get a proxy that allows only the hosts their flow names. Each run gets a throwaway `CODEX_HOME` with only the auth file copied in.

**Default if nothing is decided:** these five stay open in Aikido. Each one needs a vendor run on a branch with hostile code before it can be used, and FlowWeb runs only the Owner's own repositories today.

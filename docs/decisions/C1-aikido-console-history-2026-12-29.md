# Aikido retest, console history (FW-C-269)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-269), not here.

Aikido retested FW-C-258 on 2026-12-29 and kept 1579651772 open. FW-C-258 kept the console conversation for one login and one business, and cleared it when the Owner pressed Sign out. A login can end in other ways, and then the last person's conversation stayed in the tab.

| Aikido id | What changed |
|---|---|
| 1579651772 | `hosted/auth.ts` clears what the console and the setup assistant kept for the tab whenever the session ends or changes hands: a sign-out here, a sign-out in another tab (seen at the next renewal), a session the server will not renew, and another login signing in on this tab. Switching business keeps each business's own conversation, as FW-C-258's probe requires, and the console now hears the switch (`onAccountChange`) so an open console shows the new business's conversation at once. A local (paired) browser's Sign out clears it too (`api.signOut`). |

Proof: `pnpm probe security/aikido-console-history`. All five checks fail on main and pass with this change. `security/aikido-web-client` (FW-C-258) still passes.

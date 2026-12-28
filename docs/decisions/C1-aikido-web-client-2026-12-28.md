# C1: Aikido AI code audit, 2026-12-28: the web app (FW-C-258)

Part of the second Aikido pass. The Owner asked for zero warnings, and the audit's 45 FlowWeb findings are split into one row per area, each with its own probe and PR. Status lives in the ledger (FW-C-258), not here.

## Fixed

| Aikido | File | Fix |
|---|---|---|
| 1579651680, 1579651694 | `shell/router.tsx`, `home/firstRun.tsx`, `console/console-model.ts` | a malformed escape in an address matches nothing instead of throwing out of render |
| 1579651752 | `hosted/auth.ts` | a landed sign-in link for a different login is refused, and the session signed in here is kept |
| 1579651781 | `hosted/auth.ts` | one sentence covers a wrong password and an unconfirmed email |
| 1579651772 | `console/console-model.ts`, `hosted/auth.ts` | the console conversation is stored with its login and business, and sign-out clears it |
| 1579651742 | `console/Console.tsx` | each proposal card shows the method, path and body it sends |

## Needs the Owner: login CSRF (the rest of 1579651752)

A signed-out person who opens an attacker's sign-in link still lands in the attacker's login. Refusing every link this tab did not ask for would close that, but it would also refuse a link opened on a second device. It would break `probes/ui/sign-in-methods`, which expects a link opened in a fresh tab to sign in. Options: (a) leave it as is; (b) show "Sign in as name@example.com?" with a button before keeping the session (default); (c) refuse links this browser did not ask for.

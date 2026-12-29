# Aikido audit, flows findings (FW-C-261)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-261), not here.

Daniel asked on 2026-12-28 for zero Aikido warnings. These three findings were in the outreach flows. None of them touch a Tier 0 path.

| Aikido id | Finding | What changed |
|---|---|---|
| 1579651728 | A calendar fetch could be rebound to a private address | The default fetch goes through `node:http(s)`. Its socket lookup checks each address as it connects, so the connection uses the address that was checked. TLS still verifies the host name. A caller that passes its own fetch keeps its own behaviour, as before. |
| 1579651768 | A full country name was dropped | `countryCode` maps a restricted place named in full to its code. That covers each EU, EEA, UK and Canadian name in English and in its own language, plus UK nations and Canadian provinces. Any other name stays null, as before. |
| 1579651760 | The sender read one flow's list | `senders/email.mjs` reads the sending flow, the shared flow (`neighborhood-activation`) and a copy's base flow, as fwd's `doNotContactList` does. |

Proof: `pnpm probe security/aikido-flows`. All three of its tests fail on main and pass with this change.

**Unrelated finding.** `flows/hunts`, `flows/hunt-reach` and `flows/idle-hunts` fail on main as well. Their fake hunt events are dated in the past, so every lead counts as `past`.

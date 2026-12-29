# Aikido retest, funnel event fields (FW-C-270)

Status lives in the ledger (`ledger/backlog/CORE-BACKLOG.json`, row FW-C-270), not here.

Aikido retested the funnel event route on 2026-12-29 and kept 1579651710 open.

| Aikido id | What changed |
|---|---|
| 1579651710 | `api/plugin.mjs` tests for an unknown field with `Object.hasOwn`, so `__proto__`, `constructor` and other inherited names are refused. Every documented value must be a plain string, number or boolean. |

Why the raw body still goes to the database: `fw_plugin_ingest` checks the HMAC signature over the exact bytes Frequency signed, so re-serialising the parsed fields would break every signature. Instead the raw body is refused unless it holds only what was checked. A repeated key is safe because JavaScript and Postgres both keep the last one, which is the one checked.

Proof: `pnpm probe security/aikido-plugin-fields`. It fails on main (`__proto__` gets through) and passes with this change.

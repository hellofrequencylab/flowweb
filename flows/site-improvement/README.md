# Frequency site improvement

Every morning this flow reads where people get stuck on Frequency and ranks the sticking points.

1. **Sense** (FW-C-219). fwd asks Frequency for its first-party funnel numbers (signed POST to
   `/api/webhooks/flowweb-site-health`, the outcomes secret) and reads the last day's production errors
   with the Vercel CLI (`crd_vercellogs`, a read-only Vercel token). Either source can be missing; the
   pull records which one failed and never reads an outage as zero.
2. **Find** (FW-C-219). Deterministic ranking: errors (public pages weigh double), Space builder steps
   people abandon, daily numbers that fell against the 28-day baseline, and broken tracking. One stable
   id per finding, so a finding is proposed once; a declined one stays quiet for 30 days.
3. **Diagnose and propose** (FW-C-220). When the flow is on and its 6:30 AM fire is admitted, its AI reads
   the top open findings (config `propose.per_day`) against a read-only checkout of the site's main branch
   and writes one fix proposal each: cause, change, files, and the number that should move. Below confirmed
   Autopilot a proposal waits for the Owner's approve or decline; a decline quiets the finding for 30 days.
   Diagnose one by hand: `POST /v1/flows/site-improvement/findings/<id>/diagnose`.
4. **Change** (FW-C-221). An approved proposal becomes a draft pull request on frequency-web. Nothing
   merges without the Owner's approval on GitHub.
5. **Learn** (FW-C-221). A week after a fix merges, the flow checks whether its number moved.

Files live under `$FW_HOME/flows/site-improvement/`: `readings/<date>.json`, `findings.json`, `pull.json`.
To read errors, store a Vercel token with read access as credential `crd_vercellogs` and make sure the
`vercel` CLI is on fwd's PATH (or set `FW_VERCEL_CLI_BIN`).

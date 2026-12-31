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
4. **Change** (FW-C-221). An approved proposal (yours, or the flow's at confirmed Autopilot) is built on a
   `flowweb/site-fix-*` branch, checked by code (no CI, migration, env, dependency or agent-instruction
   file, no secret, at most 400 lines), pushed, and opened as a DRAFT pull request on frequency-web with
   the `gh` CLI. FlowWeb never merges: review it and its Vercel preview, then approve and merge on GitHub.
   Up to `propose.builds_per_day` a day; build one now with `POST .../proposals/<id>/build`.
5. **Learn** (FW-C-221). Each day the flow asks GitHub what became of its pull requests. Seven days after one
   merges it compares the finding's numbers with the proposal's and writes improved, no change or worse into
   the proposal and `learnings.jsonl`.

6. **Watch** (FW-C-275). Every hour (config `watch.every_minutes`) fwd fetches the key pages in `watch.pages`
   and counts the last hour's production errors with the same Vercel read. A page that fails two checks in a row,
   or an hour with at least `min_errors` errors and `spike_ratio` times the usual hour, opens one alert. The alert
   seat (`watch.alert_seat`, the Site watcher in Frequency's office) gets a to-do that runs, and the alert shows
   on `GET /v1/flows/site-improvement` and in every office briefing until a healthy check closes it. Unreadable
   logs count as unknown, never zero. Check now: `POST /v1/flows/site-improvement/watch`.
   The site's Vercel bot check stops plain page fetches, so the page checks send `watch.pass.header`
   (`x-flowweb-watch`) with the secret in `watch.pass.credential` (`crd_sitewatch`). The frequency-web firewall
   has a bypass rule for that header and value. Without the credential the checks still run, `pass` reads
   `missing`, and a challenged page says "stopped by the site's own bot check" (FW-C-292).

7. **Security** (FW-C-276). Every `security.every_hours` fwd reads Aikido (with `crd_aikido`) and, for each repo
   in `security.repos`, its open Dependabot and code scanning alerts with `gh api`, into one list ranked critical
   first (`GET /v1/security/reading`, and the office briefing). A critical or high finding it has not seen before
   gives the Security officer a to-do that runs. It never dismisses or changes an alert. Read now:
   `POST /v1/security/read`. Files: `$FW_HOME/security/reading.json` and `known.json`. GitHub shows these
   alerts only to the repos' admins, so `security.gh_user` names the signed-in gh account to read them as
   (FW-C-280); fwd asks `gh auth token --user <it>` and the Mac's active gh account stays as it is.

8. **Support** (FW-C-277). Frequency's site-health answer carries a support signal (frequency-web LIVE-4988):
   open tickets by type, the pages bug reports come from, and the newest tickets as number, type, priority and
   page. No member text leaves Frequency. Each bug page becomes a `support` finding with its ticket numbers, and a
   new bug, high or urgent ticket gives `support.alert_seat` (the Support lead) a to-do naming it. Open the
   ticket in Frequency's admin console to read it.

9. **Second review** (FW-C-278). When a fix opens a pull request, the vendor that did not build it (Claude
   for Codex's change and the other way round, or `review.adapter`) reads the proposal, the diff and the
   branch, and writes concur or object. fwd posts that as one comment on the pull request and stores it on
   the proposal; an objection gives `review.alert_seat` (the Fixer) a to-do. It is advice only: FlowWeb never
   approves or merges. A review that failed (the reviewer did not finish or the comment could not be posted) is tried again the next day, or now with `POST /v1/flows/site-improvement/proposals/{id}/review`.

Files live under `$FW_HOME/flows/site-improvement/`: `readings/<date>.json`, `findings.json`, `pull.json`, and `watch/history.jsonl` + `watch/alerts.json`.
Building needs `git` and `gh` signed in to GitHub on fwd's machine (or `FW_GH_BIN`).
To read errors, store a Vercel token with read access as credential `crd_vercellogs` and make sure the
`vercel` CLI is on fwd's PATH (or set `FW_VERCEL_CLI_BIN`).

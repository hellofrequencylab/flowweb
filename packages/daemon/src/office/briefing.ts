// FW-C-233: what a seat's agent is shown when it does a to-do: the business as fwd sees it this morning. Every
// seat gets the same facts, read from this machine only (nothing is fetched): each flow and where it stands, AI
// spend from the ledger and the token meter, where people get stuck on the site (the site-improvement flow's
// findings), the seat's open to-dos, and, for a daily duty, the Owner's notes for it (a list of subscriptions,
// say). The duty's wording tells the seat which part is its job. It is data, written to briefing.json beside
// task.json, and each part is read on its own: a part that cannot be read says so instead of failing the run.
import type { Reader } from '@fw/eventlog';
import { siteImprovementView } from '../flows/site-improvement.ts';
import { machineBriefing } from '../machine/watch.ts';
import { supervisorView } from '../overseer/index.ts';
import { meterView } from '../overseer/meter.ts';
import { readReading } from '../security/watch.ts';
import { spendRollup } from '../spend.ts';
import { readDuties } from './duties.ts';
import { goalBriefing } from './goals.ts';
import { jobBriefing } from './jobs.ts';
import { rollupBriefing } from './rollup.ts';
import { type OfficeTask, readTasks } from './tasks.ts';

const DAY = 86_400_000;

function part<T>(read: () => T): T | { unavailable: string } {
  try {
    return read();
  } catch (e) {
    return { unavailable: e instanceof Error ? e.message : String(e) };
  }
}

export function briefing(
  d: { reader: Reader; repoRoot: string; fwHome: string },
  task: OfficeTask,
  now: Date = new Date(),
): Record<string, unknown> {
  const since = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const duty = readDuties(d.reader)[task.team]?.[task.role];
  return {
    as_of: now.toISOString(),
    duty:
      duty && duty.last_task === task.id
        ? { name: duty.name, time: duty.time, owner_notes: duty.notes }
        : null,
    flows: part(() =>
      supervisorView(d)
        .flows.filter((f) => !f.archived)
        .map((f) => ({
          key: f.key,
          name: f.name,
          on: f.enabled,
          dial: f.dial,
          state: f.state,
          why: f.reason,
          waiting_on_owner: f.open_asks,
          budget: f.budget,
          schedule: f.schedule ? { time: f.schedule.time, days: f.schedule.days } : null,
        })),
    ),
    ai_spend: part(() => ({
      note: 'Recorded by FlowWeb on this machine (runs, rewrites, office to-dos). Plan sign-ins report no cost, so a flat monthly plan shows here as tokens with little or no dollars; its price is in the owner notes.',
      last_7_days_by_vendor: spendRollup(d.reader, { by: 'vendor', from: since(7) }),
      last_30_days_by_vendor: spendRollup(d.reader, { by: 'vendor', from: since(30) }),
      last_14_days_by_day: spendRollup(d.reader, { by: 'day', from: since(14) }),
      flow_turns_last_30_days: (() => {
        const m = meterView(d.fwHome, { flow: null, days: 30, now });
        return {
          turns: m.turns,
          tokens: m.tokens,
          usd: m.usd,
          outcomes: m.outcomes,
          per_outcome: m.per_outcome,
        };
      })(),
    })),
    site_sticking_points: part(() => {
      const v = siteImprovementView(d.repoRoot, d.fwHome);
      if (!v) return null;
      const findings = Array.isArray(v.findings) ? v.findings.slice(0, 10) : [];
      return {
        site: v.site,
        day: v.day,
        last_pull: v.last_pull,
        findings,
        watch: v.watch ?? null,
        support: v.support ?? null,
      };
    }),
    // FW-C-276: the Security officer's last read of Aikido, Dependabot and code scanning, critical first.
    security_findings: part(() => {
      const r = readReading(d.fwHome);
      return r ? { at: r.at, counts: r.counts, sources: r.sources, top: r.findings.slice(0, 15) } : null;
    }),
    // FW-C-287: the server FlowWeb runs on, for the seats of the team that looks after it and no one else.
    ...(() => {
      try {
        return machineBriefing(d.fwHome, task.team) ?? {};
      } catch (e) {
        return { machine: { unavailable: e instanceof Error ? e.message : String(e) } };
      }
    })(),
    my_open_to_dos: part(() =>
      readTasks(d.reader)
        .filter((t) => t.team === task.team && t.role === task.role && !t.done && t.id !== task.id)
        .slice(0, 20)
        .map((t) => ({ name: t.name, due: t.due })),
    ),
    // FW-C-235: a chief's department report reads its people's results; the CEO's brief reads the chiefs' reports.
    ...(() => {
      try {
        // FW-C-236: a part of work the CEO handed out reads the direction; the CEO's review reads every part.
        // FW-C-239: a goal's pass reads the goal, the Owner's verdicts and its last proposal.
        return {
          ...(rollupBriefing(d, task, now) ?? {}),
          ...(jobBriefing(d.reader, task) ?? {}),
          ...(goalBriefing(d.reader, task) ?? {}),
        };
      } catch (e) {
        return { reports_unavailable: e instanceof Error ? e.message : String(e) };
      }
    })(),
  };
}

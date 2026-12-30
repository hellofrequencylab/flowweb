// FW-C-288: a hard daily limit on a team's office runs. A to-do's run is already capped (20 turns, 15 minutes),
// but nothing capped how many run in a day, so a watch that kept raising alerts, or a duty set wrongly, could
// spend without end. The Owner writes $FW_HOME/office/limits.json:
//   { "teams": { "<team>": { "runs_per_day": 3, "usd_per_day": 0.5 } } }
// and fwd counts each of that team's runs on the machine's local day. A run past either limit does not start:
// the to-do says so in words and one system.health_degraded event is recorded. A team with no entry is not
// limited, exactly as before. The count lives in $FW_HOME/office/limits-state.json. A limits file that cannot be
// read stops every team's runs until it is fixed, because a broken gate is a closed gate.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Reader, Writer } from '@fw/eventlog';
import { writeJsonAtomic } from '../flows/neighborhood-admin.ts';
import { localNow } from './duties.ts';

export interface TeamLimit {
  runs_per_day: number | null;
  usd_per_day: number | null;
}

interface State {
  day: string;
  /** Each team's runs today, as the spend keys they record under. */
  teams: Record<string, string[]>;
}

const limitsPath = (fwHome: string) => join(fwHome, 'office', 'limits.json');
const statePath = (fwHome: string) => join(fwHome, 'office', 'limits-state.json');

/** The team's limit, null when it has none, or 'broken' when the file is there but cannot be read. */
export function teamLimit(fwHome: string, team: string): TeamLimit | null | 'broken' {
  const p = limitsPath(fwHome);
  if (!existsSync(p)) return null;
  try {
    const teams = (JSON.parse(readFileSync(p, 'utf8')) as { teams?: unknown }).teams;
    if (!teams || typeof teams !== 'object' || Array.isArray(teams)) return 'broken';
    if (!Object.hasOwn(teams, team)) return null;
    const t = (teams as Record<string, unknown>)[team];
    if (!t || typeof t !== 'object' || Array.isArray(t)) return 'broken';
    const { runs_per_day: runs, usd_per_day: usd } = t as Record<string, unknown>;
    const okRuns = runs === undefined || (typeof runs === 'number' && Number.isInteger(runs) && runs >= 0);
    const okUsd = usd === undefined || (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0);
    if (!okRuns || !okUsd || (runs === undefined && usd === undefined)) return 'broken';
    return { runs_per_day: (runs as number) ?? null, usd_per_day: (usd as number) ?? null };
  } catch {
    return 'broken';
  }
}

function readState(fwHome: string, day: string): State {
  try {
    const s = JSON.parse(readFileSync(statePath(fwHome), 'utf8')) as State;
    if (s && s.day === day && s.teams && typeof s.teams === 'object') return s;
  } catch {
    /* no count yet today */
  }
  return { day, teams: {} };
}

/** What the team has used today: its runs, and the dollars those runs recorded. */
export function usedToday(r: Reader, fwHome: string, team: string, now: Date): { runs: number; usd: number } {
  const keys = (readState(fwHome, localNow(now).day).teams[team] ?? []).filter((k) => typeof k === 'string');
  if (!keys.length) return { runs: 0, usd: 0 };
  const usd = r.get<{ usd: number | null }>(
    `SELECT SUM(usd) AS usd FROM spend_entries WHERE idempotency_key IN (${keys.map(() => '?').join(',')})`,
    keys,
  )?.usd;
  return { runs: keys.length, usd: Number(usd ?? 0) };
}

/**
 * Asked once as a run is about to start. Answers null and counts the run when it may go, or the reason it may
 * not, in words. `key` is the run's spend key (office_task:<id>:<stamp>), so its cost counts toward today.
 */
export function takeRun(
  w: Writer,
  fwHome: string,
  team: string,
  key: string,
  now: Date = new Date(),
): string | null {
  const limit = teamLimit(fwHome, team);
  if (limit === null) return null;
  let why: string | null = null;
  if (limit === 'broken') why = 'The office limits file cannot be read, so nothing ran until it is fixed.';
  else {
    const used = usedToday(w, fwHome, team, now);
    if (limit.runs_per_day !== null && used.runs >= limit.runs_per_day)
      why = `This team's limit of ${limit.runs_per_day} runs a day is reached, so this did not run.`;
    else if (limit.usd_per_day !== null && used.usd >= limit.usd_per_day)
      why = `This team's limit of $${limit.usd_per_day.toFixed(2)} a day is reached ($${used.usd.toFixed(2)} spent), so this did not run.`;
  }
  if (why) {
    try {
      w.appendEvent({
        type: 'system.health_degraded',
        actor_kind: 'system',
        actor_id: 'fw.office_limit',
        payload: { component: 'office_limit', team, detail: why },
      });
    } catch {
      /* the store is closing: the to-do still says why */
    }
    return why;
  }
  const state = readState(fwHome, localNow(now).day);
  state.teams[team] = [...(state.teams[team] ?? []), key];
  writeJsonAtomic(statePath(fwHome), state);
  return null;
}

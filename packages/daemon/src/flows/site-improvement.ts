// FW-C-219: the daily site-improvement flow's first half: sense and find. Once a day fwd reads where people
// get stuck on a site and ranks the sticking points, so the next step (FW-C-220) can diagnose the top ones
// and propose a fix. Two sources, each optional and each failing loudly on its own:
//   - the site's own analytics: a signed POST to Frequency's /api/webhooks/flowweb-site-health (LIVE-3220),
//     with the same secret and signature as the outcomes pull. Counts and code-authored sentences only.
//   - production errors: the Vercel CLI (`vercel logs ... --query level:error --json`) with a read token
//     behind its own credential handle. Messages are untrusted text: they are clipped, stripped of ids and
//     numbers to group them, and only ever stored as data.
// The ranking is deterministic code, never a prompt. A finding keeps one stable id across days, so it is
// proposed once, and a finding the Owner declined is not raised again for `quiet_days`.
// Files: $FW_HOME/flows/site-improvement/{readings/<date>.json, findings.json, pull.json}.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Writer } from '@fw/eventlog';
import { CredentialError, resolveCredential } from '../creds/index.ts';
import { changeTask } from '../office/tasks.ts';
import { execArgv } from '../runtime/exec.ts';
import { writeJsonAtomic } from './neighborhood-admin.ts';
import { sign } from './outcomes.ts';
import { watchView } from './site-watch.ts';

export const FLOW_KEY = 'site-improvement';
const DAY = 86_400_000;
const MAX_MESSAGE = 300;
const MAX_LOG_LINES = 5_000;

export interface SiteImprovementConfig {
  version: number;
  site: { name: string; url: string; repo: string };
  sources: {
    analytics?: { path: string; credential: string; days: number };
    errors?: { cli: 'vercel'; project: string; scope: string; credential: string; since: string };
  };
  find: {
    min_step_visits: number;
    step_drop: number;
    metric_drop: number;
    min_metric_baseline: number;
    min_error_hits: number;
    max_findings: number;
    quiet_days: number;
  };
  pull_hour: number;
  /** FW-C-277: who gets a to-do when members file a new bug report or an urgent ticket. */
  support?: { alert_seat?: { team: string; role: string } | null };
  /** FW-C-278: the second review of each fix: which vendor (default: the one that did not build it) and who hears an objection. */
  review?: { adapter?: string | null; alert_seat?: { team: string; role: string } | null };
  /** FW-C-275: the Site watcher's hourly check (site-watch.ts reads it). */
  watch?: Record<string, unknown>;
  /** FW-C-220: sticking points diagnosed a day (at most 5); FW-C-221: approved fixes built a day (at most 3). */
  propose?: { per_day: number; builds_per_day?: number };
}

export type FindingKind = 'error' | 'funnel_step' | 'metric_drop' | 'tracking' | 'friction' | 'support';
export type FindingState = 'open' | 'proposed' | 'declined' | 'fixed';

export interface Finding {
  id: string;
  kind: FindingKind;
  title: string;
  /** Where on the site: a route, a builder step, or a metric name. */
  where: string;
  /** Numbers and code-authored sentences. An error's sample message is untrusted site text. */
  evidence: Record<string, unknown>;
  score: number;
  first_seen: string;
  last_seen: string;
  days_seen: number;
  state: FindingState;
  state_at?: string;
}

export interface SourceStatus {
  ok: boolean;
  at: string;
  error?: string;
  skipped?: string;
}

export interface ErrorCluster {
  key: string;
  message: string;
  routes: string[];
  hits: number;
}

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
export const flowDir = (fwHome: string) => join(fwHome, 'flows', FLOW_KEY);
const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** The repo's config, with the Owner's $FW_HOME copy winning when it exists. Null when neither does. */
export function loadConfig(repoRoot: string, fwHome: string): SiteImprovementConfig | null {
  for (const p of [join(flowDir(fwHome), 'config.json'), join(repoRoot, 'flows', FLOW_KEY, 'config.json')]) {
    if (!existsSync(p)) continue;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as SiteImprovementConfig;
    } catch {
      return null;
    }
  }
  return null;
}

function readJson<T>(p: string): T | null {
  try {
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null;
  } catch {
    return null;
  }
}

/**
 * FW-C-248: Vercel keeps runtime logs for a day on the Pro plan and refuses a window that reaches past it
 * ("outside what the plan keeps"), so the read never asks for more than 23 hours. A shorter window is kept.
 */
export function logWindow(since: string): string {
  const m = /^(\d+)(m|h|d)$/.exec(since.trim());
  if (!m) return '23h';
  const minutes = Number(m[1]) * (m[2] === 'm' ? 1 : m[2] === 'h' ? 60 : 1440);
  return minutes > 0 && minutes <= 23 * 60 ? since.trim() : '23h';
}

/** Groups error lines that differ only by ids, numbers or quoted values. */
export function errorKey(message: string): string {
  return (message.split('\n')[0] ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b(dpl|prj|team|req)_[A-Za-z0-9]+/g, '<id>')
    .replace(/"[^"]*"|'[^']*'/g, '<v>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** Reads `vercel logs --json` output: one JSON object per line, records of type log. Anything else is skipped. */
export function clusterErrors(jsonLines: string): ErrorCluster[] {
  const by = new Map<string, ErrorCluster>();
  for (const line of jsonLines.split('\n').slice(0, MAX_LOG_LINES)) {
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObj(rec)) continue;
    const d = isObj(rec.data) ? rec.data : rec;
    if (rec.type !== undefined && rec.type !== 'log') continue;
    const raw = typeof d.message === 'string' ? d.message : '';
    if (!raw.trim()) continue;
    const message = raw.slice(0, MAX_MESSAGE);
    const route = [d.route, d.requestPath, d.path].find(
      (v): v is string => typeof v === 'string' && v !== '',
    );
    const key = short(errorKey(message));
    const c = by.get(key) ?? { key, message, routes: [], hits: 0 };
    c.hits += 1;
    if (route && !c.routes.includes(route) && c.routes.length < 5) c.routes.push(route.slice(0, 120));
    by.set(key, c);
  }
  return [...by.values()].sort((a, b) => b.hits - a.hits);
}

/** Background routes (crons, webhooks) matter less to a visitor than a page that breaks in front of them. */
const publicWeight = (routes: string[]) =>
  routes.length === 0 || routes.some((r) => !/^\/api\/(cron|webhooks)\//.test(r) && !r.startsWith('/admin'))
    ? 2
    : 1;

type Window = {
  window_days?: number;
  builder?: { step: number; label: string; visits: number; mature_visits: number }[];
  investigations?: {
    id: string;
    kind: string;
    title: string;
    evidence: string;
    guidance: string;
    affected: number | null;
  }[];
  evidence?: Record<string, unknown>;
};
/** FW-C-277: Frequency's support signal (LIVE-4988): closed keys only, null when its ticket read failed. */
export type SupportSignal = {
  window_days?: number;
  open?: number;
  open_by_type?: Record<string, number>;
  new_in_window?: number;
  bug_routes?: { route: string; open_bugs: number }[];
  recent?: {
    ref: number;
    type: string;
    priority: string;
    status: string;
    route: string | null;
    created_at: string;
  }[];
};
export type Reading = {
  day: string;
  analytics: { current: Window; baseline: Window; support?: SupportSignal | null } | null;
  errors: ErrorCluster[] | null;
};

type Raw = Omit<Finding, 'first_seen' | 'last_seen' | 'days_seen' | 'state' | 'state_at'>;

/** Ranks one day's reading into findings. Pure. */
export function findStickingPoints(r: Reading, cfg: SiteImprovementConfig['find']): Raw[] {
  const out: Raw[] = [];
  for (const c of r.errors ?? []) {
    if (c.hits < cfg.min_error_hits) continue;
    out.push({
      id: `error-${c.key}`,
      kind: 'error',
      title: `Fix a production error seen ${c.hits} times`,
      where: c.routes.join(', ') || 'unknown route',
      evidence: { hits: c.hits, routes: c.routes, sample: c.message },
      score: c.hits * publicWeight(c.routes) * 10,
    });
  }
  const cur = r.analytics?.current;
  const base = r.analytics?.baseline;
  const steps = cur?.builder ?? [];
  const bSteps = base?.builder ?? [];
  for (let i = 0; i + 1 < steps.length; i++) {
    const a = steps[i];
    const b = steps[i + 1];
    if (!a || !b || a.mature_visits < cfg.min_step_visits) continue;
    const rate = b.mature_visits / a.mature_visits;
    const ba = bSteps[i];
    const bb = bSteps[i + 1];
    const baseRate = ba && bb && ba.mature_visits > 0 ? bb.mature_visits / ba.mature_visits : null;
    const worse = baseRate !== null && rate < baseRate * (1 - cfg.metric_drop);
    if (rate >= 1 - cfg.step_drop && !worse) continue;
    const lost = a.mature_visits - b.mature_visits;
    out.push({
      id: `funnel-createspace-${a.step}`,
      kind: 'funnel_step',
      title: `People stop between "${a.label}" and "${b.label}" in the Space builder`,
      where: `/create-a-space step ${a.step} to ${b.step}`,
      evidence: {
        from: a.mature_visits,
        to: b.mature_visits,
        rate: round(rate),
        baseline_rate: baseRate === null ? null : round(baseRate),
      },
      score: lost * (worse ? 2 : 1),
    });
  }
  const perDay = (w: Window | undefined, k: string) =>
    num(w?.evidence?.[k]) / Math.max(1, num(w?.window_days));
  for (const k of ['newMembers', 'savedDrafts', 'showingUp']) {
    const now = perDay(cur, k);
    const was = perDay(base, k);
    if (num(base?.evidence?.[k]) < cfg.min_metric_baseline || now >= was * (1 - cfg.metric_drop)) continue;
    out.push({
      id: `metric-${k}`,
      kind: 'metric_drop',
      title: `${k} per day fell from ${round(was)} to ${round(now)}`,
      where: k,
      evidence: { per_day: round(now), baseline_per_day: round(was) },
      score: Math.round((1 - now / was) * 100),
    });
  }
  for (const inv of cur?.investigations ?? []) {
    if (inv.kind !== 'coverage' && inv.kind !== 'measured-friction') continue;
    out.push({
      id: `inv-${inv.id}`,
      kind: inv.kind === 'coverage' ? 'tracking' : 'friction',
      title: inv.title,
      where: inv.id,
      evidence: { affected: inv.affected, evidence: inv.evidence, guidance: inv.guidance },
      score: (inv.affected ?? 1) * (inv.kind === 'coverage' ? 1 : 2),
    });
  }
  // FW-C-277: pages members filed open bug reports from. The ticket numbers point the owner at the admin console.
  const support = r.analytics?.support;
  // A closed ticket in the recent list is not evidence of an open bug (Frequency's open states).
  const OPEN_TICKET = new Set(['open', 'in_progress', 'waiting']);
  for (const b of support?.bug_routes ?? []) {
    if (typeof b?.route !== 'string' || !(num(b.open_bugs) > 0)) continue;
    const route = b.route.slice(0, 120);
    const tickets = (support?.recent ?? [])
      .filter(
        (t) => OPEN_TICKET.has(t.status) && t.type === 'bug' && t.route === route && Number.isInteger(t.ref),
      )
      .map((t) => t.ref)
      .slice(0, 10);
    out.push({
      id: `support-${short(route)}`,
      kind: 'support',
      title: `Members reported ${num(b.open_bugs)} open bug${num(b.open_bugs) === 1 ? '' : 's'} on ${route}`,
      where: route,
      evidence: { open_bugs: num(b.open_bugs), tickets },
      score: num(b.open_bugs) * 15,
    });
  }
  return out.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id)).slice(0, cfg.max_findings);
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Folds today's findings into the stored list: a known id keeps first_seen and its state, gains a day,
 * and takes today's numbers. A declined finding comes back as open after quiet_days. Findings not seen
 * today stay listed, so a proposal in flight keeps its record.
 */
export function mergeFindings(prev: Finding[], today: Raw[], day: string, quietDays: number): Finding[] {
  const by = new Map(prev.map((f) => [f.id, f]));
  for (const t of today) {
    const old = by.get(t.id);
    const quietOver =
      old?.state === 'declined' &&
      old.state_at !== undefined &&
      Date.parse(day) - Date.parse(old.state_at) >= quietDays * DAY;
    by.set(t.id, {
      ...t,
      first_seen: old?.first_seen ?? day,
      last_seen: day,
      days_seen: (old?.days_seen ?? 0) + (old?.last_seen === day ? 0 : 1),
      state: quietOver ? 'open' : (old?.state ?? 'open'),
      ...(old?.state_at && !quietOver ? { state_at: old.state_at } : {}),
    });
  }
  return [...by.values()].sort(
    (a, b) => Number(b.last_seen === day) - Number(a.last_seen === day) || b.score - a.score,
  );
}

async function pullAnalytics(
  cfg: SiteImprovementConfig,
  fwHome: string,
  env: NodeJS.ProcessEnv,
  now: Date,
): Promise<{ data: Reading['analytics']; status: SourceStatus }> {
  const at = now.toISOString();
  const a = cfg.sources.analytics;
  if (!a) return { data: null, status: { ok: false, at, skipped: 'no analytics source in the config' } };
  let secret: string;
  try {
    secret = resolveCredential(a.credential, { home: fwHome });
  } catch (e) {
    const why = e instanceof CredentialError ? e.message : String(e);
    return { data: null, status: { ok: false, at, error: `no secret for ${a.credential}: ${why}` } };
  }
  const site = (env.FW_FREQUENCY_URL || cfg.site.url).replace(/\/$/, '');
  const body = JSON.stringify({ days: a.days });
  const ts = String(Math.floor(now.getTime() / 1000));
  try {
    const res = await fetch(`${site}${a.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-flowweb-timestamp': ts,
        'x-flowweb-signature': sign(secret, ts, body),
      },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { data: null, status: { ok: false, at, error: `the site answered ${res.status}` } };
    const j = (await res.json()) as unknown;
    if (!isObj(j) || !isObj(j.current) || !isObj(j.baseline))
      return {
        data: null,
        status: { ok: false, at, error: 'the site answered without current and baseline' },
      };
    const support = 'support' in j ? (isObj(j.support) ? (j.support as SupportSignal) : null) : undefined;
    return {
      data: {
        current: j.current as Window,
        baseline: j.baseline as Window,
        ...(support === undefined ? {} : { support }),
      },
      status: { ok: true, at },
    };
  } catch (e) {
    return {
      data: null,
      status: { ok: false, at, error: `could not reach the site: ${(e as Error)?.message ?? e}` },
    };
  }
}

/** FW-C-275: the Site watcher reads its own shorter window through `since`. */
export async function pullErrors(
  cfg: SiteImprovementConfig,
  fwHome: string,
  env: NodeJS.ProcessEnv,
  now: Date,
  since?: string,
): Promise<{ data: ErrorCluster[] | null; status: SourceStatus }> {
  const at = now.toISOString();
  const e = cfg.sources.errors;
  if (!e) return { data: null, status: { ok: false, at, skipped: 'no error source in the config' } };
  let token: string;
  try {
    token = resolveCredential(e.credential, { home: fwHome });
  } catch (err) {
    const why = err instanceof CredentialError ? err.message : String(err);
    return { data: null, status: { ok: false, at, skipped: `no token for ${e.credential}: ${why}` } };
  }
  const bin = env.FW_VERCEL_CLI_BIN || 'vercel';
  const args = ['logs', '--project', e.project, '--scope', e.scope, '--environment', 'production'];
  args.push('--query', 'level:error', '--since', logWindow(since ?? e.since), '--json');
  try {
    const res = await execArgv(bin, args, { env: { ...env, VERCEL_TOKEN: token }, timeoutMs: 120_000 });
    if (res.code !== 0) {
      const why = (res.stderr || res.stdout).trim().split('\n')[0]?.slice(0, 200) ?? '';
      return { data: null, status: { ok: false, at, error: `${bin} logs exited ${res.code}: ${why}` } };
    }
    return { data: clusterErrors(res.stdout), status: { ok: true, at } };
  } catch (err) {
    return {
      data: null,
      status: { ok: false, at, error: `could not run ${bin}: ${(err as Error)?.message ?? err}` },
    };
  }
}

/** FW-C-220: the Supervisor's facts: the stream's caps and the spend the flow's diagnoses recorded. */
export function engineFacts(repoRoot: string, fwHome: string, now: Date = new Date()) {
  if (!loadConfig(repoRoot, fwHome)) return null;
  const stream = readJson<{ budget?: { caps?: { max_usd?: number; max_turns?: number }; period?: string } }>(
    join(repoRoot, 'flows', FLOW_KEY, 'stream.json'),
  );
  const caps = stream?.budget?.caps;
  const st = readJson<{ spend?: { period_start?: string; usd?: number; turns?: number } }>(
    join(flowDir(fwHome), 'state.json'),
  );
  const start = st?.spend?.period_start ? Date.parse(st.spend.period_start) : Number.NaN;
  const days = stream?.budget?.period === 'day' ? 1 : stream?.budget?.period === 'month' ? 30 : 7;
  const current = Number.isFinite(start) && now.getTime() - start < days * DAY;
  return {
    caps: {
      max_usd: caps?.max_usd ?? null,
      max_turns: caps?.max_turns ?? null,
      period: stream?.budget?.period ?? 'week',
    },
    spend: current ? { usd: num(st?.spend?.usd), turns: num(st?.spend?.turns) } : { usd: 0, turns: 0 },
    // Where its finished items go: draft pull requests on the site's repository, nothing else.
    outward: { pull_requests: loadConfig(repoRoot, fwHome)?.site.repo ?? null },
  };
}

/** The local date (YYYY-MM-DD) in the machine's time zone. */
export const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Due once a day, at or after the config's hour, when today has no reading yet. */
export function pullDue(fwHome: string, cfg: SiteImprovementConfig, now: Date): boolean {
  if (now.getHours() < cfg.pull_hour) return false;
  return !existsSync(join(flowDir(fwHome), 'readings', `${localDay(now)}.json`));
}

/**
 * Reads both sources, writes today's reading and the merged findings, and records how each source went.
 * A source that fails is recorded and the other still counts; with neither, nothing is ranked, so an
 * outage never reads as a site gone quiet.
 */
export async function runSense(o: {
  repoRoot: string;
  fwHome: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  /** FW-C-277: with fwd's writer, a new bug report or urgent ticket gives the support seat a to-do. */
  writer?: Writer;
}): Promise<{
  ok: boolean;
  findings: number;
  open: number;
  sources: Record<string, SourceStatus>;
  tasks?: string[];
}> {
  const now = o.now ?? new Date();
  const env = o.env ?? process.env;
  const dir = flowDir(o.fwHome);
  const cfg = loadConfig(o.repoRoot, o.fwHome);
  if (!cfg) {
    const status = { ok: false, at: now.toISOString(), error: `the ${FLOW_KEY} flow is not in this repo` };
    writeJsonAtomic(join(dir, 'pull.json'), { ok: false, at: status.at, sources: {}, error: status.error });
    return { ok: false, findings: 0, open: 0, sources: {} };
  }
  const [an, er] = await Promise.all([
    pullAnalytics(cfg, o.fwHome, env, now),
    pullErrors(cfg, o.fwHome, env, now),
  ]);
  const sources = { analytics: an.status, errors: er.status };
  const ok = an.status.ok || er.status.ok;
  const day = localDay(now);
  if (!ok) {
    writeJsonAtomic(join(dir, 'pull.json'), { ok: false, at: now.toISOString(), sources });
    return { ok: false, findings: 0, open: 0, sources };
  }
  const reading: Reading = { day, analytics: an.data, errors: er.data };
  writeJsonAtomic(join(dir, 'readings', `${day}.json`), { ...reading, sources });
  const prev = readJson<{ findings: Finding[] }>(join(dir, 'findings.json'))?.findings ?? [];
  const merged = mergeFindings(prev, findStickingPoints(reading, cfg.find), day, cfg.find.quiet_days);
  writeJsonAtomic(join(dir, 'findings.json'), { updated_at: now.toISOString(), day, findings: merged });
  writeJsonAtomic(join(dir, 'pull.json'), { ok: true, at: now.toISOString(), sources });
  const open = merged.filter((f) => f.state === 'open' && f.last_seen === day).length;
  const tasks = supportTasks(o.fwHome, cfg, an.data?.support, o.writer);
  return { ok: true, findings: merged.filter((f) => f.last_seen === day).length, open, sources, tasks };
}

/**
 * FW-C-277: tickets the support seat has not been told about. A new open bug report, or any new high or urgent
 * ticket, makes one to-do naming the ticket numbers and pages; the Support lead writes it up and the owner opens
 * the ticket in Frequency's admin console. Tickets already seen never make a second to-do. A failed ticket read
 * (null) changes nothing.
 */
function supportTasks(
  fwHome: string,
  cfg: SiteImprovementConfig,
  support: SupportSignal | null | undefined,
  writer: Writer | undefined,
): string[] {
  const seat = cfg.support?.alert_seat;
  if (!support || !Array.isArray(support.recent)) return [];
  const knownPath = join(flowDir(fwHome), 'support-known.json');
  const known = new Set(readJson<{ refs?: number[] }>(knownPath)?.refs ?? []);
  const fresh = support.recent.filter(
    (t) =>
      Number.isInteger(t.ref) &&
      !known.has(t.ref) &&
      (t.type === 'bug' || t.priority === 'high' || t.priority === 'urgent'),
  );
  const tasks: string[] = [];
  if (fresh.length && writer && seat && typeof seat.team === 'string' && typeof seat.role === 'string') {
    const list = fresh
      .slice(0, 5)
      .map((t) => `#${t.ref} (${t.type}${t.route ? ` on ${t.route}` : ''})`)
      .join(', ');
    const name = `Support: ${fresh.length} new ticket${fresh.length === 1 ? '' : 's'} to look at: ${list}`;
    try {
      const { task } = changeTask(writer, seat.team, seat.role, { name: name.slice(0, 200), run: true });
      if (task) tasks.push(task.id);
    } catch {
      return [];
    }
  }
  if (writer || !seat) {
    for (const t of support.recent) if (Number.isInteger(t.ref)) known.add(t.ref);
    writeJsonAtomic(knownPath, { refs: [...known].slice(-2000) });
  }
  return tasks;
}

/** GET /v1/flows/site-improvement: the config's site, the last pull, and the findings, newest first. */
export function siteImprovementView(repoRoot: string, fwHome: string): Record<string, unknown> | null {
  const cfg = loadConfig(repoRoot, fwHome);
  if (!cfg) return null;
  const dir = flowDir(fwHome);
  const f = readJson<{ day: string; findings: Finding[] }>(join(dir, 'findings.json'));
  return {
    key: FLOW_KEY,
    site: cfg.site,
    sources: {
      analytics: cfg.sources.analytics
        ? { path: cfg.sources.analytics.path, days: cfg.sources.analytics.days }
        : null,
      errors: cfg.sources.errors
        ? { cli: cfg.sources.errors.cli, project: cfg.sources.errors.project }
        : null,
    },
    last_pull: readJson(join(dir, 'pull.json')),
    day: f?.day ?? null,
    findings: f?.findings ?? [],
    watch: watchView(repoRoot, fwHome),
    support: f?.day
      ? (readJson<Reading>(join(dir, 'readings', `${f.day}.json`))?.analytics?.support ?? null)
      : null,
  };
}

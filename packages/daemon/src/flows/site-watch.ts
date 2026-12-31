// FW-C-275: the Site watcher's hourly check. The daily read (site-improvement.ts) finds where people get stuck;
// this one notices when the site breaks. Every `every_minutes` it fetches a few key pages and counts the last
// window's production errors with the same Vercel CLI read, appends the check to watch/history.jsonl, and opens
// an alert when a page fails two checks in a row or the errors jump against the earlier checks. Opening an alert
// gives the alert seat (the Site watcher) one to-do that runs, so the Office sees it and the seat writes it up.
// It never changes the site: it reads pages and logs, and writes its own files, one event and one to-do.
// A log read that fails is recorded as null, never as zero, and leaves an open spike alert as it was.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Writer } from '@fw/eventlog';
import { resolveCredential } from '../creds/index.ts';
import { inside } from '../fs-inside.ts';
import { changeTask } from '../office/tasks.ts';
import { writeJsonAtomic } from './neighborhood-admin.ts';
import {
  flowDir,
  loadConfig,
  pullErrors,
  type SiteImprovementConfig,
  type SourceStatus,
} from './site-improvement.ts';

export interface WatchConfig {
  every_minutes: number;
  pages: string[];
  spike_ratio: number;
  min_errors: number;
  timeout_ms: number;
  alert_seat: { team: string; role: string } | null;
  /**
   * FW-C-292: a header the site's firewall lets through its bot check, and the credential handle holding its
   * value. The value is sent on page checks only and is never written to history, events or to-dos.
   */
  pass: { header: string; credential: string } | null;
}

export interface PageCheck {
  path: string;
  status: number | null;
  ms: number | null;
  ok: boolean;
  error?: string;
}

export interface WatchCheck {
  at: string;
  pages: PageCheck[];
  /** Production errors in the window, or null when the logs could not be read. */
  errors: number | null;
  errors_source: SourceStatus;
  /** Whether the pass header went out: sent, missing (its credential could not be read) or off (none set). */
  pass?: 'sent' | 'missing' | 'off';
}

export type AlertKind = 'page_down' | 'error_spike';

export interface WatchAlert {
  id: string;
  kind: AlertKind;
  title: string;
  where: string;
  opened_at: string;
  closed_at: string | null;
  evidence: Record<string, unknown>;
  /** The alert seat's to-do, when one was made. */
  task: string | null;
}

const MAX_HISTORY = 2_000;
const MAX_CLOSED = 50;
const MIN_PRIOR = 6;
const PATH = /^\/[A-Za-z0-9/_.~-]{0,200}$/;
const SEAT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PASS_HEADER = /^x-[a-z0-9-]{1,40}$/;
const HANDLE = /^crd_[0-9A-Za-z]{4,40}$/;

export const watchDir = (fwHome: string) => join(flowDir(fwHome), 'watch');

const int = (x: unknown, lo: number, hi: number, d: number) =>
  typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi ? x : d;

/** The config's watch section with defaults filled in, or null when the config has none. */
export function watchConfig(cfg: SiteImprovementConfig | null): WatchConfig | null {
  const w = (cfg as { watch?: Record<string, unknown> } | null)?.watch;
  if (!w || typeof w !== 'object') return null;
  const pages = Array.isArray(w.pages)
    ? w.pages.filter((p): p is string => typeof p === 'string' && PATH.test(p))
    : [];
  const seat = w.alert_seat as { team?: unknown; role?: unknown } | null | undefined;
  const pass = w.pass as { header?: unknown; credential?: unknown } | null | undefined;
  return {
    every_minutes: int(w.every_minutes, 5, 1440, 60),
    pages: pages.slice(0, 10),
    spike_ratio: typeof w.spike_ratio === 'number' && w.spike_ratio >= 1.5 ? w.spike_ratio : 3,
    min_errors: int(w.min_errors, 1, 100_000, 10),
    timeout_ms: int(w.timeout_ms, 1_000, 60_000, 15_000),
    alert_seat:
      seat &&
      typeof seat.team === 'string' &&
      typeof seat.role === 'string' &&
      SEAT.test(seat.team) &&
      SEAT.test(seat.role)
        ? { team: seat.team, role: seat.role }
        : null,
    pass:
      pass &&
      typeof pass.header === 'string' &&
      typeof pass.credential === 'string' &&
      PASS_HEADER.test(pass.header) &&
      HANDLE.test(pass.credential)
        ? { header: pass.header, credential: pass.credential }
        : null,
  };
}

export function readHistory(fwHome: string): WatchCheck[] {
  const p = inside(watchDir(fwHome), 'history.jsonl');
  if (!existsSync(p)) return [];
  const out: WatchCheck[] = [];
  for (const line of readFileSync(p, 'utf8').split('\n').slice(-MAX_HISTORY)) {
    try {
      const c = JSON.parse(line) as WatchCheck;
      if (c && typeof c.at === 'string' && Array.isArray(c.pages)) out.push(c);
    } catch {
      /* a torn line */
    }
  }
  return out;
}

function readAlerts(fwHome: string): WatchAlert[] {
  try {
    const p = inside(watchDir(fwHome), 'alerts.json');
    const v = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { alerts?: WatchAlert[] }) : null;
    return Array.isArray(v?.alerts) ? v.alerts : [];
  } catch {
    return [];
  }
}

/** Due when the last check is older than every_minutes (or there is none). */
export function watchDue(fwHome: string, w: WatchConfig, now: Date): boolean {
  const last = readHistory(fwHome).at(-1);
  const at = last ? Date.parse(last.at) : Number.NaN;
  return !Number.isFinite(at) || now.getTime() - at >= w.every_minutes * 60_000;
}

async function checkPage(
  base: string,
  path: string,
  timeoutMs: number,
  headers: Record<string, string>,
): Promise<PageCheck> {
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}${path}`, {
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    const out: PageCheck = { path, status: res.status, ms: Date.now() - t0, ok: res.status < 400 };
    // Vercel's bot check answers a challenge to a client that can't run it. Say so, so nobody reads it as an outage.
    if (res.headers.get('x-vercel-mitigated') === 'challenge')
      out.error = "stopped by the site's own bot check";
    return out;
  } catch (e) {
    const why = (e as Error)?.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : 'could not connect';
    return { path, status: null, ms: null, ok: false, error: why };
  }
}

type Raised = Omit<WatchAlert, 'opened_at' | 'closed_at' | 'task'>;

/**
 * What is wrong now, judged from the earlier checks and this one. A page is down when it failed this check and
 * the one before. Errors spike when the window's count reaches min_errors and spike_ratio times the average of at
 * least MIN_PRIOR earlier readable checks. `unknown` names the kinds this check cannot judge (unreadable logs).
 */
export function judge(
  prior: WatchCheck[],
  cur: WatchCheck,
  w: WatchConfig,
): { raised: Raised[]; unknown: AlertKind[] } {
  const raised: Raised[] = [];
  const prev = prior.at(-1);
  for (const p of cur.pages) {
    if (p.ok) continue;
    const before = prev?.pages.find((x) => x.path === p.path);
    if (!before || before.ok) continue;
    const said =
      p.status === null ? (p.error ?? 'no answer') : `answered ${p.status}${p.error ? ` (${p.error})` : ''}`;
    raised.push({
      id: `down:${p.path}`,
      kind: 'page_down',
      title: `${p.path} is down (${said} twice in a row)`,
      where: p.path,
      evidence: { status: p.status, previous_status: before.status, error: p.error ?? null },
    });
  }
  const unknown: AlertKind[] = [];
  if (cur.errors === null) unknown.push('error_spike');
  else {
    const readable = prior.filter((c) => typeof c.errors === 'number').slice(-168);
    if (readable.length >= MIN_PRIOR) {
      const avg = readable.reduce((s, c) => s + (c.errors as number), 0) / readable.length;
      if (cur.errors >= w.min_errors && cur.errors >= w.spike_ratio * Math.max(avg, 1))
        raised.push({
          id: 'spike:errors',
          kind: 'error_spike',
          title: `Production errors jumped: ${cur.errors} in the last ${w.every_minutes} minutes against about ${Math.round(avg)} before`,
          where: 'production',
          evidence: { errors: cur.errors, average: Math.round(avg * 10) / 10, checks: readable.length },
        });
    }
  }
  return { raised, unknown };
}

/** One check: pages, the window's errors, history, and alerts opened or closed. */
export async function runWatch(o: {
  repoRoot: string;
  fwHome: string;
  writer?: Writer;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{
  ok: boolean;
  check: WatchCheck | null;
  opened: WatchAlert[];
  closed: WatchAlert[];
  tasks: string[];
}> {
  const now = o.now ?? new Date();
  const env = o.env ?? process.env;
  const cfg = loadConfig(o.repoRoot, o.fwHome);
  const w = watchConfig(cfg);
  if (!cfg || !w) return { ok: false, check: null, opened: [], closed: [], tasks: [] };
  const base = (env.FW_FREQUENCY_URL || cfg.site.url).replace(/\/$/, '');
  const headers: Record<string, string> = {};
  let pass: WatchCheck['pass'] = 'off';
  if (w.pass) {
    try {
      headers[w.pass.header] = resolveCredential(w.pass.credential, { home: o.fwHome });
      pass = 'sent';
    } catch {
      pass = 'missing';
    }
  }
  const [pages, er] = await Promise.all([
    Promise.all(w.pages.map((p) => checkPage(base, p, w.timeout_ms, headers))),
    pullErrors(cfg, o.fwHome, env, now, `${w.every_minutes}m`),
  ]);
  const check: WatchCheck = {
    at: now.toISOString(),
    pages,
    errors: er.data ? er.data.reduce((s, c) => s + c.hits, 0) : null,
    errors_source: er.status,
    pass,
  };
  const prior = readHistory(o.fwHome);
  const { raised, unknown } = judge(prior, check, w);
  mkdirSync(watchDir(o.fwHome), { recursive: true });
  appendFileSync(join(watchDir(o.fwHome), 'history.jsonl'), `${JSON.stringify(check)}\n`);
  if (prior.length >= MAX_HISTORY) {
    const keep = [...prior.slice(-(MAX_HISTORY - 1)), check].map((c) => JSON.stringify(c)).join('\n');
    writeJsonAtomicText(join(watchDir(o.fwHome), 'history.jsonl'), `${keep}\n`);
  }

  const alerts = readAlerts(o.fwHome);
  const open = alerts.filter((a) => a.closed_at === null);
  const opened: WatchAlert[] = [];
  const closed: WatchAlert[] = [];
  const tasks: string[] = [];
  const stamp = now.toISOString();
  for (const a of open) {
    if (raised.some((r) => r.id === a.id) || unknown.includes(a.kind)) continue;
    a.closed_at = stamp;
    closed.push(a);
  }
  for (const r of raised) {
    if (open.some((a) => a.id === r.id)) continue;
    const a: WatchAlert = { ...r, opened_at: stamp, closed_at: null, task: null };
    if (o.writer) {
      try {
        o.writer.appendEvent({
          type: 'system.health_degraded',
          actor_kind: 'system',
          actor_id: 'fw.site_watch',
          payload: { component: 'site_watch', alert: a.id, kind: a.kind, where: a.where, detail: a.title },
        });
      } catch {
        /* the store is closing */
      }
      if (w.alert_seat) {
        try {
          const { task } = changeTask(o.writer, w.alert_seat.team, w.alert_seat.role, {
            name: `Site alert: ${a.title}`.slice(0, 200),
            run: true,
          });
          if (task) {
            a.task = task.id;
            tasks.push(task.id);
          }
        } catch {
          /* a full to-do list: the alert still shows on the flow and in the briefing */
        }
      }
    }
    opened.push(a);
    alerts.push(a);
  }
  const stillOpen = alerts.filter((a) => a.closed_at === null);
  const recent = alerts.filter((a) => a.closed_at !== null).slice(-MAX_CLOSED);
  writeJsonAtomic(join(watchDir(o.fwHome), 'alerts.json'), {
    updated_at: stamp,
    alerts: [...recent, ...stillOpen],
  });
  return { ok: true, check, opened, closed, tasks };
}

function writeJsonAtomicText(path: string, text: string): void {
  const tmp = inside(dirname(path), `${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** The watch part of GET /v1/flows/site-improvement: the last check and the alerts. */
export function watchView(repoRoot: string, fwHome: string): Record<string, unknown> | null {
  const w = watchConfig(loadConfig(repoRoot, fwHome));
  if (!w) return null;
  const alerts = readAlerts(fwHome);
  return {
    every_minutes: w.every_minutes,
    pages: w.pages,
    last: readHistory(fwHome).at(-1) ?? null,
    open: alerts.filter((a) => a.closed_at === null),
    closed: alerts.filter((a) => a.closed_at !== null).reverse(),
  };
}

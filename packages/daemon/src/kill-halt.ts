// What the kill switch does to work that is ALREADY running (Aikido 1579651767).
//
// Engaging the kill switch used to change settings and stop new work from starting, but a run, a
// flow cycle or an office task already going carried on to the end. "Kill" has to mean the vendor
// process stops. So when the switch is engaged, by the chain check or by anything else that writes
// the setting, fwd aborts every run its RunHost holds (the pipeline kills each vendor process group
// and records the run as killed), aborts every flow cycle's controller, and kills every office
// adapter run. A watcher reads the setting on a short interval, so an engage fwd did not make itself
// is honoured within seconds, and every halt is written down as an event.

import type { RunHost } from './run-host.ts';

/** Something running that can be stopped with a reason. */
export interface Killable {
  kill(reason: string): Promise<void> | void;
}

/** Office adapter runs in flight. office/run.ts adds each run as it starts and removes it when it ends. */
export const liveOfficeRuns = new Set<Killable>();

export interface LiveWork {
  readonly runs: Pick<RunHost, 'interrupt'>;
  readonly cycles: Iterable<{ ac: AbortController }>;
  readonly office?: Iterable<Killable>;
}

export interface Halted {
  readonly runs: number;
  readonly cycles: number;
  readonly office: number;
}

/** Stop everything in flight with `reason`. Answers what was stopped. */
export function haltLiveWork(work: LiveWork, reason: string): Halted {
  const runs = work.runs.interrupt(reason);
  let cycles = 0;
  for (const c of work.cycles) {
    if (c.ac.signal.aborted) continue;
    c.ac.abort(reason);
    cycles++;
  }
  let office = 0;
  for (const o of [...(work.office ?? liveOfficeRuns)]) {
    office++;
    void Promise.resolve()
      .then(() => o.kill(reason))
      .catch(() => {});
  }
  return { runs, cycles, office };
}

/** Is the kill switch engaged, read the way run-start reads it (a setting that will not parse is not). */
export function killSwitchEngaged(reader: { get<T>(sql: string): T | undefined }): boolean {
  const v = reader.get<{ value: string }>("SELECT value FROM settings WHERE key = 'kill_switch'")?.value;
  if (v === undefined) return false;
  try {
    return (JSON.parse(v) as { engaged?: unknown }).engaged === true;
  } catch {
    return false;
  }
}

/**
 * Checks the setting every `intervalMs` and halts live work while it is engaged. `onHalt` hears every
 * halt that stopped something, so it can be recorded. Returns the stop function.
 */
export function watchKillSwitch(
  reader: { get<T>(sql: string): T | undefined },
  work: LiveWork,
  onHalt: (h: Halted) => void,
  intervalMs = 2_000,
): () => void {
  const tick = () => {
    try {
      if (!killSwitchEngaged(reader)) return;
      const h = haltLiveWork(work, 'interrupted: the kill switch is engaged');
      if (h.runs + h.cycles + h.office > 0) onHalt(h);
    } catch {
      // A read that fails is tried again on the next tick; the run-start check still refuses new work.
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

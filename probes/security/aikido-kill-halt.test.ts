// Probe for FW-C-273 (the kill switch stops work already running, Aikido 1579651767):
// `pnpm probe security/aikido-kill-halt`. Tier 0.
// Proves: engaging the kill switch aborts every run the RunHost holds (while the host stays open, so
// run-start's own check refuses new runs), aborts every flow cycle's controller, and kills every
// office adapter run. A watcher honours an engage fwd did not make itself.
import { describe, expect, test } from 'vitest';
import { haltLiveWork, liveOfficeRuns, watchKillSwitch } from '../../packages/daemon/src/kill-halt.ts';
import { RunHost } from '../../packages/daemon/src/run-host.ts';

const engaged = (on: boolean) => ({
  get: <T>() => ({ value: JSON.stringify({ engaged: on, reason: 'probe' }) }) as T,
});

function liveRun(host: RunHost) {
  let seen: AbortSignal | null = null;
  const done = host.track(
    (signal) =>
      new Promise<string>((ok) => {
        seen = signal;
        signal.addEventListener('abort', () => ok(String(signal.reason)), { once: true });
      }),
  );
  return { done, signal: () => seen as unknown as AbortSignal };
}

describe('the kill switch stops what is already running (FW-C-273)', () => {
  test('runs, cycles and office runs are all stopped, and the host stays open', async () => {
    const host = new RunHost();
    const a = liveRun(host);
    const b = liveRun(host);
    const cycle = { ac: new AbortController() };
    const killed: string[] = [];
    const office = { kill: (r: string) => void killed.push(r) };
    liveOfficeRuns.add(office);
    try {
      const h = haltLiveWork({ runs: host, cycles: [cycle] }, 'interrupted: kill switch');
      expect(h).toEqual({ runs: 2, cycles: 1, office: 1 });
      expect(await a.done).toContain('kill switch');
      expect(await b.done).toContain('kill switch');
      expect(cycle.ac.signal.aborted).toBe(true);
      await new Promise((r) => setTimeout(r, 0));
      expect(killed).toEqual(['interrupted: kill switch']);
      expect(host.stopping).toBe(false);
      // A run started afterwards is not pre-aborted by the halt; run-start refuses it on the switch.
      const c = liveRun(host);
      expect(c.signal().aborted).toBe(false);
      host.interrupt('cleanup');
      await c.done;
    } finally {
      liveOfficeRuns.delete(office);
    }
  });

  test('the watcher halts live work when the setting is engaged, and not before', async () => {
    const host = new RunHost();
    const run = liveRun(host);
    let halts = 0;
    const offStop = watchKillSwitch(engaged(false), { runs: host, cycles: [], office: [] }, () => halts++, 10);
    await new Promise((r) => setTimeout(r, 40));
    offStop();
    expect(run.signal().aborted).toBe(false);
    const onStop = watchKillSwitch(engaged(true), { runs: host, cycles: [], office: [] }, () => halts++, 10);
    expect(await run.done).toContain('kill switch');
    onStop();
    expect(halts).toBe(1);
  });
});

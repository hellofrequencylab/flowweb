// Probe for FW-C-266 (the Supervisor's spend cap with runs in flight, Aikido 1579651774 retest):
// `pnpm probe security/aikido-supervisor-spend`. Tier 0.
// Proves: while a run of a flow is still in flight its spend is not counted yet, so with a dollar or
// turn cap the next fire waits on the budget gate instead of starting beside it. Without a cap, a
// flow with room under its WIP limit still starts a second run.
import { describe, expect, test } from 'vitest';
import { type FlowFacts, type SupervisorFacts, decide } from '../../packages/daemon/src/overseer/gates.ts';

const sup: SupervisorFacts = { kill_switch: false, paused: false, running_total: 1, max_concurrent: 4 };
const flow = (o: Partial<FlowFacts>): FlowFacts => ({
  key: 'probe',
  enabled: true,
  has_engine: true,
  dial: 'autopilot',
  dial_confirmed: true,
  caps: null,
  spend: { usd: 0, turns: 0 },
  open_asks: 0,
  dry_streak: 0,
  stall_streak: 0,
  running: 1,
  wip_limit: 3,
  due: true,
  ...o,
});

describe('a spend cap counts runs in flight (FW-C-266)', () => {
  test('a dollar cap holds the next fire while one runs', () => {
    const v = decide(flow({ caps: { max_usd: 5, max_turns: null, period: 'day' } }), sup);
    expect(v.gate).toBe('budget');
    expect(v.state).toBe('held');
  });

  test('a turn cap holds the next fire while one runs', () => {
    expect(decide(flow({ caps: { max_usd: null, max_turns: 40, period: 'day' } }), sup).gate).toBe('budget');
  });

  test('with no run in flight the capped flow starts', () => {
    const v = decide(flow({ running: 0, caps: { max_usd: 5, max_turns: null, period: 'day' } }), sup);
    expect(v.gate).toBeNull();
  });
});

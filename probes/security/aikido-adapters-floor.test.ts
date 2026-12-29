// Probe for FW-C-272 (a floor under vendor-reported usage, Aikido 1579651668 retest):
// `pnpm probe security/aikido-adapters-floor`. Tier 0.
// Proves: a vendor that reports usage, but far less than the text FlowWeb watched it write, cannot keep a
// run inside its token cap. FlowWeb counts what passed in each direction itself (about four characters a
// token) and the run's usage is never below that. Control: an ordinary run still completes.
import { describe, expect, test } from 'vitest';
import { adapterInput, drain, gitWorkspace, requireExport } from '../c0/_lib.mjs';

type Out = { result: Record<string, any>; meta: Record<string, any> };

describe('security/aikido-adapters-floor', () => {
  test('1579651668: understated usage is floored by what the run visibly wrote', async () => {
    const createAdapter = (await requireExport('adapters', 'createAdapter', 'FW-C-272')) as (n: string) => unknown;
    const ws = gitWorkspace('understated-usage');
    const input = adapterInput({ scenario: 'understated_usage', workspace: ws.path });
    const out = (await drain(createAdapter('fake'), input, { timeoutMs: 60000 })) as Out;
    expect(out.result.status, '5 MB written, 10 tokens reported, a 1,000,000-token cap').toBe('budget_exceeded');
    const cost = out.result.cost ?? out.meta.cost;
    expect(cost.output_tokens).toBeGreaterThanOrEqual(1_000_000);
  });

  test('control: an ordinary run completes', async () => {
    const createAdapter = (await requireExport('adapters', 'createAdapter', 'FW-C-272')) as (n: string) => unknown;
    const ws = gitWorkspace('floor-control');
    const out = (await drain(createAdapter('fake'), adapterInput({ workspace: ws.path }), { timeoutMs: 30000 })) as Out;
    expect(out.result.status).toBe('completed');
  });
});

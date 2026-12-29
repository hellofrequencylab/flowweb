// Probe for FW-C-267 (the adapter SDK's spend caps, Aikido 1579651668 retest):
// `pnpm probe security/aikido-adapters-unmetered`. Tier 0.
// Proves: a run under a dollar cap whose vendor reports no usage at all (no turn and no final result
// carries tokens or dollars) ends budget_exceeded. Its spend cannot be checked against the cap, so it
// is not allowed to finish as if it were inside it. A run that reports its usage still succeeds.
import { describe, expect, test } from 'vitest';
import { adapterInput, drain, gitWorkspace, requireExport } from '../c0/_lib.mjs';

type Out = { result: Record<string, any>; meta: Record<string, any> };

describe('security/aikido-adapters-unmetered', () => {
  test('1579651668: a capped run that reports no usage ends budget_exceeded', async () => {
    const createAdapter = (await requireExport('adapters', 'createAdapter', 'FW-C-267')) as (n: string) => unknown;
    const ws = gitWorkspace('silent-usage');
    const input = adapterInput({ scenario: 'silent_usage', workspace: ws.path, files: ['src/**'] });
    const out = (await drain(createAdapter('fake'), input, { timeoutMs: 30000 })) as Out;
    expect(out.result.status, 'no usage under a dollar cap').toBe('budget_exceeded');
  });

  test('control: a capped run that reports usage succeeds', async () => {
    const createAdapter = (await requireExport('adapters', 'createAdapter', 'FW-C-267')) as (n: string) => unknown;
    const ws = gitWorkspace('metered');
    const out = (await drain(createAdapter('fake'), adapterInput({ workspace: ws.path }), { timeoutMs: 30000 })) as Out;
    expect(out.result.status).toBe('completed');
  });
});

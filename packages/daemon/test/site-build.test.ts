import { describe, expect, it } from 'vitest';
import { checkChange, verdictOf } from '../src/flows/site-build.ts';
import type { SiteProposal } from '../src/flows/site-diagnose.ts';
import type { Finding } from '../src/flows/site-improvement.ts';

describe('checkChange', () => {
  it('passes a small change to site code', () => {
    expect(checkChange(['lib/pages.ts', 'lib/pages.test.ts'], '+ok', 12)).toEqual([]);
  });
  it('refuses CI, migrations, env files, dependencies and agent instructions', () => {
    const p = checkChange(
      [
        '.github/workflows/ci.yml',
        'supabase/migrations/1_x.sql',
        'apps/.env.local',
        'package.json',
        'AGENTS.md',
      ],
      '',
      5,
    );
    expect(p).toHaveLength(5);
  });
  it('refuses an empty, oversized or secret-bearing change', () => {
    expect(checkChange([], '', 0)).toContain('changes nothing');
    expect(checkChange(['a.ts'], '', 401).join()).toMatch(/cap/);
    expect(checkChange(['a.ts'], `+const k = '${'gh'}p_${'a1B2'.repeat(9)}'`, 1).join()).toMatch(/secret/);
  });
});

describe('verdictOf', () => {
  const p = { baseline: { hits: 12, rate: 0.2 } } as unknown as SiteProposal;
  const f = (kind: Finding['kind'], evidence: Record<string, unknown>, last_seen = '2026-12-08') =>
    ({ kind, evidence, last_seen, score: 1 }) as unknown as Finding;
  it('reads a finding that is gone as improved', () => {
    expect(verdictOf(p, f('error', { hits: 12 }, '2026-11-20'), '2026-12-08').verdict).toBe('improved');
    expect(verdictOf(p, undefined, '2026-12-08').verdict).toBe('improved');
  });
  it('compares errors down and rates up', () => {
    expect(verdictOf(p, f('error', { hits: 3 }), '2026-12-08').verdict).toBe('improved');
    expect(verdictOf(p, f('error', { hits: 20 }), '2026-12-08').verdict).toBe('worse');
    expect(verdictOf(p, f('funnel_step', { rate: 0.21 }), '2026-12-08').verdict).toBe('no_change');
    expect(verdictOf(p, f('funnel_step', { rate: 0.3 }), '2026-12-08').verdict).toBe('improved');
  });
});

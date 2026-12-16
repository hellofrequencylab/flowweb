import { describe, expect, it } from 'vitest';
import {
  clusterErrors,
  errorKey,
  type Finding,
  findStickingPoints,
  mergeFindings,
  type Reading,
} from '../src/flows/site-improvement.ts';

const FIND = {
  min_step_visits: 20,
  step_drop: 0.6,
  metric_drop: 0.3,
  min_metric_baseline: 8,
  min_error_hits: 3,
  max_findings: 10,
  quiet_days: 30,
};

const step = (i: number, n: number) => ({ step: i, label: `s${i}`, visits: n, mature_visits: n });

describe('errorKey and clusterErrors', () => {
  it('groups messages that differ only by ids and numbers', () => {
    expect(errorKey('job 7b764f7e-71e1-4f30-9252-0fa6b035c5fc failed after 5 attempts')).toBe(
      errorKey('job 11111111-2222-3333-4444-555555555555 failed after 3 attempts'),
    );
  });
  it('counts log records, keeps routes, skips other lines', () => {
    const lines = [
      JSON.stringify({
        type: 'log',
        data: { message: 'TypeError: x.includes is not a function', route: '/hosted/[host]' },
      }),
      JSON.stringify({
        type: 'log',
        data: { message: 'TypeError: x.includes is not a function', route: '/hosted/[host]/[page]' },
      }),
      JSON.stringify({ type: 'summary', data: { count: 2 } }),
      'not json',
    ].join('\n');
    const c = clusterErrors(lines);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ hits: 2, routes: ['/hosted/[host]', '/hosted/[host]/[page]'] });
  });
});

describe('findStickingPoints', () => {
  const reading = (builder: ReturnType<typeof step>[], baseBuilder: ReturnType<typeof step>[]): Reading => ({
    day: '2026-12-08',
    analytics: {
      current: { window_days: 7, builder, evidence: { newMembers: 1 }, investigations: [] },
      baseline: { window_days: 28, builder: baseBuilder, evidence: { newMembers: 40 }, investigations: [] },
    },
    errors: [
      { key: 'aaa', message: 'boom', routes: ['/hosted/[host]'], hits: 12 },
      { key: 'bbb', message: 'cron', routes: ['/api/cron/x'], hits: 12 },
      { key: 'ccc', message: 'rare', routes: ['/x'], hits: 1 },
    ],
  });
  it('ranks public errors over background ones and skips rare ones', () => {
    const f = findStickingPoints(reading([], []), FIND);
    const errs = f.filter((x) => x.kind === 'error').map((x) => x.id);
    expect(errs).toEqual(['error-aaa', 'error-bbb']);
  });
  it('flags a builder step that leaks or got worse than its baseline', () => {
    const f = findStickingPoints(
      reading([step(1, 100), step(2, 90), step(3, 20)], [step(1, 400), step(2, 380), step(3, 300)]),
      FIND,
    );
    const ids = f.filter((x) => x.kind === 'funnel_step').map((x) => x.id);
    expect(ids).toContain('funnel-createspace-2');
    expect(ids).not.toContain('funnel-createspace-1');
  });
  it('flags a daily number that fell against the baseline', () => {
    const f = findStickingPoints(reading([], []), FIND);
    expect(f.some((x) => x.id === 'metric-newMembers')).toBe(true);
  });
});

describe('mergeFindings', () => {
  const raw = { id: 'error-aaa', kind: 'error' as const, title: 't', where: 'w', evidence: {}, score: 5 };
  it('keeps first_seen and state, counts days', () => {
    const a = mergeFindings([], [raw], '2026-12-07', 30);
    const b = mergeFindings(
      a.map((f) => ({ ...f, state: 'proposed' as const })),
      [raw],
      '2026-12-08',
      30,
    );
    expect(b[0]).toMatchObject({
      first_seen: '2026-12-07',
      last_seen: '2026-12-08',
      days_seen: 2,
      state: 'proposed',
    });
  });
  it('reopens a declined finding only after the quiet days', () => {
    const declined: Finding = {
      ...raw,
      first_seen: '2026-11-01',
      last_seen: '2026-11-01',
      days_seen: 1,
      state: 'declined',
      state_at: '2026-11-01',
    };
    expect(mergeFindings([declined], [raw], '2026-11-15', 30)[0]?.state).toBe('declined');
    expect(mergeFindings([declined], [raw], '2026-12-08', 30)[0]?.state).toBe('open');
  });
});

it('the error-log read never asks Vercel for more than the day the Pro plan keeps (FW-C-248)', async () => {
  const { logWindow } = await import('../src/flows/site-improvement.ts');
  expect(logWindow('24h')).toBe('23h');
  expect(logWindow('2d')).toBe('23h');
  expect(logWindow('nonsense')).toBe('23h');
  expect(logWindow('23h')).toBe('23h');
  expect(logWindow('6h')).toBe('6h');
  expect(logWindow('90m')).toBe('90m');
});

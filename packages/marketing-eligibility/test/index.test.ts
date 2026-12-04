import { expect, test } from 'vitest';
import { checkEligibility, type Person, TOUCH_WINDOW_MS } from '../src/index.ts';

const NOW = '2026-12-03T18:00:00.000Z';
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
const DAY = 86400000;
const ok: Person = { consent: 'granted', evidence: { source: 'signup_form', captured_at: ago(30 * DAY) } };
const check = (extra: Partial<Person> = {}, base: Person = ok) =>
  checkEligibility({ ...base, ...extra }, { now: NOW });

test('granted consent with evidence and no history is eligible', () => {
  expect(check()).toEqual({ status: 'eligible', reasons: [] });
});

test('unknown consent and missing or blank evidence hold', () => {
  expect(check({ consent: 'unknown' })).toEqual({ status: 'held', reasons: ['CONSENT_UNKNOWN'] });
  expect(check({ evidence: { source: ' ', captured_at: NOW } }).reasons).toEqual(['EVIDENCE_MISSING']);
  expect(check({}, {})).toEqual({ status: 'held', reasons: ['CONSENT_UNKNOWN', 'EVIDENCE_MISSING'] });
});

test.each([
  ['opt_out', 'OPTED_OUT'],
  ['reply', 'REPLIED'],
  ['complaint', 'COMPLAINED'],
  ['hard_bounce', 'HARD_BOUNCED'],
])('a %s signal suppresses with %s', (kind, code) => {
  expect(check({ signals: [{ kind, at: ago(DAY) }] })).toEqual({ status: 'suppressed', reasons: [code] });
});

test('an unknown signal kind, including a prototype key, is ignored', () => {
  expect(check({ signals: [{ kind: 'open' }, { kind: 'toString' }] }).status).toBe('eligible');
});

test('two lifetime touches suppress; the seven-day window is rolling and fails closed', () => {
  expect(check({ touches: [{ at: ago(90 * DAY) }, { at: ago(30 * DAY) }] }).reasons).toEqual([
    'LIFETIME_CAP',
  ]);
  expect(check({ touches: [{ at: ago(TOUCH_WINDOW_MS - 1) }] }).reasons).toEqual(['RECENT_TOUCH']);
  expect(check({ touches: [{ at: ago(TOUCH_WINDOW_MS) }] }).status).toBe('eligible');
  expect(check({ touches: [{}] }).reasons).toEqual(['RECENT_TOUCH']);
});

test('every reason is listed, sorted, and suppressed wins', () => {
  const r = check({ consent: 'unknown', signals: [{ kind: 'opt_out' }], touches: [{ at: ago(DAY) }] });
  expect(r).toEqual({ status: 'suppressed', reasons: ['CONSENT_UNKNOWN', 'OPTED_OUT', 'RECENT_TOUCH'] });
});

test('frozen input is accepted and an unreadable now is refused', () => {
  expect(checkEligibility(Object.freeze({ ...ok, touches: Object.freeze([]) }), { now: NOW }).status).toBe(
    'eligible',
  );
  expect(() => checkEligibility(ok, { now: 'soon' })).toThrow(TypeError);
});

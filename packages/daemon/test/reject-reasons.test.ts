// FW-C-250: every rejected or gate_blocked draft keeps a reason and a fixed code, and the weekly review
// counts the last 7 days of them by code so the hunts learn which finds get thrown out.
import { describe, expect, it } from 'vitest';
import {
  rejectCodeOf,
  rejectCounts,
  rejectFields,
  rejectLearning,
  rejectView,
} from '../src/flows/reject-reasons.ts';

describe('rejectCodeOf', () => {
  it('folds skip reasons, gate and hold codes and free words into the fixed list', () => {
    expect(rejectCodeOf('wrong_niche')).toBe('off_fit');
    expect(rejectCodeOf('on_frequency')).toBe('already_on_frequency');
    expect(rejectCodeOf('no_event_date: This note is over a week old')).toBe('event_passed');
    expect(rejectCodeOf('send_by_hand')).toBe('no_email');
    expect(rejectCodeOf('dash')).toBe('hard_rule');
    expect(rejectCodeOf('needs_owner')).toBe('owner_declined');
    expect(rejectCodeOf('unspecified')).toBe('owner_declined');
    expect(rejectCodeOf('duplicate')).toBe('duplicate');
    expect(rejectCodeOf('No email, only a contact form')).toBe('no_email');
    expect(rejectCodeOf('no person name, just info@')).toBe('no_person_name');
    expect(rejectCodeOf("It's a brewery")).toBe('off_fit');
    expect(rejectCodeOf('A church group')).toBe('off_fit');
    expect(rejectCodeOf('We already emailed them last month')).toBe('already_contacted');
    expect(rejectCodeOf('The event already happened')).toBe('event_passed');
    expect(rejectCodeOf('Same organizer as yesterday')).toBe('duplicate');
    expect(rejectCodeOf('meh')).toBe('other');
  });
});

describe('rejectFields and rejectView', () => {
  it('keeps the given reason, else the held code, else unspecified', () => {
    expect(rejectFields({}, 'Bar, not a fit')).toEqual({
      reject_reason: 'Bar, not a fit',
      reject_code: 'off_fit',
    });
    expect(rejectFields({ held: 'needs_owner: At draft every item waits.' })).toEqual({
      reject_reason: 'needs_owner',
      reject_code: 'owner_declined',
    });
    expect(rejectFields({})).toEqual({ reject_reason: 'unspecified', reject_code: 'owner_declined' });
  });
  it('shows a gate_blocked draft its first gate code, and works out an older rejected draft', () => {
    const blocked = {
      status: 'gate_blocked',
      gate: { at: 't', blocks: [{ code: 'restricted_region', detail: 'x' }] },
    };
    expect(rejectView(blocked)).toEqual({ reject_reason: 'restricted_region', reject_code: 'not_local' });
    expect(rejectView({ status: 'rejected', held: 'event_passed: gone' })?.reject_code).toBe('event_passed');
    expect(
      rejectView({ status: 'rejected', reject_reason: 'x', reject_code: 'duplicate' })?.reject_code,
    ).toBe('duplicate');
    expect(rejectView({ status: 'waiting_for_owner', held: 'needs_owner: x' })).toBeNull();
  });
});

describe('rejectCounts', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  it('counts the last 7 days by code, rejected and gate_blocked apart', () => {
    const drafts = [
      { status: 'rejected', rejected_at: '2026-12-16T00:00:00.000Z', reject_reason: 'no email' },
      { status: 'rejected', rejected_at: '2026-12-15T00:00:00.000Z', reject_reason: 'A wine bar' },
      { status: 'rejected', rejected_at: '2026-12-14T00:00:00.000Z', held: 'no_event_date: old' },
      { status: 'rejected', rejected_at: '2026-12-01T00:00:00.000Z', reject_reason: 'no email' },
      { status: 'gate_blocked', gate: { at: '2026-12-16T00:00:00.000Z', blocks: [{ code: 'dash' }] } },
      { status: 'waiting_for_owner', created_at: '2026-12-16T00:00:00.000Z' },
    ];
    const c = rejectCounts(drafts, now);
    expect(c.rejected).toEqual({ no_email: 1, off_fit: 1, event_passed: 1 });
    expect(c.gate_blocked).toEqual({ hard_rule: 1 });
    expect(rejectLearning(c)).toBe(
      'In the last 7 days 4 drafts were thrown out (event_passed 1, hard_rule 1, no_email 1, off_fit 1); hunt for fewer of the top kinds.',
    );
    expect(rejectLearning(rejectCounts([], now))).toBeNull();
  });
});

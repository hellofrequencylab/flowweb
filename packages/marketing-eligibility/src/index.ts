// Marketing eligibility (FW-C-211): may a marketing send reach this person? Pure: the caller passes
// the time; nothing reads the clock, the environment, a database or a provider, and nothing is sent.

export type EligibilityStatus = 'eligible' | 'held' | 'suppressed';
export type ReasonCode =
  | 'OPTED_OUT'
  | 'REPLIED'
  | 'COMPLAINED'
  | 'HARD_BOUNCED'
  | 'LIFETIME_CAP'
  | 'RECENT_TOUCH'
  | 'CONSENT_UNKNOWN'
  | 'EVIDENCE_MISSING';

export interface Person {
  /** Only 'granted' is consent; anything else, or nothing, is unknown. */
  consent?: string | undefined;
  /** Where the consent came from; both fields are needed. */
  evidence?: { source?: string; captured_at?: string } | null | undefined;
  signals?: readonly { kind: string; at?: string }[] | undefined;
  /** Past outbound marketing touches. */
  touches?: readonly { at?: string }[] | undefined;
}

export interface EligibilityResult {
  status: EligibilityStatus;
  /** Every reason that applies, sorted; empty only when eligible. */
  reasons: ReasonCode[];
}

export const LIFETIME_TOUCH_CAP = 2;
export const TOUCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const SIGNALS: Readonly<Record<string, ReasonCode>> = {
  opt_out: 'OPTED_OUT',
  reply: 'REPLIED',
  complaint: 'COMPLAINED',
  hard_bounce: 'HARD_BOUNCED',
};
const SUPPRESSING = new Set<ReasonCode>([
  'OPTED_OUT',
  'REPLIED',
  'COMPLAINED',
  'HARD_BOUNCED',
  'LIFETIME_CAP',
]);
const filled = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/** Suppressed beats held beats eligible. A touch whose time cannot be read counts as recent. */
export function checkEligibility(person: Person, opts: { now: string }): EligibilityResult {
  const now = Date.parse(opts.now);
  if (!Number.isFinite(now)) throw new TypeError(`checkEligibility: now is not a readable time: ${opts.now}`);
  const reasons = new Set<ReasonCode>();
  if (person.consent !== 'granted') reasons.add('CONSENT_UNKNOWN');
  const ev = person.evidence;
  if (!ev || !filled(ev.source) || !filled(ev.captured_at)) reasons.add('EVIDENCE_MISSING');
  for (const s of person.signals ?? []) {
    const code = Object.hasOwn(SIGNALS, s.kind) ? SIGNALS[s.kind] : undefined;
    if (code) reasons.add(code);
  }
  const touches = person.touches ?? [];
  if (touches.length >= LIFETIME_TOUCH_CAP) reasons.add('LIFETIME_CAP');
  for (const t of touches) {
    const at = typeof t.at === 'string' ? Date.parse(t.at) : Number.NaN;
    if (!Number.isFinite(at) || now - at < TOUCH_WINDOW_MS) reasons.add('RECENT_TOUCH');
  }
  const sorted = [...reasons].sort();
  const status = sorted.some((r) => SUPPRESSING.has(r)) ? 'suppressed' : sorted.length ? 'held' : 'eligible';
  return { status, reasons: sorted };
}

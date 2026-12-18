// FW-C-250: why a lead draft was thrown out, in a form the hunts can learn from. A rejected draft keeps
// reject_reason (the Owner's words or code, else the code of the hold or gate that held it, else
// 'unspecified') and reject_code, one of a short fixed list. A gate_blocked draft shows its gate code the
// same way. The weekly review counts the last 7 days by reject_code. Plain code, no model.

/** The fixed list a reject reason is folded into. */
export const REJECT_CODES = [
  'no_email',
  'no_person_name',
  'off_fit',
  'not_local',
  'already_contacted',
  'already_on_frequency',
  'do_not_contact',
  'event_passed',
  'duplicate',
  'hard_rule',
  'owner_declined',
  'other',
] as const;
export type RejectCode = (typeof REJECT_CODES)[number];
export const isRejectCode = (v: unknown): v is RejectCode => (REJECT_CODES as readonly unknown[]).includes(v);

/** Longest note the Owner may give with a reject. */
export const MAX_REJECT_NOTE = 500;

type Doc = Record<string, unknown>;
const isObj = (x: unknown): x is Doc => typeof x === 'object' && x !== null && !Array.isArray(x);
const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** Known skip, hold and gate codes, and the reject code each means. */
const KNOWN: Record<string, RejectCode> = {
  wrong_niche: 'off_fit',
  not_a_fit: 'off_fit',
  not_local: 'not_local',
  on_frequency: 'already_on_frequency',
  restricted_region: 'not_local',
  touch_limit: 'already_contacted',
  do_not_contact: 'do_not_contact',
  opted_out: 'do_not_contact',
  event_passed: 'event_passed',
  no_event_date: 'event_passed',
  send_by_hand: 'no_email',
  no_recipient: 'no_email',
  dash: 'hard_rule',
  emoji: 'hard_rule',
  unsourced_number: 'hard_rule',
  midnight: 'hard_rule',
  no_tagged_link: 'hard_rule',
  too_long: 'hard_rule',
  unspecified: 'owner_declined',
  needs_owner: 'owner_declined',
  needs_copilot: 'owner_declined',
};

/** Words in a free-text reason, tried in order; the first match wins. */
const WORDS: [RegExp, RejectCode][] = [
  [/do[\s_-]*not[\s_-]*contact|opted?[\s_-]*out|unsubscrib/, 'do_not_contact'],
  [/already (on|uses|using|a member of|joined) frequency|on frequency/, 'already_on_frequency'],
  [/already (contacted|emailed|reached|messaged|sent|wrote)|contacted (before|already)/, 'already_contacted'],
  [/duplicate|\bdupe\b|same (organizer|person|lead|contact|venue)/, 'duplicate'],
  [/event (has )?(passed|ended|is over)|past event|already happened|no event date/, 'event_passed'],
  [/no[\s_-]*(e-?mail|email address)|without (an )?e-?mail|missing e-?mail|form only/, 'no_email'],
  [/no[\s_-]*(person|contact|first|real)?[\s_-]*name|generic (inbox|address)|info@/, 'no_person_name'],
  [
    /\b(bars?|brewer(y|ies)|brewing|wine(ry|ries)|pubs?|taverns?|church(es)?|ministr(y|ies)|liquor)\b|off[\s_-]*fit|not a fit|wrong niche/,
    'off_fit',
  ],
  [/not[\s_-]*local|out of (the )?(area|region)|too far/, 'not_local'],
];

/** The reject code a reason (a code, a hold or gate code, or the Owner's words) folds into. */
export function rejectCodeOf(reason: string): RejectCode {
  const r = reason.trim().toLowerCase();
  if (isRejectCode(r)) return r;
  const head = r.split(':')[0]?.trim() ?? '';
  if (Object.hasOwn(KNOWN, head)) return KNOWN[head] as RejectCode;
  for (const [re, code] of WORDS) if (re.test(r)) return code;
  return 'other';
}

/** The code of the gate or hold that held a draft: its first gate block, else the part of held before ':'. */
export function heldCodeOf(doc: Doc): string | null {
  const blocks = isObj(doc.gate) && Array.isArray(doc.gate.blocks) ? doc.gate.blocks : [];
  const first = blocks.find((b) => isObj(b) && text(b.code));
  if (isObj(first)) return text(first.code);
  const held = text(doc.held);
  return held ? (text(held.split(':')[0]) ?? null) : null;
}

/** What a rejected draft stores: the given reason, else the held code, else 'unspecified'. */
export function rejectFields(
  doc: Doc,
  given?: string | null,
): { reject_reason: string; reject_code: RejectCode } {
  const reason = text(given)?.slice(0, MAX_REJECT_NOTE) ?? heldCodeOf(doc) ?? 'unspecified';
  return { reject_reason: reason, reject_code: rejectCodeOf(reason) };
}

/** A draft's reject reason and code: stored on a rejected one, worked out for an older or gate_blocked one. */
export function rejectView(doc: Doc): { reject_reason: string; reject_code: RejectCode } | null {
  if (doc.status !== 'rejected' && doc.status !== 'gate_blocked') return null;
  const stored = doc.status === 'rejected' ? text(doc.reject_reason) : null;
  const f = rejectFields(doc, stored);
  return {
    reject_reason: f.reject_reason,
    reject_code: isRejectCode(doc.reject_code) ? doc.reject_code : f.reject_code,
  };
}

export type RejectCounts = {
  since: string;
  days: number;
  rejected: Partial<Record<RejectCode, number>>;
  gate_blocked: Partial<Record<RejectCode, number>>;
};

/** Rejected drafts (by rejected_at) and gate_blocked ones (by when the gate ran) of the last `days`, by code. */
export function rejectCounts(drafts: Doc[], now = new Date(), days = 7): RejectCounts {
  const since = now.getTime() - days * 86_400_000;
  const out: RejectCounts = { since: new Date(since).toISOString(), days, rejected: {}, gate_blocked: {} };
  for (const d of drafts) {
    const v = rejectView(d);
    if (!v) continue;
    const gateAt = isObj(d.gate) ? text(d.gate.at) : null;
    const at = Date.parse(
      (d.status === 'rejected' ? text(d.rejected_at) : (gateAt ?? text(d.created_at))) ?? '',
    );
    if (!Number.isFinite(at) || at < since || at > now.getTime()) continue;
    const bucket = d.status === 'rejected' ? out.rejected : out.gate_blocked;
    bucket[v.reject_code] = (bucket[v.reject_code] ?? 0) + 1;
  }
  return out;
}

/** One learning line for the hunts, or null when nothing was thrown out this week. */
export function rejectLearning(c: RejectCounts): string | null {
  const all: Partial<Record<RejectCode, number>> = { ...c.rejected };
  for (const [k, n] of Object.entries(c.gate_blocked))
    all[k as RejectCode] = (all[k as RejectCode] ?? 0) + (n ?? 0);
  const list = Object.entries(all).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0) || a[0].localeCompare(b[0]));
  const total = list.reduce((n, [, x]) => n + (x ?? 0), 0);
  if (total === 0) return null;
  return `In the last ${c.days} days ${total} drafts were thrown out (${list.map(([k, n]) => `${k} ${n}`).join(', ')}); hunt for fewer of the top kinds.`;
}

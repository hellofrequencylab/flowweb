// Aikido 1579651690: every signed-in person reaches Claude on the site's own key (setup assistant, Kevin, first
// run), so each of those calls takes a slot here first. Per person: 6 a minute and 60 an hour. Per server
// instance: 120 a minute across everyone, so one busy account cannot spend the whole budget. The counts live
// in this instance's memory, like the Writer's Block limit beside it; a limit kept in the database for every
// instance at once needs a migration, which is the Owner's (docs/decisions/C1-security-scan-2026-12-28.md).

export const AI_LIMITS = Object.freeze({ perMinute: 6, perHour: 60, instancePerMinute: 120 });

const minutes = new Map();
const hours = new Map();
let minuteWindow = -1;
let hourWindow = -1;
let instanceCount = 0;

/** Takes one model call for `who` (a user id), or answers false when a limit is reached. */
export function takeAiSlot(who, now = Date.now()) {
  const key = typeof who === 'string' && who ? who : 'anonymous';
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  if (minute !== minuteWindow) {
    minuteWindow = minute;
    instanceCount = 0;
    minutes.clear();
  }
  if (hour !== hourWindow) {
    hourWindow = hour;
    hours.clear();
  }
  const m = minutes.get(key) ?? 0;
  const h = hours.get(key) ?? 0;
  if (m >= AI_LIMITS.perMinute || h >= AI_LIMITS.perHour || instanceCount >= AI_LIMITS.instancePerMinute)
    return false;
  minutes.set(key, m + 1);
  hours.set(key, h + 1);
  instanceCount += 1;
  return true;
}

/** The 429 body a refused call answers with. */
export const AI_RATE_LIMITED = {
  error: { code: 'rate_limited', message: 'That is a lot of questions at once. Try again in a minute.' },
};

// The changes the Owner may ask for from the hosted site, and how the relay applies them.
//
// The site stores a request (fw_requests); the relay on the Owner's machine takes it and calls the
// matching fwd route with the CLI token. Draft changes (edit, reject, AI rewrite, mark, approve), the
// flow controls (on, off, run now, the Draft or Copilot dial, Supervisor pause and resume, and from FW-C-115
// rename, note, archive and restore), hunts and
// do-not-contact exist here (FW-C-062), the morning run time and people a day (FW-C-063), and from FW-C-118
// the switch for links to Frequency's funnel pages (links.funnels). A request can never set Autopilot, send anything, release the
// kill switch, or change a budget or a policy. Approving only hands a draft to the outbox; Core never
// sends. Pure functions, tested.

import { KEVIN_MODELS, looksLikeSecret } from './assistant.mjs';
import { siteFwdCallFor, siteRequestOf } from './sites.mjs';

const FLOW = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DRAFT = /^[A-Za-z0-9_-]{1,100}$/;
const EMAIL_QUEUE = 'email-queue';
const EMAIL_ASSET = /^[a-z0-9-]{1,48}$/;
const MAX_FIELD = 20_000;
const MAX_INSTRUCTION = 2_000;

const ACTIONS = {
  edit: 'draft.edit',
  reject: 'draft.reject',
  rewrite: 'draft.rewrite',
  mark: 'draft.mark',
  approve: 'draft.approve',
};
const HUNT = /^hnt_[a-f0-9]{4,32}$/;
const HUNT_FIELDS = ['name', 'looking_for', 'region', 'areas', 'links', 'every_days', 'max_sends', 'build'];
/** The stops the site may set. Autopilot binds to a confirm hash and is set on the Owner's machine. */
const SITE_STOPS = ['draft', 'copilot'];
const OUTCOMES = ['sent', 'replied', 'declined'];
const SKIP_REASONS = ['wrong_niche', 'not_local', 'not_a_fit', 'on_frequency'];
/** FW-C-250: a reject may also name one of fwd's reject codes (packages/daemon/src/flows/reject-reasons.ts). */
const REJECT_CODES = ['no_email', 'no_person_name', 'off_fit', 'already_contacted', 'already_on_frequency',
  'do_not_contact', 'event_passed', 'duplicate', 'hard_rule', 'owner_declined', 'other'];
const REJECT_REASONS = [...SKIP_REASONS, ...REJECT_CODES];
const MAX_REJECT_NOTE = 500;
/** FW-C-095: the email sender's settings, checked as fwd and senders/email.mjs check them. Never a password. */
const SENDER_SECRET = /password|secret|token|^pass$/i;
const SENDER_BOX = /^[a-z][a-z0-9_]{0,19}$/;
const SENDER_ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function senderPayload(b) {
  if (Object.keys(b).some((k) => SENDER_SECRET.test(k))) return { error: 'passwords stay in the keychain' };
  const boxes = Array.isArray(b.mailboxes) ? b.mailboxes : [];
  if (boxes.length < 1 || boxes.length > 3) return { error: 'give one to three mailboxes' };
  const mailboxes = [];
  for (const m of boxes) {
    const x = m && typeof m === 'object' ? m : {};
    if (Object.keys(x).some((k) => SENDER_SECRET.test(k))) return { error: 'passwords stay in the keychain' };
    const key = typeof x.key === 'string' ? x.key : '';
    const address = typeof x.address === 'string' ? x.address.trim() : '';
    const name = typeof x.name === 'string' ? x.name.trim().slice(0, 100) : '';
    if (!SENDER_BOX.test(key) || mailboxes.some((y) => y.key === key)) return { error: 'bad or repeated mailbox key' };
    if (!SENDER_ADDRESS.test(address)) return { error: 'a mailbox needs an email address' };
    mailboxes.push({ key, address, name });
  }
  const postal = typeof b.postal === 'string' ? b.postal.trim() : '';
  if (!postal || postal.length > 300) return { error: 'a postal address is required' };
  if (!whole(b.daily_cap, 1, 40) || !whole(b.per_pass, 1, 5)) return { error: 'daily_cap is 1 to 40, per_pass 1 to 5' };
  const h = b.hours && typeof b.hours === 'object' ? b.hours : {};
  if (!whole(h.start, 0, 23) || !whole(h.end, 1, 24) || h.end <= h.start) return { error: 'bad sending hours' };
  const days = Array.isArray(h.days) ? h.days : [];
  if (days.length === 0 || !days.every((d) => whole(d, 0, 6))) return { error: 'pick at least one day' };
  const hours = { start: h.start, end: h.end, days: [...new Set(days)].sort((x, y) => x - y) };
  return { payload: { mailboxes, postal, daily_cap: b.daily_cap, per_pass: b.per_pass, hours } };
}

/** FW-C-087: a project's brief (the five answers) and its labels, from Settings. */
const PROJECT = /^[A-Za-z0-9_-]{1,100}$/;
const BRIEF_KEYS = ['what', 'who', 'voice', 'never', 'done'];
const BRIEF_MAX = 1000;
const LABEL_MAX = 64;
function projectPayload(action, b) {
  if (action === 'brief') {
    const payload = {};
    for (const k of BRIEF_KEYS) {
      const v = text(b[k]);
      if (!v) return { error: `the brief needs an answer for ${k}` };
      if (v.length > BRIEF_MAX) return { error: `${k} is at most ${BRIEF_MAX} characters` };
      payload[k] = v;
    }
    return { payload };
  }
  const payload = {};
  for (const k of ['brand', 'category']) {
    if (b[k] === undefined) continue;
    if (b[k] !== null && typeof b[k] !== 'string') return { error: `${k} must be text` };
    const v = b[k] === null ? null : b[k].trim();
    if (v && v.length > LABEL_MAX) return { error: `${k} is at most ${LABEL_MAX} characters` };
    payload[k] = v || null;
  }
  if (Object.keys(payload).length === 0) return { error: 'give a brand, a category or both' };
  return { payload };
}

/** FW-C-118: funnel links on, off, or null to hand the choice back to the Mac's env var and flow configs. */
const FUNNELS = [true, false, null];
// FW-C-123: an agent's name (up to 40) or voice (up to 200); null restores the default.
const TEAM_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
function teamPayload(p) {
  if (!TEAM_KEY.test(String(p.team ?? '')) || !TEAM_KEY.test(String(p.role ?? ''))) return { error: 'unknown team or agent' };
  const payload = { team: p.team, role: p.role };
  for (const [f, max] of [['name', 40], ['voice', 200]]) {
    if (!(f in p)) continue;
    const v = p[f];
    if (v !== null && (typeof v !== 'string' || !v.trim() || v.trim().length > max))
      return { error: `${f} must be text of 1 to ${max} characters, or null` };
    payload[f] = v === null ? null : v.trim();
  }
  if ('enabled' in p) {
    if (typeof p.enabled !== 'boolean') return { error: 'enabled must be a boolean' };
    payload.enabled = p.enabled;
  }
  for (const field of ['title', 'reports_to', 'settings']) {
    if (!(field in p)) continue;
    const value = p[field];
    if (field === 'title' && (typeof value !== 'string' || !value.trim() || value.trim().length > 80))
      return { error: 'title must contain 1 to 80 characters' };
    if (field === 'reports_to' && value !== null && (typeof value !== 'string' || !TEAM_KEY.test(value)))
      return { error: 'unknown reporting role' };
    if (field === 'settings') {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length)
        return { error: 'send member settings' };
      const limits = new Map([['name', 40], ['voice', 200], ['theme', 80]]);
      for (const [key, entry] of Object.entries(value)) {
        const max = limits.get(key);
        if (max === undefined || (entry !== null && (typeof entry !== 'string' || !entry.trim() || entry.trim().length > max)))
          return { error: 'invalid member settings' };
      }
    }
    payload[field] = value;
  }
  if ('setup' in p) {
    const setup = p.setup;
    if (Object.keys(p).length !== 3 || !setup || typeof setup !== 'object' || Array.isArray(setup) ||
        !['brief', 'profile', 'mood', 'undo'].includes(setup.kind) ||
        !Number.isSafeInteger(setup.revision) || setup.revision < 0 ||
        Buffer.byteLength(JSON.stringify(setup), 'utf8') > 60000)
      return { error: 'invalid Team setup change' };
    payload.setup = setup;
  }
  if ('assign_flow' in p) {
    if (Object.keys(payload).length !== 2 || typeof p.assign_flow !== 'string' || !FLOW.test(p.assign_flow))
      return { error: 'send one valid flow assignment' };
    payload.assign_flow = p.assign_flow;
  }
  // FW-C-229: who holds the seat, on its own.
  if ('holder' in p) {
    if (Object.keys(payload).length !== 2 || !['agent', 'person', 'remote', 'firm'].includes(p.holder))
      return { error: 'a seat is held by an agent, a person, a remote person or a firm' };
    payload.holder = p.holder;
  }
  // FW-C-230: where the seat sits (Shared Staff or not) and its apps, alone or with title, enabled, reports_to.
  if ('seat' in p) {
    const s = p.seat;
    if (Object.keys(payload).some((k) => !['team', 'role', 'title', 'enabled', 'reports_to'].includes(k)) ||
        !s || typeof s !== 'object' || Array.isArray(s) || !Object.keys(s).length ||
        Object.keys(s).some((k) => k !== 'room' && k !== 'apps') ||
        ('room' in s && s.room !== null && s.room !== 'staff') ||
        ('apps' in s && (!Array.isArray(s.apps) || s.apps.length > 1 || s.apps.some((a) => a !== 'writers-block'))))
      return { error: "send a seat's room (staff or null) and its apps" };
    payload.seat = s;
  }
  // FW-C-228: a to-do for this seat (new: { name, due?, run? }; edit: { id, name?, due?, done?, remove?, run? }).
  if ('task' in p) {
    const t = p.task;
    if (Object.keys(payload).length !== 2 || !t || typeof t !== 'object' || Array.isArray(t) ||
        Object.keys(t).some((k) => !['id', 'name', 'due', 'done', 'remove', 'run'].includes(k)) ||
        ('id' in t && (typeof t.id !== 'string' || !/^t-[a-z0-9]{6,24}$/.test(t.id))) ||
        (!('id' in t) && typeof t.name !== 'string') ||
        ('name' in t && (typeof t.name !== 'string' || !t.name.trim() || t.name.trim().length > 200)) ||
        ('due' in t && t.due !== null && (typeof t.due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.due))) ||
        ('done' in t && typeof t.done !== 'boolean') ||
        ('remove' in t && t.remove !== true) ||
        // FW-C-231: run it now, on the Owner's machine, with the seat's agent.
        ('run' in t && (t.run !== true || t.remove === true || t.done === true)))
      return { error: 'send one valid to-do change' };
    payload.task = t;
  }
  // FW-C-233: the seat's daily duty, on its own ({ name, time, days, on, notes } or { remove: true }; FW-C-279 days).
  if ('duty' in p) {
    const d = p.duty;
    if (Object.keys(payload).length !== 2 || !d || typeof d !== 'object' || Array.isArray(d) ||
        !Object.keys(d).length || Object.keys(d).some((k) => !['name', 'time', 'on', 'days', 'notes', 'remove'].includes(k)) ||
        ('remove' in d && (d.remove !== true || Object.keys(d).length !== 1)) ||
        ('name' in d && (typeof d.name !== 'string' || !d.name.trim() || d.name.trim().length > 200)) ||
        ('time' in d && (typeof d.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time))) ||
        ('on' in d && typeof d.on !== 'boolean') ||
        ('days' in d && d.days !== null && (!Array.isArray(d.days) || !d.days.length || d.days.some((x) => !['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].includes(x)))) ||
        ('notes' in d && d.notes !== null && (typeof d.notes !== 'string' || d.notes.length > 4000)))
      return { error: 'send one valid duty change' };
    payload.duty = d;
  }
  // FW-C-241: the seat's personality, on its own (null clears it). fwd checks the archetype list and screens text.
  if ('persona' in p) {
    const v = p.persona;
    const text = { catchphrase: 80, pet_peeve: 120, focus: 300, avoid: 300, success: 300 };
    if (Object.keys(payload).length !== 2 ||
        (v !== null && (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length ||
          Object.keys(v).some((k) => !['archetype', 'dial', 'hired', ...Object.keys(text)].includes(k)) ||
          ('archetype' in v && (typeof v.archetype !== 'string' || !/^[a-z]{3,12}$/.test(v.archetype))) ||
          ('dial' in v && !['straight', 'house', 'theatrical'].includes(v.dial)) ||
          ('hired' in v && v.hired !== true) ||
          Object.entries(text).some(([k, max]) => k in v && v[k] !== null && (typeof v[k] !== 'string' || v[k].trim().length > max)))))
      return { error: 'send one valid personality change' };
    payload.persona = v;
  }
  // FW-C-235: the morning brief, on the CEO's seat only ({ on, chiefs_at, ceo_at }).
  if ('rollup' in p) {
    const r = p.rollup;
    const hhmm = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
    if (Object.keys(payload).length !== 2 || p.role !== 'ceo' || !r || typeof r !== 'object' || Array.isArray(r) ||
        !Object.keys(r).length || Object.keys(r).some((k) => !['on', 'chiefs_at', 'ceo_at'].includes(k)) ||
        ('on' in r && typeof r.on !== 'boolean') ||
        ('chiefs_at' in r && !hhmm(r.chiefs_at)) || ('ceo_at' in r && !hhmm(r.ceo_at)))
      return { error: 'send one valid morning brief change' };
    payload.rollup = r;
  }
  // FW-C-236: the CEO hands a direction to seats ({ direction, work: [{ role, task }] }, one to five parts).
  if ('dispatch' in p) {
    const d = p.dispatch;
    const work = Array.isArray(d?.work) ? d.work : null;
    if (Object.keys(payload).length !== 2 || p.role !== 'ceo' || !d || typeof d !== 'object' || Array.isArray(d) ||
        Object.keys(d).some((k) => k !== 'direction' && k !== 'work') ||
        typeof d.direction !== 'string' || !d.direction.trim() || d.direction.trim().length > 500 ||
        !work || !work.length || work.length > 5 ||
        work.some((x) => !x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some((k) => k !== 'role' && k !== 'task') ||
          !TEAM_KEY.test(String(x.role ?? '')) || x.role === 'ceo' ||
          typeof x.task !== 'string' || !x.task.trim() || x.task.trim().length > 200))
      return { error: 'send one valid piece of work to hand out' };
    payload.dispatch = d;
  }
  // FW-C-239: a seat's standing goal: start one, the Owner's verdict on its proposal, or stop or wake it.
  if ('goal' in p) {
    const g = p.goal;
    const keys = g && typeof g === 'object' && !Array.isArray(g) ? Object.keys(g) : null;
    const idOk = keys?.includes('id') && typeof g.id === 'string' && /^g-[a-z0-9]{1,40}$/.test(g.id);
    const ok =
      keys &&
      (keys.length === 1 && keys[0] === 'goal'
        ? typeof g.goal === 'string' && g.goal.trim() && g.goal.trim().length <= 300
        : idOk &&
          ((keys.length === 2 && (g.stop === true || g.wake === true)) ||
            (keys.every((k) => ['id', 'verdict', 'reason'].includes(k)) &&
              (g.verdict === 'approve' || g.verdict === 'reject') &&
              (!('reason' in g) || g.reason === null || (typeof g.reason === 'string' && g.reason.length <= 500)))));
    if (Object.keys(payload).length !== 2 || !ok) return { error: 'send one valid goal change' };
    payload.goal = g;
  }
  if (Object.keys(payload).length === 2) return { error: 'send a member update' };
  return { payload };
}

/** FW-C-086: the AI accounts a flow may use. Only which one; the key stays on the Owner's machine. */
const AI_ACCOUNTS = ['claude_plan', 'anthropic_key', 'chatgpt_plan', 'openai_key'];

/**
 * The request a site call asks for, or null when the path is not a draft change.
 * Answers { error } for a draft change with bad input.
 */
export function draftRequestOf(method, path, body) {
  const m = /^\/supervisor\/flows\/([^/]+)\/drafts\/([^/]+)\/(edit|reject|rewrite|mark|approve)$/.exec(path);
  if (!m || method !== 'POST') return null;
  const [, flow, draftId, action] = m;
  if (!FLOW.test(flow) || !DRAFT.test(draftId)) return { error: 'unknown flow or draft' };
  const b = body && typeof body === 'object' ? body : {};
  const payload = {};
  if (action === 'edit') {
    for (const f of ['subject', 'body']) {
      if (b[f] === undefined) continue;
      if (typeof b[f] !== 'string') return { error: `${f} must be text` };
      if (b[f].length > MAX_FIELD) return { error: `${f} is longer than ${MAX_FIELD} characters` };
      payload[f] = b[f];
    }
    if (Object.keys(payload).length === 0) return { error: 'give a subject, a body or both' };
    if (payload.body !== undefined && payload.body.trim() === '') return { error: 'body cannot be empty' };
  }
  if (action === 'rewrite') {
    const i = typeof b.instruction === 'string' ? b.instruction.trim() : '';
    if (i === '') return { error: 'say how to rewrite it' };
    if (i.length > MAX_INSTRUCTION) return { error: `the instruction is longer than ${MAX_INSTRUCTION} characters` };
    payload.instruction = i;
    // The editor's unsaved text, when the Owner is mid-edit: that is what gets rewritten.
    for (const f of ['subject', 'body']) {
      if (typeof b[f] !== 'string') continue;
      if (b[f].length > MAX_FIELD) return { error: `${f} is longer than ${MAX_FIELD} characters` };
      payload[f] = b[f];
    }
  }
  if (action === 'mark') {
    if (!OUTCOMES.includes(b.outcome)) return { error: `outcome must be one of ${OUTCOMES.join(', ')}` };
    payload.outcome = b.outcome;
  }
  // FW-C-105: a skip from Today carries its reason to fwd. FW-C-250: so does a reject code, and a note in
  // the Owner's words; fwd keeps them on the draft so the hunts learn what gets thrown out.
  if (action === 'reject' && b.reason !== undefined) {
    if (!REJECT_REASONS.includes(b.reason)) return { error: `reason must be one of ${REJECT_REASONS.join(', ')}` };
    payload.reason = b.reason;
  }
  if (action === 'reject' && b.note !== undefined) {
    const note = text(b.note);
    if (!note || note.length > MAX_REJECT_NOTE) return { error: `a note is 1 to ${MAX_REJECT_NOTE} characters` };
    if (looksLikeSecret(note)) return { error: 'that note looks like a secret' };
    payload.note = note;
  }
  return { kind: ACTIONS[action], flow, draft_id: draftId, payload };
}

/** The flow controls, by the last part of /supervisor/flows/{key}/<action>. */
const FLOW_ACTIONS = { enable: 'flow.enable', disable: 'flow.disable', run: 'flow.run', dial: 'flow.dial' };

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** FW-C-115: a flow's name and note, checked as fwd checks them; null or '' clears one. */
const FLOW_NAME_MAX = 80;
const FLOW_NOTE_MAX = 500;
function editPayload(b) {
  const payload = {};
  for (const [k, max] of [
    ['name', FLOW_NAME_MAX],
    ['note', FLOW_NOTE_MAX],
  ]) {
    if (!(k in b)) continue;
    if (b[k] === null || b[k] === '') payload[k] = null;
    else {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this strips.
      const v = typeof b[k] === 'string' ? b[k].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
      if (!v || v.length > max) return { error: `${k} must be text of 1 to ${max} characters` };
      payload[k] = v;
    }
  }
  return Object.keys(payload).length ? { payload } : { error: 'give a name or a note' };
}

/** FW-C-168: one decision on a weekly review proposal: which one, and accept or decline. */
function decisionPayload(b) {
  const ok = b && typeof b === 'object' && /^shf_[0-9a-f]{12}$/.test(b.id ?? '');
  if (!ok) return { error: 'unknown proposal' };
  if (b.decision !== 'accept' && b.decision !== 'decline') return { error: 'decision must be accept or decline' };
  return { payload: { id: b.id, decision: b.decision } };
}

/**
 * FW-C-156: a targeting edit: playbook lines, the line before the link, and each niche's angles. Only the
 * shape and the sizes are checked here; fwd checks the rest and is the one that saves.
 */
const PLAYBOOK_LINES = ['seek', 'signals', 'where', 'queries', 'skip', 'rank', 'record', 'note'];
function targetingPayload(b) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(b)) return { error: 'give the lines to change' };
  const payload = {};
  if (b.playbook !== undefined) {
    if (!isObj(b.playbook)) return { error: 'playbook must be an object' };
    payload.playbook = {};
    for (const [k, v] of Object.entries(b.playbook)) {
      if (!PLAYBOOK_LINES.includes(k)) return { error: `playbook has no line named ${k}` };
      if (typeof v !== 'string' || v.length > 1200) return { error: `${k} must be text of at most 1200 characters` };
      payload.playbook[k] = v;
    }
  }
  if (b.link_line !== undefined) {
    if (typeof b.link_line !== 'string' || b.link_line.length > 200)
      return { error: 'the line before the link must be text of at most 200 characters' };
    payload.link_line = b.link_line;
  }
  if (b.niches !== undefined) {
    if (!isObj(b.niches)) return { error: 'niches must be an object' };
    payload.niches = {};
    for (const [id, n] of Object.entries(b.niches)) {
      if (!/^[a-z0-9_-]{1,48}$/.test(id) || !isObj(n) || !Array.isArray(n.angles) || n.angles.length > 8)
        return { error: 'each niche needs a list of at most 8 angles' };
      const angles = [];
      for (const a of n.angles) {
        const line = isObj(a) ? a.line : a;
        if (typeof line !== 'string' || line.length > 300) return { error: 'an angle must be text of at most 300 characters' };
        angles.push(isObj(a) && typeof a.key === 'string' ? { key: a.key, line } : { line });
      }
      payload.niches[id] = { angles };
    }
  }
  return Object.keys(payload).length ? { payload } : { error: 'give the lines to change' };
}

/** FW-C-124: a new copy of a flow (FW-C-121): a name, a note and a slug, each optional; fwd picks a free slug. */
const COPY_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
function copyPayload(b) {
  const payload = {};
  for (const [k, max] of [
    ['name', FLOW_NAME_MAX],
    ['note', FLOW_NOTE_MAX],
  ]) {
    if (b[k] === undefined || b[k] === null || b[k] === '') continue;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this strips.
    const v = typeof b[k] === 'string' ? b[k].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    if (!v || v.length > max) return { error: `${k} must be text of 1 to ${max} characters` };
    payload[k] = v;
  }
  if (b.slug !== undefined && b.slug !== null && b.slug !== '') {
    if (typeof b.slug !== 'string' || b.slug.length > 30 || !COPY_SLUG.test(b.slug))
      return { error: 'slug must be lowercase letters and digits, with single dashes' };
    payload.slug = b.slug;
  }
  // FW-C-165: a built profile to make the copy from. fwd checks that the flow ships it.
  if (b.profile !== undefined && b.profile !== null && b.profile !== '') {
    if (typeof b.profile !== 'string' || b.profile.length > 30 || !COPY_SLUG.test(b.profile))
      return { error: 'profile must be lowercase letters and digits, with single dashes' };
    payload.profile = b.profile;
  }
  return { payload };
}

/** FW-C-063: the morning run time and the people a day, checked the way fwd checks them. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PER_DAY = (v) => Number.isInteger(v) && v >= 1 && v <= 25;
function tuningPayload(action, b) {
  if (action === 'schedule') {
    if (!TIME.test(String(b.time ?? ''))) return { error: 'time must be HH:MM' };
    if (b.days !== 'daily' && b.days !== 'weekdays') return { error: 'days must be daily or weekdays' };
    return { payload: { time: b.time, days: b.days } };
  }
  const min = b.min ?? 1;
  const max = b.max ?? 25;
  if (![b.per_day, min, max].every(PER_DAY)) return { error: 'leads per day must be a whole number from 1 to 25' };
  if (min > b.per_day || b.per_day > max) return { error: 'min must be at most per_day, and per_day at most max' };
  return { payload: { per_day: b.per_day, auto: b.auto === true, min, max } };
}

/** A hunt's fields as the Owner sent them, in their order; fwd checks the values. */
function huntPayload(b) {
  const payload = {};
  for (const [k, v] of Object.entries(b)) if (HUNT_FIELDS.includes(k)) payload[k] = v;
  if (!text(payload.name) || !text(payload.looking_for) || !text(payload.region))
    return { error: 'a hunt needs a name, what to look for and a region' };
  if (JSON.stringify(payload).length > MAX_FIELD) return { error: 'that hunt is too long' };
  return { payload };
}

/** FW-C-151: the paired Owner may stage one opted-in Email Studio template, never send it. */
function emailQueueDraftPayload(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'email draft must be an object' };
  const allowed = new Set(['asset', 'subject', 'preheader', 'body', 'audience']);
  if (Object.keys(b).some((k) => !allowed.has(k))) return { error: 'email draft has an unsupported field' };

  if (typeof b.asset !== 'string' || !EMAIL_ASSET.test(b.asset))
    return { error: 'asset must be 1-48 lowercase letters, digits or hyphens' };
  if (typeof b.subject !== 'string' || !b.subject.trim() || b.subject.length > 200)
    return { error: 'subject must be text of 1 to 200 characters' };
  if (
    b.preheader !== undefined &&
    (typeof b.preheader !== 'string' || !b.preheader.trim() || b.preheader.length > 200)
  )
    return { error: 'preheader must be text of 1 to 200 characters' };
  if (typeof b.body !== 'string' || !b.body.trim() || b.body.length > 10_000)
    return { error: 'body must be text of 1 to 10000 characters' };
  if (b.audience !== 'subscribed_members')
    return { error: 'audience must be subscribed_members' };

  const payload = {
    asset: b.asset,
    subject: b.subject,
    ...(b.preheader === undefined ? {} : { preheader: b.preheader }),
    body: b.body,
    audience: b.audience,
  };
  return { payload };
}

/** FW-C-167: the Owner's "How I write" note. fwd checks it again and is the one that saves. */
function voicePayload(b) {
  const note = b && typeof b === 'object' ? b.note : undefined;
  if (typeof note !== 'string') return { error: 'note must be text' };
  if (note.length > 2000) return { error: 'the note is longer than 2000 characters' };
  if (/[\u2013\u2014]/.test(note)) return { error: 'the note has an em or en dash; use a comma or a new sentence' };
  if (/midnight/i.test(note)) return { error: 'the note may not use the word "Midnight"' };
  return { payload: { note } };
}

/**
 * FW-C-169: a Settings save for Kevin and the pages. Unknown keys, an unlisted model and key-shaped
 * instructions are refused here; fwd checks it all again and is the one that saves.
 */
const SITE_BASE = 'neighborhood-activation';
function siteSettingsPayload(b) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const known = (o, keys) => o === undefined || (isObj(o) && Object.keys(o).every((k) => keys.includes(k)));
  if (!isObj(b) || !Object.keys(b).length || !known(b, ['kevin', 'interface']))
    return { error: 'give kevin or interface settings' };
  if (!known(b.kevin, ['model', 'instructions']) || !known(b.interface, ['home', 'sections']))
    return { error: 'kevin takes model and instructions; interface takes home and sections' };
  const { model, instructions = '' } = b.kevin ?? {};
  if (model != null && !KEVIN_MODELS.some((m) => m.id === model)) return { error: 'that model is not one Kevin can use' };
  if (typeof instructions !== 'string' || instructions.length > 1500)
    return { error: 'instructions must be text of at most 1500 characters' };
  if (looksLikeSecret(instructions))
    return { error: 'That looks like a key, so it was not saved. Keys never go in instructions.' };
  return { payload: b };
}

/**
 * FW-C-286: a Settings save for the model on the Owner's own machine: its address, its name and the small
 * jobs it does (none means off). Unknown keys, an address that carries a sign-in and anything key-shaped
 * are refused here; fwd checks it all again and is the one that saves.
 */
const LOCAL_AI_STEPS = ['reply', 'intake', 'rewrite'];
const LOCAL_AI_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
function localAiPayload(b) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(b) || Object.keys(b).some((k) => !['url', 'model', 'steps', 'extra'].includes(k)))
    return { error: 'local AI takes url, model, steps and extra' };
  const { url, model, steps, extra } = b;
  let at = null;
  try {
    at = typeof url === 'string' && url.length <= 200 ? new URL(url) : null;
  } catch {
    at = null;
  }
  if (!at || !/^https?:\/\//i.test(url) || !/^https?:$/.test(at.protocol))
    return { error: 'the server address must start with http:// or https:// and be at most 200 characters' };
  if (at.username || at.password) return { error: 'the server address may not carry a user name or password' };
  if (typeof model !== 'string' || !LOCAL_AI_MODEL.test(model))
    return { error: 'the model must be a name such as qwen3.5:4b, at most 120 characters' };
  if (!Array.isArray(steps) || steps.length > LOCAL_AI_STEPS.length || steps.some((s) => !LOCAL_AI_STEPS.includes(s)) || new Set(steps).size !== steps.length)
    return { error: `steps must be a list of ${LOCAL_AI_STEPS.join(', ')}` };
  const pairs = extra === undefined ? [] : isObj(extra) ? Object.entries(extra) : null;
  const plain = (v) => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 200);
  if (!pairs || pairs.length > 8 || pairs.some(([k, v]) => !/^[a-z][a-z0-9_]{0,39}$/.test(k) || !plain(v)))
    return { error: 'extra must be at most 8 plain options, each text, a number or true or false' };
  if ([url, model, ...pairs.flat()].some((v) => typeof v === 'string' && looksLikeSecret(v)))
    return { error: 'That looks like a key, so it was not saved. Keys never go in these settings.' };
  return { payload: { url, model, steps, ...(extra === undefined ? {} : { extra }) } };
}

/**
 * The request a site call asks for (FW-C-062): { kind, flow, draft_id, payload }, { error } for a
 * known control with bad input, or null when the path is not one the site may ask for.
 */
export function requestOf(method, path, body) {
  const b = body && typeof body === 'object' ? body : {};
  const drafted = draftRequestOf(method, path, b);
  if (drafted) return drafted;
  // FW-C-252: Undo for a skip rides flow.edit with payload { draft_restore }: no new kind, no migration.
  const restore = /^\/supervisor\/flows\/([^/]+)\/drafts\/([^/]+)\/restore$/.exec(path);
  if (restore) {
    if (method !== 'POST') return null;
    if (!FLOW.test(restore[1]) || !DRAFT.test(restore[2])) return { error: 'unknown flow or draft' };
    return { kind: 'flow.edit', flow: restore[1], draft_id: null, payload: { draft_restore: restore[2] } };
  }
  // FW-C-182: a person's playground, a proposal or a comment on a client site.
  const site = siteRequestOf(method, path, b);
  if (site) return site;
  const emailQueueDraft = /^\/flows\/([^/]+)\/drafts$/.exec(path);
  if (emailQueueDraft) {
    if (method !== 'POST') return null;
    if (emailQueueDraft[1] !== EMAIL_QUEUE) return null;
    const e = emailQueueDraftPayload(b);
    return e.error
      ? e
      : { kind: 'email-queue.stage', flow: EMAIL_QUEUE, draft_id: null, payload: e.payload };
  }
  const sup = /^\/supervisor\/(pause|resume)$/.exec(path);
  if (sup) return method === 'POST' ? { kind: `supervisor.${sup[1]}`, flow: 'all', draft_id: null, payload: {} } : null;
  const tune = /^\/supervisor\/flows\/([^/]+)\/(schedule|intensity)$/.exec(path);
  if (tune) {
    if (method !== 'POST') return null;
    if (!FLOW.test(tune[1])) return { error: 'unknown flow' };
    if (tune[1] === EMAIL_QUEUE && tune[2] === 'schedule')
      return { error: 'Email Studio drafts cannot be scheduled' };
    const t = tuningPayload(tune[2], b);
    return t.error ? t : { kind: `flow.${tune[2]}`, flow: tune[1], draft_id: null, payload: t.payload };
  }
  if (path === '/supervisor/funnels-live') {
    if (method !== 'POST') return null;
    if (!FUNNELS.includes(b.live)) return { error: 'live must be true, false or null' };
    return { kind: 'links.funnels', flow: 'all', draft_id: null, payload: { live: b.live } };
  }
  const team = /^\/team\/([^/]+)\/([^/]+)$/.exec(path);
  if (team) {
    if (method !== 'POST') return null;
    const t = teamPayload({ team: team[1], role: team[2], ...pick(b, ['name', 'voice', 'settings', 'enabled', 'reports_to', 'title', 'assign_flow', 'setup', 'task', 'holder', 'seat', 'duty', 'rollup', 'dispatch', 'persona', 'goal']) });
    return t.error ? t : { kind: 'team.edit', flow: 'all', draft_id: null, payload: t.payload };
  }
  if (path === '/connections/email') {
    if (method !== 'POST') return null;
    const sp = senderPayload(b);
    return sp.error ? sp : { kind: 'connection.email', flow: 'all', draft_id: null, payload: sp.payload };
  }
  const proj = /^\/projects\/([^/]+)\/(brief|labels)$/.exec(path);
  if (proj) {
    if (method !== 'POST') return null;
    if (!PROJECT.test(proj[1])) return { error: 'unknown project' };
    const p = projectPayload(proj[2], b);
    return p.error ? p : { kind: `project.${proj[2]}`, flow: 'all', draft_id: proj[1], payload: p.payload };
  }
  const copy = /^\/supervisor\/flows\/([^/]+)\/copy$/.exec(path);
  if (copy) {
    if (method !== 'POST') return null;
    if (!FLOW.test(copy[1])) return { error: 'unknown flow' };
    const c = copyPayload(b);
    return c.error ? c : { kind: 'flow.copy', flow: copy[1], draft_id: null, payload: c.payload };
  }
  // FW-C-167: the "How I write" note is for every flow, so it travels as a flow.edit for 'all' whose
  // payload is { voice }. No new request kind.
  if (path === '/voice') {
    if (method !== 'POST') return null;
    const v = voicePayload(b);
    return v.error ? v : { kind: 'flow.edit', flow: 'all', draft_id: null, payload: { voice: v.payload } };
  }
  // FW-C-156: who a flow looks for and how its notes read. It travels as a flow.edit whose payload is
  // { targeting }, so the site needs no new request kind.
  const targeting = /^\/flows\/([^/]+)\/targeting$/.exec(path);
  if (targeting) {
    if (method !== 'POST') return null;
    if (!FLOW.test(targeting[1])) return { error: 'unknown flow' };
    const t = targetingPayload(b);
    return t.error ? t : { kind: 'flow.edit', flow: targeting[1], draft_id: null, payload: { targeting: t.payload } };
  }
  // FW-C-168: accept or decline one proposal of the weekly review. It rides flow.edit like targeting does.
  const decide = /^\/flows\/([^/]+)\/review\/proposals\/([^/]+)$/.exec(path);
  if (decide) {
    if (method !== 'POST') return null;
    if (!FLOW.test(decide[1])) return { error: 'unknown flow' };
    const d = decisionPayload({ id: decide[2], decision: b?.decision });
    return d.error ? d : { kind: 'flow.edit', flow: decide[1], draft_id: null, payload: { review_decision: d.payload } };
  }
  // FW-C-169: site settings ride a flow.edit on the base flow with payload { site_settings }: no new kind.
  if (path === '/site-settings') {
    if (method !== 'POST') return null;
    const s = siteSettingsPayload(b);
    return s.error ? s : { kind: 'flow.edit', flow: SITE_BASE, draft_id: null, payload: { site_settings: s.payload } };
  }
  // FW-C-286: the local AI choice rides the same way with payload { local_ai }: no new kind, no migration.
  if (path === '/local-ai') {
    if (method !== 'POST') return null;
    const l = localAiPayload(b);
    return l.error ? l : { kind: 'flow.edit', flow: SITE_BASE, draft_id: null, payload: { local_ai: l.payload } };
  }
  const admin = /^\/supervisor\/flows\/([^/]+)\/(edit|archive|restore)$/.exec(path);
  if (admin) {
    if (method !== 'POST') return null;
    if (!FLOW.test(admin[1])) return { error: 'unknown flow' };
    if (admin[2] !== 'edit') return { kind: `flow.${admin[2]}`, flow: admin[1], draft_id: null, payload: {} };
    const e = editPayload(b);
    return e.error ? e : { kind: 'flow.edit', flow: admin[1], draft_id: null, payload: e.payload };
  }
  const ai = /^\/supervisor\/flows\/([^/]+)\/ai$/.exec(path);
  if (ai) {
    if (method !== 'POST') return null;
    if (!FLOW.test(ai[1])) return { error: 'unknown flow' };
    if (!AI_ACCOUNTS.includes(b.account)) return { error: `account must be one of ${AI_ACCOUNTS.join(', ')}` };
    return { kind: 'flow.ai', flow: ai[1], draft_id: null, payload: { account: b.account } };
  }
  const ctl = /^\/supervisor\/flows\/([^/]+)\/(enable|disable|run|dial)$/.exec(path);
  if (ctl) {
    const [, flow, action] = ctl;
    if (method !== 'POST') return null;
    if (!FLOW.test(flow)) return { error: 'unknown flow' };
    const payload = {};
    if (action === 'dial') {
      if (!SITE_STOPS.includes(b.stop))
        return {
          error:
            b.stop === 'autopilot'
              ? 'Autopilot is set on your Mac: fw supervisor dial <flow> autopilot'
              : 'stop must be draft or copilot',
        };
      payload.stop = b.stop;
    }
    return { kind: FLOW_ACTIONS[action], flow, draft_id: null, payload };
  }
  const hunts = /^\/flows\/([^/]+)\/hunts(?:\/([^/]+)(\/run)?)?$/.exec(path);
  if (hunts) {
    const [, flow, id, run] = hunts;
    if (!FLOW.test(flow)) return { error: 'unknown flow' };
    if (!id) {
      if (method !== 'POST') return null;
      const h = huntPayload(b);
      return h.error ? h : { kind: 'hunt.save', flow, draft_id: null, payload: h.payload };
    }
    if (!HUNT.test(id)) return { error: 'unknown hunt' };
    if (run) return method === 'POST' ? { kind: 'hunt.run', flow, draft_id: id, payload: {} } : null;
    return method === 'DELETE' ? { kind: 'hunt.remove', flow, draft_id: id, payload: {} } : null;
  }
  const block = /^\/flows\/([^/]+)\/do-not-contact$/.exec(path);
  if (block) {
    if (method !== 'POST') return null;
    if (!FLOW.test(block[1])) return { error: 'unknown flow' };
    const reason = text(b.reason);
    const email = text(b.email);
    const lead = text(b.lead_id);
    if (!reason) return { error: 'give a reason' };
    if (!email && !lead) return { error: 'give an email address, an @domain or a lead' };
    if (reason.length > MAX_INSTRUCTION || email.length > 320 || lead.length > 200)
      return { error: 'that is too long' };
    const payload = email ? { email, reason } : { lead_id: lead, reason };
    return { kind: 'flow.block', flow: block[1], draft_id: null, payload };
  }
  return null;
}

/**
 * FW-C-071: a site move of the dial to Copilot or Autopilot needs a sender on the Owner's Mac to read the
 * outbox. sender is fwd's { installed, last_pass_at } from GET /v1/status. Answers why the relay holds the
 * request, or null when it may go on. An unknown sender holds it too.
 */
export function senderHold(req, sender) {
  if (String(req?.kind ?? '') !== 'flow.dial') return null;
  const stop = req?.payload && typeof req.payload === 'object' ? req.payload.stop : undefined;
  if (stop !== 'copilot' && stop !== 'autopilot') return null;
  if (sender?.installed === true) return null;
  return 'Needs a sender on your Mac: Copilot and Autopilot hand drafts to it, and none has run in the last day. Set one up from senders/README.md, or stay on Draft and copy each draft.';
}

/** The fwd call ({ method, path, body }) for a request the relay took, or null for anything not on the list. */
export function fwdCallFor(req) {
  const kind = String(req?.kind ?? '');
  const flow = String(req?.flow ?? '');
  const p = req?.payload && typeof req.payload === 'object' ? req.payload : {};
  const f = encodeURIComponent(flow);
  if (kind.startsWith('site.')) return siteFwdCallFor(req);
  if (kind === 'supervisor.pause' || kind === 'supervisor.resume')
    return { method: 'POST', path: `/supervisor/${kind.slice(11)}`, body: {} };
  if (kind === 'links.funnels')
    return FUNNELS.includes(p.live) ? { method: 'POST', path: '/supervisor/funnels-live', body: { live: p.live } } : null;
  if (kind === 'team.edit') {
    const t = teamPayload(p);
    if (t.error) return null;
    const { team, role, ...body } = t.payload;
    return { method: 'POST', path: `/team/${team}/${role}`, body };
  }
  if (kind === 'connection.email') {
    const sp = senderPayload(p);
    return sp.error ? null : { method: 'POST', path: '/connections/email', body: sp.payload };
  }
  if (kind === 'project.brief' || kind === 'project.labels') {
    const id = String(req?.draft_id ?? '');
    const action = kind.slice(8);
    const pp = projectPayload(action, p);
    return PROJECT.test(id) && !pp.error
      ? { method: 'POST', path: `/projects/${encodeURIComponent(id)}/${action}`, body: pp.payload }
      : null;
  }
  if (!FLOW.test(flow)) return null;
  if (kind === 'email-queue.stage') {
    if (flow !== EMAIL_QUEUE) return null;
    const e = emailQueueDraftPayload(p);
    if (e.error || req?.draft_id !== null) return null;
    return { method: 'POST', path: `/flows/${EMAIL_QUEUE}/drafts`, body: e.payload };
  }
  const control = Object.entries(FLOW_ACTIONS).find(([, k]) => k === kind)?.[0];
  if (control) {
    if (control !== 'dial') return { method: 'POST', path: `/supervisor/flows/${f}/${control}`, body: {} };
    return SITE_STOPS.includes(p.stop)
      ? { method: 'POST', path: `/supervisor/flows/${f}/dial`, body: { stop: p.stop } }
      : null;
  }
  if (kind === 'flow.schedule' || kind === 'flow.intensity') {
    if (kind === 'flow.schedule' && flow === EMAIL_QUEUE) return null;
    const action = kind.slice(5);
    const t = tuningPayload(action, p);
    return t.error ? null : { method: 'POST', path: `/supervisor/flows/${f}/${action}`, body: t.payload };
  }
  if (kind === 'flow.copy') {
    const c = copyPayload(p);
    return c.error ? null : { method: 'POST', path: `/supervisor/flows/${f}/copy`, body: c.payload };
  }
  if (kind === 'flow.archive' || kind === 'flow.restore')
    return { method: 'POST', path: `/supervisor/flows/${f}/${kind.slice(5)}`, body: {} };
  // FW-C-167: the "How I write" note.
  if (kind === 'flow.edit' && p.draft_restore !== undefined) {
    const id = String(p.draft_restore);
    return DRAFT.test(id) ? { method: 'POST', path: `/supervisor/flows/${f}/drafts/${id}/restore`, body: {} } : null;
  }
  if (kind === 'flow.edit' && p.voice !== undefined) {
    const v = voicePayload(p.voice);
    return v.error || flow !== 'all' ? null : { method: 'POST', path: '/voice', body: v.payload };
  }
  if (kind === 'flow.edit' && p.site_settings !== undefined) {
    const s = siteSettingsPayload(p.site_settings);
    return s.error || flow !== SITE_BASE ? null : { method: 'POST', path: '/site-settings', body: s.payload };
  }
  if (kind === 'flow.edit' && p.local_ai !== undefined) {
    const l = localAiPayload(p.local_ai);
    return l.error || flow !== SITE_BASE ? null : { method: 'POST', path: '/local-ai', body: l.payload };
  }
  if (kind === 'flow.edit' && p.targeting !== undefined) {
    const t = targetingPayload(p.targeting);
    return t.error ? null : { method: 'POST', path: `/flows/${f}/targeting`, body: t.payload };
  }
  if (kind === 'flow.edit' && p.review_decision !== undefined) {
    const d = decisionPayload(p.review_decision);
    return d.error
      ? null
      : { method: 'POST', path: `/flows/${f}/review/proposals/${d.payload.id}`, body: { decision: d.payload.decision } };
  }
  if (kind === 'flow.edit') {
    const e = editPayload(p);
    return e.error ? null : { method: 'POST', path: `/supervisor/flows/${f}/edit`, body: e.payload };
  }
  if (kind === 'flow.ai')
    return AI_ACCOUNTS.includes(p.account)
      ? { method: 'POST', path: `/supervisor/flows/${f}/ai`, body: { account: p.account } }
      : null;
  if (kind === 'hunt.save') {
    const h = huntPayload(p);
    return h.error ? null : { method: 'POST', path: `/flows/${f}/hunts`, body: h.payload };
  }
  if (kind === 'hunt.run' || kind === 'hunt.remove') {
    const id = String(req.draft_id ?? '');
    if (!HUNT.test(id)) return null;
    return kind === 'hunt.run'
      ? { method: 'POST', path: `/flows/${f}/hunts/${id}/run`, body: {} }
      : { method: 'DELETE', path: `/flows/${f}/hunts/${id}`, body: undefined };
  }
  if (kind === 'flow.block') {
    const asked = requestOf('POST', `/flows/${flow}/do-not-contact`, p);
    // FW-C-248: a copy (base--slug) shares one do-not-contact list with its base flow, and only the base flow has
    // the route, so a block sent from a copy lands on the base list, which every copy reads.
    const owner = encodeURIComponent(String(flow).split('--')[0]);
    return asked && !asked.error ? { method: 'POST', path: `/flows/${owner}/do-not-contact`, body: asked.payload } : null;
  }
  const action = Object.entries(ACTIONS).find(([, k]) => k === kind)?.[0];
  if (!action || !DRAFT.test(String(req.draft_id))) return null;
  const body =
    action === 'edit'
      ? Object.fromEntries(['subject', 'body'].filter((x) => typeof p[x] === 'string').map((x) => [x, p[x]]))
      : action === 'rewrite'
        ? {
            instruction: String(p.instruction ?? ''),
            ...Object.fromEntries(['subject', 'body'].filter((x) => typeof p[x] === 'string').map((x) => [x, p[x]])),
          }
        : action === 'mark'
          ? OUTCOMES.includes(p.outcome)
            ? { outcome: p.outcome }
            : null
          : action === 'reject'
            ? {
                ...(REJECT_REASONS.includes(p.reason) ? { reason: p.reason } : {}),
                ...(typeof p.note === 'string' && p.note.length <= MAX_REJECT_NOTE ? { note: p.note } : {}),
              }
            : {};
  if (!body) return null;
  return {
    method: 'POST',
    path: `/supervisor/flows/${f}/drafts/${encodeURIComponent(req.draft_id)}/${action}`,
    body,
  };
}

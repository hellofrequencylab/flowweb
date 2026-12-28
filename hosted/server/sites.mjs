// FW-C-182: the client side of safe workspaces. What a person may ask for about their business's
// site from flowweb.app, and the fwd call the relay makes for each. Pure functions, tested.
//
// Five are ordinary queued requests: make my playground, reset it, propose its changes, comment, and ask
// for a change in plain words (FW-C-200).
// Two are approvals (make a proposal live, put a release back): the site only names the target, and the
// database function fw_site_approve (migration 0016) decides and writes the approval the relay carries.
// Nothing here writes a site. People are named by their sign-in email, which the database stamps on the
// request (created_by); a name sent by the browser is never used.

const SITE = /^[A-Za-z0-9_-]{1,100}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const TITLE_MAX = 120;
const TEXT_MAX = 2000;

export const SITE_ACTIONS = {
  site_propose: ['owner', 'admin', 'helper'],
  site_comment: ['owner', 'admin', 'helper', 'viewer'],
  site_publish: ['owner', 'admin'],
};
/** May this role do this site action? The database decides for real (fw_can); this agrees with it. */
export const siteCan = (role, action) => (SITE_ACTIONS[action] ?? []).includes(String(role));

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const queued = (kind, site, payload) => ({ kind, flow: 'all', draft_id: site, payload });

/** The queued request a site call asks for, { error } for bad input, or null when it is not one of these. */
export function siteRequestOf(method, path, body) {
  // FW-C-200: a change asked for in plain words. It lands on the asker's own playground, never anywhere else.
  const asked = /^\/sites\/([^/]+)\/ask$/.exec(path);
  if (asked && method === 'POST') {
    const words = text(body?.text);
    if (!SITE.test(asked[1])) return { error: 'unknown site or item' };
    if (!words || words.length > TEXT_MAX) return { error: `say what to change (up to ${TEXT_MAX} characters)` };
    return queued('site.ask', asked[1], { text: words });
  }
  const m = /^\/sites\/([^/]+)\/(playgrounds|proposals)(?:\/([^/]+)\/(reset|comments))?$/.exec(path);
  if (!m || method !== 'POST') return null;
  const [, site, what, id, action] = m;
  const b = body && typeof body === 'object' ? body : {};
  if (!SITE.test(site) || (id !== undefined && !ID.test(id))) return { error: 'unknown site or item' };
  if (what === 'playgrounds' && !id) return queued('site.playground', site, {});
  if (what === 'playgrounds') return action === 'reset' ? queued('site.reset', site, { copy_id: id }) : null;
  if (!id) {
    const title = text(b.title);
    const note = text(b.note);
    if (!ID.test(String(b.copy_id ?? ''))) return { error: 'say which playground to propose' };
    if (!title || title.length > TITLE_MAX) return { error: `give the change a title (up to ${TITLE_MAX} characters)` };
    if (note.length > TEXT_MAX) return { error: `the note is longer than ${TEXT_MAX} characters` };
    return queued('site.propose', site, { copy_id: b.copy_id, title, note });
  }
  if (action !== 'comments') return null;
  const comment = text(b.text);
  if (!comment || comment.length > TEXT_MAX) return { error: `write a comment (up to ${TEXT_MAX} characters)` };
  return queued('site.comment', site, { proposal: id, text: comment });
}

/** The approval a site call asks for: { site, action, target }, { error }, or null. */
export function siteApprovalOf(method, path) {
  const m = /^\/sites\/([^/]+)\/(proposals|releases)\/([^/]+)\/(publish|restore)$/.exec(path);
  if (!m || method !== 'POST' || (m[2] === 'proposals') !== (m[4] === 'publish')) return null;
  if (!SITE.test(m[1]) || !ID.test(m[3])) return { error: 'unknown site or item' };
  return { site: m[1], action: m[4] === 'publish' ? 'publish' : 'undo', target: m[3] };
}

/** Plain words for each refusal fw_site_approve makes, by its SQLSTATE. `step_up` asks the page for a code. */
export function approvalRefusal(sqlstate) {
  const say = {
    42501: [403, 'forbidden', 'Only an owner or admin of this business can make a site change live.'],
    FW2FA: [403, 'step_up', 'Enter a fresh code from your authenticator app to approve this. Each approval needs its own.'],
    FWNOT: [404, 'not_found', 'Your machine has not reported that change in the last 15 minutes. Check FlowWeb is running there.'],
    FWCHK: [409, 'not_ready', 'That is not ready to go live: its checks have not passed, or it has changed or closed.'],
    FWSLF: [403, 'self_approval', 'You proposed this change, so someone else has to approve it.'],
    FWUSE: [409, 'already_approved', 'That exact version already has an approval. It is on its way to your machine.'],
  }[String(sqlstate)];
  const [status, code, message] = say ?? [500, 'internal', 'Could not record the approval.'];
  return { status, code, message };
}

/** The fwd call ({ method, path, body }) for a site request the relay took, or null when it is not valid. */
export function siteFwdCallFor(req) {
  const kind = String(req?.kind ?? '');
  const site = String(req?.draft_id ?? '');
  const by = String(req?.created_by ?? '').trim().toLowerCase();
  const p = req?.payload && typeof req.payload === 'object' ? req.payload : {};
  if (!SITE.test(site) || !by) return null;
  // fwd keeps a site under its project (site id = project id), beside fw site connect's /projects/{id}/site.
  const at = `/projects/${site}/site`;
  const post = (path, body) => ({ method: 'POST', path: `${at}${path}`, body });
  if (kind === 'site.playground') return post('/playgrounds', { owner: by });
  if (kind === 'site.reset') return ID.test(String(p.copy_id)) ? post(`/playgrounds/${p.copy_id}/reset`, { by }) : null;
  if (kind === 'site.ask') {
    // No copy_id is passed on: fwd puts the change on the asker's own playground. Role as for propose below.
    const words = text(p.text);
    return words && words.length <= TEXT_MAX ? post('/ask', { text: words, by, role: 'helper' }) : null;
  }
  if (kind === 'site.propose') {
    const asked = siteRequestOf('POST', `/sites/${site}/proposals`, p);
    // fwd wants a role and refuses a viewer. The database only queues this for a helper or above, and the
    // relay is not told which, so it claims the least of them.
    return asked && !asked.error ? post('/proposals', { ...asked.payload, by, role: 'helper' }) : null;
  }
  if (kind === 'site.comment') {
    const asked = siteRequestOf('POST', `/sites/${site}/proposals/${p.proposal}/comments`, p);
    return asked && !asked.error ? post(`/proposals/${p.proposal}/comments`, { text: asked.payload.text, by }) : null;
  }
  if (kind !== 'site.publish' && kind !== 'site.undo') return null;
  // Only an approval the database wrote for this site and this action is passed on. fwd checks it again.
  const a = p.approval && typeof p.approval === 'object' ? p.approval : {};
  const action = kind === 'site.publish' ? 'publish' : 'undo';
  const whole = ['id', 'copy_id', 'content_hash', 'approver', 'method', 'step_up_at', 'expires_at'].every((k) => text(a[k]));
  if (!whole || a.surface !== 'flowweb.app' || a.site_id !== site || a.action !== action || a.approver !== by) return null;
  if (!ID.test(String(p.target))) return null;
  return action === 'publish'
    ? post(`/proposals/${p.target}/publish`, { approval: a })
    : post(`/releases/${p.target}/restore`, { approval: a });
}

/**
 * Aikido 1579651683: fwd's /sites lists every playground on the business's site, and the mirror served
 * that list to everyone in the business, so a member could open another member's private, unfinished
 * preview. Each person now sees only their own: a playground names its person by `personKey` (the first
 * 10 hex characters of sha256 of their lowercased sign-in email), and the site page uses no other.
 * `sha256Hex` is passed in so this stays pure. Anything that is not a list of sites is returned as is.
 */
export function ownPlaygroundsOnly(body, email, sha256Hex) {
  const key = typeof email === 'string' && email.trim() ? sha256Hex(email.trim().toLowerCase()).slice(0, 10) : null;
  const scope = (site) =>
    site && typeof site === 'object' && Array.isArray(site.playgrounds)
      ? { ...site, playgrounds: site.playgrounds.filter((p) => key !== null && p?.person_key === key) }
      : site;
  if (Array.isArray(body)) return body.map(scope);
  if (body && typeof body === 'object' && Array.isArray(body.data)) return { ...body, data: body.data.map(scope) };
  return body;
}

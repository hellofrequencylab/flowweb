// FW-C-245: a business limited to the site workspace (fw_accounts.features = 'site', migration 0018).
// The database refuses everything else for it; this is the same list for the hosted /v1, so a refusal is
// one plain sentence and nothing outside the list is even tried. Pure functions, probed.

export const SITE_ONLY_MESSAGE = 'This business has the site workspace only.';
/** The mirror rows it may read: the same keys as fw_site_only_reads in the database. */
const READS = new Set(['/sites', '/status', '/setup', '/connections', '/decision-cards']);

export const isSiteOnly = (account) => account?.features === 'site';

/**
 * May a site-only business call this /v1 route? Its people keep their session, businesses, members and
 * invites, their machine, and their site: playgrounds, propose, comment, ask, approve a publish or an undo.
 */
export function siteOnlyAllows(method, path) {
  if (path === '/session' || path === '/accounts') return true;
  if (/^\/accounts\/[0-9a-f-]{36}(\/.*)?$/.test(path) || /^\/invites\/[^/]+\/accept$/.test(path)) return true;
  if (path === '/hosted/machines' || /^\/hosted\/machines\/[0-9a-f-]{36}\/revoke$/.test(path)) return true;
  if (method === 'GET') return READS.has(path) || /^\/hosted\/requests\/[0-9a-f-]{36}$/.test(path);
  // Site requests and approvals all live under /sites/{site}/. Which one it is, and whether its kind is a
  // site one, is checked where the request is made (siteKind below).
  return (method === 'POST' || method === 'DELETE') && /^\/sites\/[^/]+\/./.test(path);
}

/** Is this queued request kind one a site-only business may ask for? */
export const siteKind = (kind) => String(kind ?? '').startsWith('site.');

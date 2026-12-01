/**
 * FW-C-182: who may do what on a client site, for the Site page to hide what a role cannot do. The
 * database decides for real (fw_can and fw_site_approve, migration 0016); this is the same table as
 * hosted/server/sites.mjs, and the row's probe checks the three agree.
 */
export const SITE_ACTIONS = {
  site_propose: ['owner', 'admin', 'helper'],
  site_comment: ['owner', 'admin', 'helper', 'viewer'],
  site_publish: ['owner', 'admin'],
} as const;
export type SiteAction = keyof typeof SITE_ACTIONS;

export function siteCan(role: string | null | undefined, action: SiteAction): boolean {
  return (SITE_ACTIONS[action] as readonly string[]).includes(String(role));
}

/** How a machine names whose playground a copy is: the first 10 hex characters of sha256 of their sign-in email. */
export async function personKey(email: string): Promise<string | null> {
  try {
    const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.trim().toLowerCase()));
    return [...new Uint8Array(sum)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 10);
  } catch {
    return null;
  }
}

// FW-C-185: the one way the daemon opens a connected project's site. It resolves the connection's
// credential handle, opens the platform's adapter by name, and wraps it in guardSite with the
// client-owned paths, so every caller (doctor, playgrounds, snapshots, publish) gets the same safety
// rules. The secret stays in this closure; `scrub` removes it from any text before it is shown.
import {
  type GuardedSite,
  type GuardOptions,
  guardSite,
  openSitePlatform,
  type SitePlatform,
} from '@fw/adapters';
import type { SiteConnection } from '@fw/ledger';
import { redactLiterals, resolveCredential } from '../creds/index.ts';

export interface OpenConnectedSiteOptions extends Omit<GuardOptions, 'ownedPaths'> {
  home: string;
  /** The platform CLI, when it is not on PATH (FW_SITE_CLI_BIN). */
  bin?: string;
  /** For tests: the platform instead of opening one (no credential is resolved). */
  platform?: SitePlatform;
}

export interface ConnectedSite {
  site: GuardedSite;
  scrub(text: string): string;
}

export function openConnectedSite(c: SiteConnection, o: OpenConnectedSiteOptions): ConnectedSite {
  const { home, bin, platform: given, ...guard } = o;
  const secret = given ? '' : resolveCredential(c.credential, { home });
  const scrub = (s: string) => (secret ? redactLiterals(s, [secret]) : s);
  let platform: SitePlatform;
  try {
    platform = given ?? openSitePlatform(c.platform, { site: c.site, secret, ...(bin ? { bin } : {}) });
  } catch (e) {
    throw new Error(scrub(e instanceof Error ? e.message : String(e)));
  }
  return { site: guardSite(platform, { ...guard, ownedPaths: c.owned_paths }), scrub };
}

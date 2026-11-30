// FW-C-185: opens a site platform adapter by the opaque platform name a project's site connection
// stores, so the kernel never names a vendor. The secret arrives already resolved from its handle.
import { createShopifySite } from '../shopify/site.ts';
import { SiteError, type SitePlatform } from './types.ts';

export interface OpenSiteOptions {
  /** The site's address on its platform. */
  site: string;
  /** The secret behind the connection's credential handle. */
  secret: string;
  /** The platform's CLI binary, when it is not on PATH under its usual name. */
  bin?: string;
}

const OPENERS: Record<string, (o: OpenSiteOptions) => SitePlatform> = {
  shopify: (o) => createShopifySite({ store: o.site, password: o.secret, ...(o.bin ? { bin: o.bin } : {}) }),
};

/** The platform names a site connection may use. */
export const SITE_PLATFORMS: readonly string[] = Object.keys(OPENERS);

export function openSitePlatform(platform: string, o: OpenSiteOptions): SitePlatform {
  const open = OPENERS[platform];
  if (!open)
    throw new SiteError(
      'SITE_PLATFORM',
      `no site adapter named "${platform}" (known: ${SITE_PLATFORMS.join(', ')})`,
    );
  return open(o);
}

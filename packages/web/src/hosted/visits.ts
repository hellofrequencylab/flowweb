/**
 * FW-C-282: flowweb.app counts its visits with Vercel Web Analytics, so the web department has a traffic
 * source for the site (step 7 of the plan). Hosted mode only: the local fwd UI never loads it.
 *
 * Vercel serves the script from the site's own origin at /_vercel/insights/script.js, so no package is added
 * and no third-party host is contacted. It sets no cookies and keeps no personal data: page paths, the
 * referring site, rough country and device type. Paths under /c/, /invite/, /join/ and /auth/ and every query
 * string are cut before a view is sent, so a link that carries a token never reaches the counts.
 */
import { HOSTED } from './auth';

export const VISITS_SCRIPT = '/_vercel/insights/script.js';

/** The URL a page view reports: the path only, with token-carrying paths collapsed to their first segment. */
export function visitUrl(href: string): string {
  const collapse = (path: string) => path.replace(/^\/(c|invite|join|auth)\/.*$/, '/$1/');
  try {
    const u = new URL(href);
    return `${u.origin}${collapse(u.pathname)}`;
  } catch {
    return collapse(href.split(/[?#]/)[0] ?? href);
  }
}

type VaEvent = { type: string; url: string };
type VaWindow = Window & { va?: (...a: unknown[]) => void; vaq?: unknown[][]; vam?: string };

/** Adds the counting script once. Returns false when it does not apply (local UI, no document, already added). */
export function startVisits(doc: Document | undefined = globalThis.document, hosted = HOSTED): boolean {
  if (!hosted || !doc) return false;
  if (doc.querySelector(`script[src="${VISITS_SCRIPT}"]`)) return false;
  const w = doc.defaultView as VaWindow | null;
  if (w && !w.va) {
    w.va = (...a: unknown[]) => {
      w.vaq = w.vaq ?? [];
      w.vaq.push(a);
    };
  }
  const s = doc.createElement('script');
  s.defer = true;
  s.src = VISITS_SCRIPT;
  // Queued before the script loads, the same way @vercel/analytics registers it: every event keeps only the path.
  w?.va?.('beforeSend', (e: VaEvent) => ({ ...e, url: visitUrl(e.url) }));
  doc.head.appendChild(s);
  return true;
}

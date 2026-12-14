import { HOSTED } from '../hosted/auth';
import { siteOnly } from '../hosted/features';
import { match } from './router';

/** The pages FlowWeb shows, one per address. Old addresses stay so links and bookmarks keep working. */
export type Route =
  | 'today'
  | 'inbox'
  | 'card'
  | 'evidence'
  | 'growth'
  | 'growth-admin'
  | 'logs'
  | 'row'
  | 'runs'
  | 'run'
  | 'projects'
  | 'spend'
  | 'setup'
  | 'settings'
  | 'more'
  | 'start'
  | 'team'
  | 'office'
  | 'site'
  | 'apps'
  | 'writers-block';

const EXACT: Record<string, Route> = {
  '/': 'today',
  '/inbox': 'inbox',
  '/table': 'inbox',
  '/growth': 'growth',
  '/flows': 'today',
  '/growth/admin': 'growth-admin',
  '/hood': 'logs',
  '/ledger': 'logs',
  '/runs': 'runs',
  '/projects': 'projects',
  '/spend': 'spend',
  '/setup': 'setup',
  '/settings': 'settings',
  '/more': 'more',
  '/start': 'start',
  '/team': 'team',
  '/office': 'office',
  '/site': 'site',
};

const PARAM: [string, Route][] = [
  ['/flows/:key', 'growth'],
  ['/inbox/:card', 'card'],
  ['/table/:card', 'card'],
  ['/evidence/:id', 'evidence'],
  ['/ledger/:id', 'row'],
  ['/runs/:id', 'run'],
];

/** FW-C-245: the pages a site-only business has. Every other address shows its site. */
const SITE_ONLY: (Route | null)[] = ['site', 'inbox', 'card', 'settings', 'more'];

/** Which page an address shows, or null when there is none. */
export function routeOf(path: string): Route | null {
  const r = fullRouteOf(path);
  return siteOnly() && !SITE_ONLY.includes(r) ? 'site' : r;
}
function fullRouteOf(path: string): Route | null {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (HOSTED && p === '/apps') return 'apps';
  if (HOSTED && p === '/apps/writers-block') return 'writers-block';
  if (p in EXACT) return EXACT[p];
  for (const [pattern, r] of PARAM) if (match(pattern, p)) return r;
  return null;
}

/** The id in an address with one (/runs/:id and the like). */
export function paramOf(path: string): string {
  for (const [pattern] of PARAM) {
    const m = match(pattern, path);
    if (m) return Object.values(m)[0];
  }
  return '';
}

/** Which nav tab an address belongs to. Settings and Get started belong to none. */
export type Tab = '/' | '/inbox' | '/team' | '/hood' | '/apps';
export function tabOf(path: string): Tab | null {
  switch (routeOf(path)) {
    case 'today':
    case 'growth':
    case 'growth-admin':
      return '/';
    case 'inbox':
    case 'card':
    case 'evidence':
      return '/inbox';
    case 'team':
    case 'office':
      return '/team';
    case 'apps':
    case 'writers-block':
      return '/apps';
    case 'logs':
    case 'row':
    case 'runs':
    case 'run':
    case 'projects':
    case 'spend':
      return '/hood';
    default:
      return null;
  }
}

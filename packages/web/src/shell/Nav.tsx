import { HOSTED } from '../hosted/auth';
import { useSiteOnly } from '../hosted/features';
import { useWaiting } from '../table/waiting';
import { Icon, type IconName } from '../ui-kit/Icon';
import { Link, useRouter } from './router';
import { routeOf, tabOf } from './routes';

type NavItem = { to: string; label: string; short: string; icon: IconName; count?: boolean; tab?: string };
// FW-C-227: the Office is the hub and holds the team; its tab keeps the old '/team' key so /team stays lit.
const TEAM: NavItem = { to: '/office', label: 'Office', short: 'Office', icon: 'sparkles', tab: '/team' };
const APPS: NavItem = { to: '/apps', label: 'Apps', short: 'Apps', icon: 'console' };
const MORE: NavItem = { to: '/more', label: 'More', short: 'More', icon: 'more' };

/**
 * FW-C-251: four places, the same on every screen. Home answers "is it working", Needs you holds every yes,
 * the Office holds the team, and More holds the rest. Results live on Home and under the hood, not as a tab.
 */
const ITEMS: NavItem[] = [
  { to: '/', label: 'Home', short: 'Home', icon: 'flows' },
  { to: '/inbox', label: 'Needs you', short: 'Needs you', icon: 'inbox', count: true },
  TEAM,
  ...(HOSTED ? [APPS] : []),
  MORE,
];

// FW-C-245: a site-only business has its site, what needs it, and More (its settings), nothing else.
const SITE: NavItem = { to: '/site', label: 'Your site', short: 'Your site', icon: 'external' };
const SITE_ITEMS: NavItem[] = [SITE, ITEMS[1], MORE];

/** Pages that live behind More light its tab. */
const MORE_PATHS = ['/settings', '/setup', '/more', '/site'];
const active = (path: string, item: NavItem, site = false) =>
  item === SITE
    ? routeOf(path) === 'site'
    : item.to === '/more'
      ? site
        ? ['settings', 'more'].includes(routeOf(path) ?? '')
        : tabOf(path) === '/hood' || MORE_PATHS.some((p) => path.startsWith(p))
      : tabOf(path) === (item.tab ?? item.to);

/** Saffron count of what waits on the Owner: open decisions plus ready messages. Hidden when not known. */
function Count() {
  const { total } = useWaiting();
  if (!total) return null;
  return (
    <span className="count">
      <span aria-hidden="true">{total}</span>
      <span className="visually-hidden">, {total} waiting</span>
    </span>
  );
}

/** Nav pills in the top bar (desktop and tablet). */
export function TopNav() {
  const { loc } = useRouter();
  const site = useSiteOnly();
  const items = site ? SITE_ITEMS : ITEMS;
  return (
    <nav className="topnav" aria-label="Main">
      <ul>
        {items.map((i) => (
          <li key={i.to}>
            <Link
              to={i.to}
              title={i.label}
              aria-label={i.label}
              className="nav-pill"
              aria-current={active(loc.path, i, site) ? 'page' : undefined}
            >
              <Icon name={i.icon} size={16} />
              <span className="nav-full">{i.label}</span>
              <span className="nav-short">{i.short}</span>
              {i.count && <Count />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Phone navigation: the same places as the top bar, as a tab bar. */
export function BottomNav() {
  const { loc } = useRouter();
  const site = useSiteOnly();
  const items = site ? SITE_ITEMS : ITEMS;
  return (
    <nav
      className="bottomnav"
      aria-label="Main"
      style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}
    >
      <ul>
        {items.map((i) => (
          <li key={i.to} style={{ display: 'contents' }}>
            <Link to={i.to} className="tab" aria-current={active(loc.path, i, site) ? 'page' : undefined}>
              <span className="tab-icon">
                <Icon name={i.icon} size={20} />
                {i.count && <Count />}
              </span>
              {i.short}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function MorePage() {
  const site = useSiteOnly();
  const all: { to: string; label: string; desc: string; icon: IconName }[] = [
    {
      to: '/site',
      label: 'Your site',
      desc: 'Ask for a change, look at the preview, approve or undo',
      icon: 'external',
    },
    {
      to: '/hood',
      label: 'Under the hood',
      desc: 'Runs and results, logs, projects and spend',
      icon: 'logs',
    },
    { to: '/setup', label: 'Get started', desc: 'Connect, pick a project, turn on a flow', icon: 'done' },
    {
      to: '/settings',
      label: 'Settings',
      desc: 'Kill switch, AI and voice, connections, look',
      icon: 'settings',
    },
  ];
  const items = site ? all.filter((i) => i.to === '/settings') : all;
  return (
    <>
      <header className="page-head">
        <h1 tabIndex={-1}>More</h1>
      </header>
      <ul className="link-list">
        {items.map((i) => (
          <li key={i.to}>
            <Link to={i.to} className="link-card">
              <span className="icon-tile">
                <Icon name={i.icon} size={18} />
              </span>
              <span className="link-card-text">
                <strong>{i.label}</strong>
                <span>{i.desc}</span>
              </span>
              <Icon name="chevron-right" size={16} />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

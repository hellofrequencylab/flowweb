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

const ITEMS: NavItem[] = [
  { to: '/', label: 'Flow', short: 'Flow', icon: 'flows' },
  { to: '/inbox', label: 'Needs you', short: 'Needs you', icon: 'inbox', count: true },
  { to: '/runs', label: 'Results', short: 'Results', icon: 'runs' },
  TEAM,
  ...(HOSTED ? [APPS] : []),
];

// FW-C-245: a site-only business has its site and what needs it, nothing else.
const SITE: NavItem = { to: '/site', label: 'Your site', short: 'Your site', icon: 'external' };
const SITE_ITEMS: NavItem[] = [SITE, ITEMS[1]];

const active = (path: string, item: NavItem) =>
  item === SITE
    ? routeOf(path) === 'site'
    : item.to === '/runs'
      ? path === '/runs' || path.startsWith('/runs/')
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
  const items = useSiteOnly() ? SITE_ITEMS : ITEMS;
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
              aria-current={active(loc.path, i) ? 'page' : undefined}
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

/** Phone navigation keeps Team visible, alongside Apps on the hosted site. */
export function BottomNav() {
  const { loc } = useRouter();
  const site = useSiteOnly();
  const tabs: NavItem[] = [
    ...(site ? SITE_ITEMS : [...ITEMS.slice(0, 2), TEAM, ...(HOSTED ? [APPS] : [])]),
    { to: '/more', label: 'More', short: 'More', icon: 'more' },
  ];
  const moreActive = site
    ? ['settings', 'more'].includes(routeOf(loc.path) ?? '')
    : tabOf(loc.path) === '/hood' ||
      ['/settings', '/setup', '/more', '/site'].some((p) => loc.path.startsWith(p));
  return (
    <nav
      className="bottomnav"
      aria-label="Main"
      style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}
    >
      <ul>
        {tabs.map((i) => (
          <li key={i.to} style={{ display: 'contents' }}>
            <Link
              to={i.to}
              className="tab"
              aria-current={(i.to === '/more' ? moreActive : active(loc.path, i)) ? 'page' : undefined}
            >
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
    { to: '/runs', label: 'Runs and results', desc: 'Completed and current work', icon: 'runs' },
    { to: '/ledger', label: 'Logs', desc: 'The record of work', icon: 'logs' },
    { to: '/projects', label: 'Projects', desc: 'Projects your agents work on', icon: 'file' },
    { to: '/spend', label: 'Spend', desc: 'Usage and budgets', icon: 'spend' },
    {
      to: '/office?view=team',
      label: 'Your team',
      desc: 'Your agents, from the CEO down, and what each one is judged on',
      icon: 'sparkles',
    },
    {
      to: '/site',
      label: 'Your site',
      desc: 'Your playground, previews waiting for a yes, and every release',
      icon: 'external',
    },
    {
      to: '/hood',
      label: 'Under the hood',
      desc: 'Logs, runs, projects and spend: the agent work behind the growth',
      icon: 'logs',
    },
    {
      to: '/setup',
      label: 'Get started',
      desc: 'Machine, sign-ins, project, brief, first flow, live site',
      icon: 'done',
    },
    {
      to: '/settings',
      label: 'Settings and kill switch',
      desc: 'Preferences, pairing, stop',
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

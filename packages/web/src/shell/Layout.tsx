import { type ReactNode, useEffect, useState } from 'react';
import { AppsPage, WritersBlockAccess } from '../apps/AppsPage';
import { WritersBlock } from '../apps/WritersBlock';
import { BuildOverview } from '../dawn/BuildOverview';
import { EvidencePage } from '../evidence/EvidencePage';
import { AdminPage } from '../flows';
import { ActivationPage } from '../flows/ActivationPage';
import { FlowCopyPage, isCopyKey } from '../flows/FlowCopyPage';
import { FlowsHome } from '../flows/FlowsHome';
import { WikiPages } from '../flows/WikiPages';
import { HoodTabs } from '../hood';
import { chosenAccount } from '../hosted/auth';
import { useSiteOnly } from '../hosted/features';
import { LedgerPage } from '../ledger/LedgerPage';
import { RowPage } from '../ledger/RowPage';
import { OfficePage } from '../office/OfficePage';
import { ProjectsPage } from '../projects/ProjectsPage';
import { RunPage } from '../runs/RunPage';
import { RunsPage } from '../runs/RunsPage';
import { SettingsPage } from '../settings/SettingsPage';
import { useHomeRedirect } from '../settings/siteSettings';
import { SetupNudge, SetupPage } from '../setup/SetupPage';
import { SitePage } from '../site/SitePage';
import { SpendPage } from '../spend/SpendPage';
import { OnePrompt } from '../start/OnePrompt';
import { TablePage } from '../table/TablePage';
import { useWaiting } from '../table/waiting';
import { PageHead } from '../ui-kit/page';
import { CommandMenu } from './CommandMenu';
import { Footer } from './Footer';
import { GlobalBanner } from './GlobalBanner';
import { KillDialog } from './KillSwitch';
import { chord, chordPending, useKeys } from './keys';
import { BottomNav, MorePage } from './Nav';
import { usePrefs } from './prefs';
import { useRouter } from './router';
import { paramOf, routeOf } from './routes';
import { ShortcutSheet } from './ShortcutSheet';
import { StatusStrip } from './StatusStrip';

/** A page under the hood, with the tabs that move between Logs, Runs, Projects and Spend. */
function hood(page: ReactNode) {
  return (
    <>
      <HoodTabs />
      {page}
    </>
  );
}

export function Layout({ pairedAt, onSignedOut }: { pairedAt: string; onSignedOut: () => void }) {
  const { loc, go } = useRouter();
  const { prefs, set } = usePrefs();
  const [sheet, setSheet] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [killOpen, setKillOpen] = useState(false);

  useEffect(() => {
    function search(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('dialog[open]') && !commandOpen) return;
      event.preventDefault();
      setCommandOpen((open) => !open);
    }
    window.addEventListener('keydown', search);
    return () => window.removeEventListener('keydown', search);
  }, [commandOpen]);

  // Title tells the Owner when something needs them, without nagging.
  const waiting = useWaiting().total ?? 0;
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) FlowWeb` : 'FlowWeb';
  }, [waiting]);

  const nav = (to: string) => {
    if (!chordPending()) return;
    // Reset after other key handlers have seen this key press, so screen keys yield to it.
    setTimeout(() => (chord.gAt = 0));
    go(to);
  };

  useKeys(
    {
      '?': () => setSheet(true),
      m: () => set({ calm: !prefs.calm }),
      'mod+shift+.': () => setKillOpen(true),
      g: () => {
        chord.gAt = Date.now();
      },
      h: () => nav('/'),
      t: () => nav('/inbox'),
      l: () => nav('/ledger'),
      r: () => nav('/runs'),
      s: () => nav('/spend'),
    },
    prefs.shortcuts,
  );
  // Ctrl/Cmd+Shift+. works even with single-key shortcuts off.
  useKeys({ 'mod+shift+.': () => setKillOpen(true) }, !prefs.shortcuts);

  useHomeRedirect();
  // FW-C-245: redraw when the business on screen changes; routeOf sends a site-only one to its site.
  useSiteOnly();
  const page = pageFor(loc.path);

  function pageFor(p: string): ReactNode {
    const id = paramOf(p);
    switch (routeOf(p)) {
      case 'today':
        return (
          <>
            <SetupNudge />
            <FlowsHome />
          </>
        );
      case 'setup':
        return <SetupPage />;
      case 'inbox':
        return <TablePage />;
      case 'card':
        return <TablePage cardId={id} />;
      case 'evidence':
        return <EvidencePage id={id} />;
      case 'growth':
        if (id === 'wiki-pages') return <WikiPages />;
        return isCopyKey(id) ? <FlowCopyPage flow={id} /> : <ActivationPage flow={id || undefined} />;
      case 'growth-admin':
        return <AdminPage />;
      case 'logs':
        // /hood opens on the build overview (lanes, what landed, integrity); /ledger is every row.
        return hood(
          p === '/hood' ? (
            <>
              <PageHead
                title="Under the hood"
                lede="The agent work behind the growth: what is building, what landed, and whether the record is intact."
              />
              <BuildOverview />
            </>
          ) : (
            <LedgerPage />
          ),
        );
      case 'row':
        return hood(<RowPage id={id} />);
      case 'runs':
        return hood(<RunsPage />);
      case 'run':
        return hood(<RunPage id={id} />);
      case 'projects':
        return hood(<ProjectsPage />);
      case 'spend':
        return hood(<SpendPage />);
      case 'settings':
        return (
          <SettingsPage pairedAt={pairedAt} onSignedOut={onSignedOut} onOpenKill={() => setKillOpen(true)} />
        );
      case 'more':
        return <MorePage />;
      case 'start':
        return <OnePrompt />;
      case 'team':
      case 'office':
        // FW-C-227: the Office is the hub and the team lives in it. A nav jump to another view remounts it.
        return <OfficePage key={routeOf(p) === 'team' ? 'team' : (loc.query.get('view') ?? '')} />;
      case 'site':
        return <SitePage />;
      case 'apps':
        return <AppsPage />;
      case 'writers-block':
        return (
          <WritersBlockAccess>
            {(active) => <WritersBlock key={chosenAccount()} active={active} />}
          </WritersBlockAccess>
        );
      default:
        return (
          <header className="page-head">
            <h1 tabIndex={-1}>Not found</h1>
            <p className="lede">There is no page at {p}.</p>
          </header>
        );
    }
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <StatusStrip onStop={() => setKillOpen(true)} onCommand={() => setCommandOpen(true)} />
      <div className="banner-area">
        <GlobalBanner />
      </div>
      <main id="main" className="main">
        {page}
      </main>
      <Footer />
      <BottomNav />
      {commandOpen && <CommandMenu onClose={() => setCommandOpen(false)} />}
      {sheet && <ShortcutSheet onClose={() => setSheet(false)} />}
      {killOpen && <KillDialog onClose={() => setKillOpen(false)} />}
    </div>
  );
}

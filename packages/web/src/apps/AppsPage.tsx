import { AppWindow, NotebookPen } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { chosenAccount, HOSTED, v1 } from '../hosted/auth';
import { Link } from '../shell/router';
import { Empty, Loading } from '../ui-kit/honest';
import { PageHead } from '../ui-kit/page';

const WRITERS_BLOCK = 'writers-block';

interface CatalogApp {
  id: string;
  name: string;
  description: string;
  active: boolean;
}

interface Catalog {
  apps: CatalogApp[];
  can_manage: boolean;
}

type CatalogState =
  | { kind: 'loading' }
  | { kind: 'ready'; catalog: Catalog }
  | { kind: 'error'; message: string };

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Try again in a moment.';
}

function CatalogView({ children }: { children: (catalog: Catalog) => ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <CatalogRequest key={attempt} retry={() => setAttempt(attempt + 1)}>
      {children}
    </CatalogRequest>
  );
}

function CatalogRequest({
  children,
  retry,
}: {
  children: (catalog: Catalog) => ReactNode;
  retry: () => void;
}) {
  const account = chosenAccount();
  const [state, setState] = useState<CatalogState>({ kind: 'loading' });

  useEffect(() => {
    if (!HOSTED) return;
    let canceled = false;
    v1<Catalog>('GET', '/apps', undefined, account)
      .then((catalog) => {
        if (!canceled) setState({ kind: 'ready', catalog });
      })
      .catch((error: unknown) => {
        if (!canceled) setState({ kind: 'error', message: errorMessage(error) });
      });
    return () => {
      canceled = true;
    };
  }, [account]);

  if (!HOSTED) return <Empty>Apps are available in hosted FlowWeb.</Empty>;
  if (state.kind === 'loading') return <Loading what="apps" />;
  if (state.kind === 'error') {
    return (
      <div className="callout callout-warn callout-row" role="alert">
        <p>
          <strong>Could not load apps.</strong> {state.message}
        </p>
        <button type="button" className="btn btn-small" onClick={retry}>
          Retry
        </button>
      </div>
    );
  }
  return children(state.catalog);
}

export function AppsPage() {
  return (
    <>
      <PageHead title="Apps" lede="Open and manage apps for this business." />
      <CatalogView key={chosenAccount()}>
        {(catalog) =>
          catalog.apps.length ? (
            <div className="grid-2">
              {catalog.apps.map((app) => (
                <AppCard key={app.id} app={app} canManage={catalog.can_manage} />
              ))}
            </div>
          ) : (
            <Empty>No apps are available.</Empty>
          )
        }
      </CatalogView>
    </>
  );
}

function AppCard({ app, canManage }: { app: CatalogApp; canManage: boolean }) {
  const account = chosenAccount();
  const nameId = useId();
  const [active, setActive] = useState(app.active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/apps/${encodeURIComponent(app.id)}`;
  const canOpenExports = app.id === WRITERS_BLOCK;
  const AppIcon = canOpenExports ? NotebookPen : AppWindow;

  async function changeAccess() {
    setSaving(true);
    setError(null);
    try {
      const result = await v1<{ app: CatalogApp }>(
        active ? 'DELETE' : 'POST',
        `${path}/activate`,
        undefined,
        account,
      );
      setActive(result.app.active);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="panel" aria-labelledby={nameId} aria-busy={saving}>
      <div className="row panel-head">
        <span className="icon-tile" aria-hidden="true">
          <AppIcon className="icon" size={20} />
        </span>
        <h2 id={nameId}>{app.name}</h2>
        <span className="chip" role="status">
          {active ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <p className="muted">{app.description}</p>
      {!active && !canManage && (
        <p className="small muted">Ask a business owner or admin to enable this app.</p>
      )}
      {error && (
        <p className="callout callout-warn" role="alert">
          Could not update access. {error}
        </p>
      )}
      <div className="row">
        {!saving && (active || canOpenExports) && (
          <Link className={active ? 'btn btn-primary' : 'btn'} to={path}>
            {active ? 'Open app' : 'Open exports'}
          </Link>
        )}
        {canManage && (
          <button
            type="button"
            className={active ? 'btn' : 'btn btn-primary'}
            disabled={saving}
            onClick={() => void changeAccess()}
          >
            {saving ? 'Saving…' : active ? 'Disable' : 'Enable'}
          </button>
        )}
      </div>
    </article>
  );
}

export function WritersBlockAccess({ children }: { children: (active: boolean) => ReactNode }) {
  return (
    <CatalogView key={chosenAccount()}>
      {(catalog) => {
        const app = catalog.apps.find(({ id }) => id === WRITERS_BLOCK);
        return app ? (
          children(app.active)
        ) : (
          <>
            <PageHead title="Writers Block" />
            <div className="panel">
              <p>Writers Block is unavailable for this business.</p>
              <Link to="/apps" className="btn">
                Back to Apps
              </Link>
            </div>
          </>
        );
      }}
    </CatalogView>
  );
}

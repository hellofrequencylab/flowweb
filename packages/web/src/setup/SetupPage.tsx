import { api } from '../api/client';
import { useResource } from '../api/resource';
import type { Setup, SetupStep } from '../api/types';
import { HOSTED } from '../hosted/auth';
import { Link } from '../shell/router';
import { AsOf, Copy, ResourceView } from '../ui-kit/honest';
import { Icon } from '../ui-kit/Icon';
import { PageHead } from '../ui-kit/page';
import { SetupAssistant } from './SetupAssistant';

/** A fix that is a command gets a copy button; anything else is an instruction in words. */
const isCommand = (fix: string) => /^(pnpm|FW_[A-Z_]+=)/.test(fix);

function Fix({ fix }: { fix: string }) {
  if (!isCommand(fix)) return <p className="small">{fix}</p>;
  const parts = fix.split(/, then /);
  return (
    <div className="stack">
      {parts.map((p) => (
        <div key={p} className="row">
          <code className="output">{p}</code>
          <Copy text={p} label="command" />
        </div>
      ))}
    </div>
  );
}

/**
 * FW-C-253: three steps a person reads, each built from the machine's own checks (the same ones `fw setup`
 * prints). A step ticks only when every check under it is really true; the first open check says what to do.
 */
export const STEP_GROUPS: { key: string; title: string; ids: string[] }[] = [
  { key: 'ai', title: 'Connect the AI', ids: ['machine', 'sign_ins'] },
  { key: 'project', title: 'Pick a project', ids: ['project', 'brief'] },
  { key: 'flow', title: 'Turn on a first flow', ids: ['flow'] },
];

export type StepGroup = {
  key: string;
  title: string;
  done: boolean;
  open: SetupStep | null;
  parts: SetupStep[];
};

export function groupsOf(d: Setup): StepGroup[] {
  return STEP_GROUPS.map((g) => {
    const parts = d.steps.filter((s) => g.ids.includes(s.id));
    const open = parts.find((s) => !s.done) ?? null;
    return { key: g.key, title: g.title, done: parts.length > 0 && !open, open, parts };
  });
}

function Step({ g, n, next }: { g: StepGroup; n: number; next: boolean }) {
  return (
    <li className="panel stack" aria-current={next ? 'step' : undefined}>
      <div className="row">
        <Icon name={g.done ? 'done' : 'open'} size={18} label={g.done ? 'Done' : 'Not done'} />
        <strong>
          {n}. {g.title}
        </strong>
        {next && <span className="status status-warn">Next</span>}
      </div>
      <p className="small muted">{(g.open ?? g.parts[g.parts.length - 1])?.detail ?? 'Not reported yet.'}</p>
      {g.open?.fix && <Fix fix={g.open.fix} />}
    </li>
  );
}

export function progressOf(d: Setup): { done: number; total: number } {
  const groups = groupsOf(d);
  return { done: groups.filter((g) => g.done).length, total: groups.length };
}

/** FW-C-039 checks, shown as three steps (FW-C-253). The live-site link is an extra, not a step. */
export function SetupPage() {
  const res = useResource('setup', () => api.setup(), ['runs', 'cards', 'rows']);
  return (
    <>
      <PageHead
        title="Get started"
        lede={
          HOSTED
            ? 'Three steps. Each ticks only when your machine reports it is really true.'
            : 'Three steps. Each ticks only when it is really true on this machine, never from a click.'
        }
      />
      <p className="page-meta">
        <AsOf res={res} />
      </p>
      <SetupAssistant hosted={HOSTED} />
      <ResourceView res={res} what="setup">
        {(d) => {
          const groups = groupsOf(d);
          const p = progressOf(d);
          const next = groups.find((g) => !g.done)?.key ?? null;
          const site = d.steps.find((s) => s.id === 'live_site');
          return (
            <div className="stack">
              <p>
                {p.done === p.total ? 'All three steps are done.' : `${p.done} of ${p.total} steps done.`}
              </p>
              <ol className="stack" style={{ listStyle: 'none', padding: 0 }}>
                {groups.map((g, i) => (
                  <Step key={g.key} g={g} n={i + 1} next={g.key === next} />
                ))}
              </ol>
              {site && !site.done && !HOSTED && (
                <details className="small">
                  <summary>Also see it on flowweb.app</summary>
                  <p className="muted">{site.detail}</p>
                  {site.fix && <Fix fix={site.fix} />}
                </details>
              )}
              {p.done === p.total && (
                <p>
                  Next, watch your flows on <Link to="/">Home</Link>.
                </p>
              )}
            </div>
          );
        }}
      </ResourceView>
    </>
  );
}

/** On the Console until setup is done: how far along, and a link to the next step. Silent otherwise. */
export function SetupNudge() {
  const res = useResource('setup', () => api.setup(), ['runs', 'cards', 'rows']);
  const d = res.data;
  if (!d || d.ready) return null;
  const p = progressOf(d);
  if (p.done === p.total) return null;
  const next = groupsOf(d).find((g) => !g.done);
  return (
    <div className="callout callout-row" role="status" style={{ marginBottom: 'var(--space-6)' }}>
      <span>
        Setup: {p.done} of {p.total} done.{next ? ` Next: ${next.title}.` : ''}
      </span>
      <Link to="/setup" className="btn btn-quiet">
        Continue setup
      </Link>
    </div>
  );
}

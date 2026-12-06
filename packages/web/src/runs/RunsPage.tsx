import { api } from '../api/client';
import { useResource } from '../api/resource';
import type { FlowRun, RunList, RunStatus, RunSummary } from '../api/types';
import { Link, useRouter } from '../shell/router';
import { Donut, Legend, type Slice } from '../ui-kit/flow';
import { AsOf, Empty, ResourceView } from '../ui-kit/honest';
import { Icon } from '../ui-kit/Icon';
import { Figures, PageHead, SectionHead } from '../ui-kit/page';
import { runStatusSpec, SANDBOX, StatusLabel } from '../ui-kit/status';
import { duration, usd, useNow, when } from '../ui-kit/time';
import { FlowRunsTable, flowFilterKey, flowName } from './FlowRuns';
import { RunsTimeline } from './RunsTimeline';
import './results.css';

/** UI filter words → which run statuses they include. */
const FILTERS: Record<string, { label: string; match: (s: RunStatus) => boolean }> = {
  active: {
    label: 'Active',
    match: (s) => ['queued', 'starting', 'running', 'paused', 'checking'].includes(s),
  },
  succeeded: { label: 'Checked', match: (s) => s === 'artifact_verified' },
  unchecked: { label: 'Not checked yet', match: (s) => s === 'finished_unchecked' },
  failed: { label: 'Failed', match: (s) => ['failed', 'timed_out', 'claimed_unverified'].includes(s) },
  halted: { label: 'Halted by you', match: (s) => s === 'halted' },
  cancelled: { label: 'Cancelled', match: (s) => s === 'cancelled' },
};

export function RunsTable({ runs, compact = false }: { runs: RunSummary[]; compact?: boolean }) {
  const now = useNow(15_000);
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Run</th>
            {!compact && <th>Row</th>}
            <th>Status</th>
            <th className="hide-narrow">Agent</th>
            <th className="hide-narrow">Started</th>
            <th className="hide-narrow num">Duration</th>
            <th className="num">Cost</th>
            <th className="hide-narrow">Sandbox</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const spec = runStatusSpec(r.status, r.heartbeat_at ?? undefined, now);
            return (
              <tr key={r.run_id}>
                <td className="mono">
                  <Link to={`/runs/${r.run_id}`}>{r.run_id}</Link>
                </td>
                {!compact && <td className="mono">{r.row_id ?? 'unknown'}</td>}
                <td>
                  <StatusLabel spec={spec} />
                </td>
                <td className="hide-narrow">
                  {r.role ?? 'agent'} · {r.vendor}
                </td>
                <td className="hide-narrow">{r.started_at ? when(r.started_at, now) : 'not started'}</td>
                <td className="hide-narrow num">
                  {r.started_at ? duration(r.started_at, r.ended_at, now) : ''}
                </td>
                <td className="num">{usd(r.cost_usd, r.cost_estimated)}</td>
                <td className="hide-narrow">
                  <StatusLabel spec={SANDBOX[r.sandbox]} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Flow reports record completion, but have no artifact-verification field.
// Keep them outside the Checked category until verification is actually available.
const flowResultFilter = (run: FlowRun) =>
  flowFilterKey(run) === 'succeeded' ? 'unchecked' : flowFilterKey(run);

/** Agent runs and flow runs (FW-C-075), read together; the older of the two reads is the page's age. */
async function loadRuns(): Promise<RunList & { flow_runs: FlowRun[] }> {
  const [a, f] = await Promise.all([api.runs(), api.flowRuns()]);
  return { runs: a.runs, flow_runs: f.flow_runs, data_as_of: [a.data_as_of, f.data_as_of].sort()[0] };
}

export function RunsPage() {
  const { loc, go } = useRouter();
  const status = loc.query.get('status') ?? '';
  const vendor = loc.query.get('vendor') ?? '';
  const res = useResource('runs', loadRuns, ['runs', 'dawn']);
  const names = useResource('result:flow-names', api.supervisor, ['runs']);
  const flowNames = new Map(names.data?.flows?.map((flow) => [flow.key, flow.name]) ?? []);
  const now = useNow(30_000);
  const all = res.data?.runs ?? [];
  const flows = res.data?.flow_runs ?? [];
  const total = all.length + flows.length;
  const current = res.honesty === 'current';
  const group = loc.query.get('group') ?? '';
  const runs = all.filter(
    (run) => (!status || FILTERS[status]?.match(run.status)) && (!vendor || run.vendor === vendor),
  );
  const flowRuns = flows.filter((run) => !status || flowResultFilter(run) === status);
  const availableGroups = [...new Set(resultRows(all, flows, flowNames).map((row) => row.group))];
  const shown = resultRows(runs, flowRuns, flowNames).filter((row) => !group || row.group === group);
  const unchecked = shown.filter((row) => row.unchecked).length;
  const TONES: Record<string, Slice['tone']> = {
    active: 'active',
    succeeded: 'ok',
    unchecked: 'neutral',
    failed: 'fail',
    halted: 'stop',
    cancelled: 'neutral',
  };
  const slices: Slice[] = Object.entries(FILTERS).map(([k, f]) => ({
    key: k,
    label: f.label,
    value:
      all.filter((r) => f.match(r.status)).length + flows.filter((r) => flowResultFilter(r) === k).length,
    tone: TONES[k],
  }));
  const set = (k: string, v: string) => {
    const q = new URLSearchParams(loc.query);
    if (v) q.set(k, v);
    else q.delete(k);
    go(`/runs${q.toString() ? `?${q}` : ''}`);
  };
  return (
    <div className="results-page">
      <PageHead
        overline="Results"
        title="What got done."
        lede={<AsOf res={res} />}
        aside={
          <Figures
            label="Results at a glance"
            items={[
              { label: 'results recorded', value: current ? shown.length : 'Unknown' },
              { label: 'not checked yet', value: current ? unchecked : 'Unknown' },
            ]}
          />
        }
      />
      <ResourceView res={res} what="runs">
        {(d) => {
          const vendors = [...new Set(d.runs.map((r) => r.vendor))].sort();
          return (
            <>
              <ResultFeed
                runs={runs}
                flows={flowRuns}
                flowNames={flowNames}
                availableGroups={availableGroups}
                group={group}
                setGroup={(value) => set('group', value)}
                now={now}
                current={current}
              />
              <details className="results-details" open={Boolean(status || vendor)}>
                <summary>Run details and filters</summary>
                <div className="results-telemetry">
                  <div className="dash-tile-body runs-aside">
                    <Donut slices={slices} center={total} sub="runs" label={`${total} recorded runs`} />
                    <Legend slices={slices} hrefFor={(slice) => `/runs?status=${slice.key}`} />
                  </div>
                  <RunsTimeline runs={d.runs} flows={d.flow_runs} now={now} />
                  <fieldset className="filters section">
                    <legend className="visually-hidden">Filters</legend>
                    <label>
                      Status
                      <select value={status} onChange={(e) => set('status', e.target.value)}>
                        <option value="">All</option>
                        {Object.entries(FILTERS).map(([k, f]) => (
                          <option key={k} value={k}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Vendor
                      <select value={vendor} onChange={(e) => set('vendor', e.target.value)}>
                        <option value="">All</option>
                        {vendors.map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                  </fieldset>
                  <section className="section" aria-labelledby="flow-runs-h">
                    <div className="panel-head">
                      <h2 id="flow-runs-h">Flow runs</h2>
                      <span className="asof">{flowRuns.length} shown</span>
                    </div>
                    {flowRuns.length === 0 ? (
                      <p className="small muted">No flow cycles or digests match.</p>
                    ) : (
                      <FlowRunsTable runs={flowRuns} />
                    )}
                  </section>
                  <section className="section" aria-labelledby="agent-runs-h">
                    <div className="panel-head">
                      <h2 id="agent-runs-h">Agent runs</h2>
                    </div>
                    {d.runs.length === 0 ? (
                      <p className="small muted">
                        No agent runs yet. They show here when an agent works a ledger row.
                      </p>
                    ) : runs.length === 0 ? (
                      <Empty title="No runs match">Checked {d.runs.length} runs against these filters.</Empty>
                    ) : (
                      <RunsTable runs={runs} />
                    )}
                  </section>
                </div>
              </details>
            </>
          );
        }}
      </ResourceView>
    </div>
  );
}

/** A recorded outcome leads with its result; operational detail stays in the disclosure below. */
function ResultFeed({
  runs,
  flows,
  flowNames,
  availableGroups,
  group,
  setGroup,
  now,
  current,
}: {
  runs: RunSummary[];
  flows: FlowRun[];
  flowNames: Map<string, string>;
  availableGroups: string[];
  group: string;
  setGroup: (group: string) => void;
  now: number;
  current: boolean;
}) {
  const outcomes = resultRows(runs, flows, flowNames);
  const groups = availableGroups;
  const shown = group ? outcomes.filter((outcome) => outcome.group === group) : outcomes;
  return (
    <section className="results-feed" aria-label="Recorded results">
      <fieldset className="results-groups" aria-label="Filter results">
        {['', ...groups].map((name) => (
          <button
            type="button"
            key={name}
            title={name || 'All'}
            aria-pressed={group === name}
            onClick={() => setGroup(name)}
          >
            {name || 'All'}
          </button>
        ))}
      </fieldset>
      {shown.length === 0 && (
        <Empty title="No results to show">
          Completed work will appear here. Active work remains in run details.
        </Empty>
      )}
      {groups
        .filter((name) => shown.some((outcome) => outcome.group === name))
        .map((name) => (
          <section className="results-group" key={name} aria-label={`${name} results`}>
            <SectionHead
              title={name}
              meta={`${shown.filter((outcome) => outcome.group === name).length} result${shown.filter((outcome) => outcome.group === name).length === 1 ? '' : 's'}`}
            />
            <ul className="result-list">
              {shown
                .filter((outcome) => outcome.group === name)
                .map((outcome) => (
                  <li className="result-item" key={outcome.key}>
                    <span
                      className={`icon-tile tone-${current ? outcome.status.tone : 'unknown'}`}
                      aria-hidden="true"
                    >
                      <Icon name={current ? outcome.status.icon : 'unknown'} size={20} />
                    </span>
                    <span className="result-copy">
                      <strong>{outcome.title}</strong>
                      <span className="small muted">
                        {current ? outcome.status.word : 'Last known result'}
                        {outcome.detail && ` · ${outcome.detail}`}
                      </span>
                    </span>
                    <span className="result-time">{outcome.at ? when(outcome.at, now) : 'Time unknown'}</span>
                    {outcome.to && (
                      <Link
                        to={outcome.to}
                        className="btn btn-quiet"
                        aria-label={`Open ${outcome.title} for ${name}`}
                      >
                        Open
                      </Link>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      <p className="small muted">
        Checked means the recorded artifact passed verification. Flow reports have not been checked.
      </p>
    </section>
  );
}

function resultRows(runs: RunSummary[], flows: FlowRun[], flowNames: Map<string, string>) {
  const agents = runs
    .filter((run) => !FILTERS.active.match(run.status))
    .map((run) => ({
      key: `agent:${run.run_id}`,
      unchecked: run.status === 'finished_unchecked',
      group: run.row_id ?? 'Agent work',
      title:
        run.status === 'artifact_verified'
          ? 'Work checked'
          : run.status === 'finished_unchecked'
            ? 'Work finished'
            : runStatusSpec(run.status).word,
      detail: `${run.role?.replaceAll('_', ' ') ?? 'agent'} · ${run.vendor}`,
      status: runStatusSpec(run.status),
      at: run.ended_at ?? run.started_at,
      to: `/runs/${encodeURIComponent(run.run_id)}`,
    }));
  const reports = flows.map((run) => ({
    key: `flow:${run.id}`,
    unchecked: flowResultFilter(run) === 'unchecked',
    group: flowNames.get(run.flow) ?? flowName(run),
    title:
      run.outcome === 'drafted'
        ? `${run.drafts} draft${run.drafts === 1 ? '' : 's'} prepared`
        : run.outcome === 'published'
          ? 'Flow published'
          : run.outcome === 'dry'
            ? 'Nothing drafted'
            : run.outcome === 'failed'
              ? 'Flow could not finish'
              : 'Outcome unknown',
    detail: run.reason || (run.outcome === 'drafted' ? `${run.found} leads found` : ''),
    status:
      run.outcome === 'failed'
        ? ({ word: 'Problem', tone: 'fail', icon: 'fail' } as const)
        : ({
            word: run.outcome === 'unknown' ? 'Unknown' : 'Not checked yet',
            tone: 'unknown',
            icon: 'notverified',
          } as const),
    at: run.ended_at ?? run.started_at,
    to: run.kind === 'cycle' ? `/flows/${encodeURIComponent(run.flow)}` : undefined,
  }));
  return [...agents, ...reports].sort(
    (a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0),
  );
}

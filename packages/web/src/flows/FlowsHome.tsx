import { type CSSProperties, useState } from 'react';
import { api } from '../api/client';
import { useLive, useStatusResource } from '../api/live';
import { type Resource, useResource } from '../api/resource';
import type { Envelope, Supervisor, SupervisorFlow } from '../api/types';
import { Problems } from '../dawn/DawnLog';
import { RegionProgress } from '../dawn/Today';
import { Link } from '../shell/router';
import { FlowLine, FlowRing, type FlowState, type Hue, hueAt, initials, StageHeader } from '../ui-kit/flow';
import { Icon } from '../ui-kit/Icon';
import { Figures, PageHead, SectionHead } from '../ui-kit/page';
import { clock, useNow } from '../ui-kit/time';
import { stateOf } from './drafts';
import { DIAL, flowSpec } from './flowState';
import { MoreProfiles } from './MoreProfiles';
import { liveFlows } from './visible';
import { WikiCard } from './WikiPages';
import './flows-home.css';

/** Every flow moves through the same five stages. Nothing is sent by FlowWeb: "Sent" is the Owner's send. */
export const FLOW_STAGES = ['Find', 'Draft', 'You check', 'Sent', 'Replies'] as const;

/** Where one flow is worked: its own page. */
export const flowHref = (key: string) => `/flows/${encodeURIComponent(key)}`;

export type Counts = { ready: number; blanks: number; sent: number; replied: number; total: number };
export type DraftCounts = Envelope & { byFlow: Record<string, Counts | null> };

/** Drafts per flow, counted by state. A flow whose drafts fwd did not answer for is null, never zero. */
export async function draftCounts(): Promise<DraftCounts> {
  const s = await api.supervisor().then((s) => ({ ...s, flows: liveFlows(s.flows) }));
  const byFlow: Record<string, Counts | null> = {};
  const asOf: string[] = [s.data_as_of];
  await Promise.all(
    s.flows.map(async (f) => {
      try {
        const l = await api.flowDrafts(f.key);
        asOf.push(l.data_as_of);
        const c: Counts = { ready: 0, blanks: 0, sent: 0, replied: 0, total: l.drafts.length };
        for (const d of l.drafts) {
          const st = stateOf(d);
          if (st === 'Ready') c.ready++;
          else if (st === 'Has blanks') c.blanks++;
          else if (st === 'Sent') c.sent++;
          else if (st === 'Replied' || st === 'Said no') c.replied++;
        }
        byFlow[f.key] = c;
      } catch {
        byFlow[f.key] = null;
      }
    }),
  );
  return { data_as_of: asOf.sort()[0], byFlow };
}

export interface Position {
  at: number;
  state: FlowState;
  word: string;
}

/**
 * Where a flow is on its five stages, from what fwd reported and nothing else. A running cycle finds and
 * drafts; ready drafts wait at You check; a held flow stays still and names its gate.
 */
export function positionOf(f: SupervisorFlow, c: Counts | null | undefined): Position {
  if (f.gate === 'kill_switch' || f.gate === 'supervisor_paused')
    return { at: 0, state: 'paused', word: flowSpec(f).word };
  if (f.state === 'running') return { at: 1, state: 'running', word: 'Working' };
  if (c && c.ready > 0) return { at: 2, state: 'waiting', word: `${c.ready} to check` };
  if (f.gate === 'open_asks') return { at: 2, state: 'waiting', word: 'Needs your answers' };
  if (!f.enabled) return { at: 0, state: 'quiet', word: 'Off' };
  if (f.gate && ['no_engine', 'cap_required', 'budget', 'stalled', 'dial_unapproved'].includes(f.gate))
    return { at: 0, state: 'problem', word: flowSpec(f).word };
  const at = !c ? 0 : c.replied > 0 ? 4 : c.sent > 0 ? 3 : c.total > 0 ? 2 : 0;
  return { at, state: at === 0 ? 'quiet' : 'held', word: flowSpec(f).word };
}

/**
 * FW-C-251: Home's one status line, as on a customer's Your site page: working, or the one thing to do.
 * Null while fwd has not answered, so the page never claims a state it has not seen.
 */
export function homeLine(s: Supervisor | null, c: DraftCounts | null, cards: number | null): string | null {
  if (!s) return null;
  if (s.kill_switch) return 'Everything is stopped.';
  if (s.paused) return 'Your flows are paused.';
  const broken = s.flows.filter((f) => positionOf(f, c?.byFlow[f.key]).state === 'problem').length;
  if (broken > 0) return `${broken} flow${broken === 1 ? ' needs' : 's need'} a fix.`;
  if (!c || cards == null) return null;
  const ready = Object.values(c.byFlow).reduce((n, x) => n + (x?.ready ?? 0), 0);
  const waiting = ready + cards;
  const on = s.flows.filter((f) => f.enabled).length;
  const head = `${on} flow${on === 1 ? '' : 's'} on.`;
  return waiting > 0
    ? `${head} ${waiting === 1 ? '1 thing waits' : `${waiting} things wait`} for you.`
    : `${head} Nothing needs you.`;
}

const hueOf = (i: number): Hue => hueAt(i);
/** fwd sends null for a cap that is not set: never crash on it. */
const money = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n) ? `$${n.toFixed(2)}` : null;
const unknown = <span className="fact-unknown">Unknown</span>;

function greeting(now: number) {
  const h = new Date(now).getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** What the Supervisor is doing, in one word. */
function supervisorWord(s: Supervisor | null): { word: string; tone: string } {
  if (!s) return { word: 'Unknown', tone: 'unknown' };
  if (s.kill_switch) return { word: 'Stopped', tone: 'stop' };
  if (s.paused) return { word: 'Paused', tone: 'paused' };
  if (s.running > 0) return { word: 'Working', tone: 'running' };
  return { word: 'Resting', tone: 'quiet' };
}

/**
 * Home. Readable workflow rings and a filterable five-stage map show the real work and what needs you.
 * Anything fwd did not answer reads Unknown, never zero.
 */
export function FlowsHome() {
  const sup = useResource(
    'supervisor',
    () => api.supervisor().then((s) => ({ ...s, flows: liveFlows(s.flows) })),
    ['runs', 'cards'],
  );
  const counts = useResource('home:drafts', draftCounts, ['runs', 'cards']);
  const act = useResource('flow:neighborhood-activation', () => api.activationFlow(), ['runs', 'cards']);
  const st = useStatusResource();
  const { connection } = useLive();
  const now = useNow();
  const s = sup.honesty === 'current' ? sup.data : null;
  const c = counts.honesty === 'current' ? counts.data : null;
  const status = st.honesty === 'current' ? st.data : null;
  const ready = c
    ? Object.values(c.byFlow).reduce((n, x) => (x && n != null ? n + x.ready : null), 0 as number | null)
    : null;
  const sw = supervisorWord(s);
  const timeOfDay = new Date(now).getHours();
  const dayPart = timeOfDay < 12 ? 'morning' : timeOfDay < 18 ? 'afternoon' : 'evening';

  return (
    <div className="flows-home">
      <PageHead
        script={greeting(now)}
        title={homeLine(s, c, status ? status.cards_open : null) ?? `Here is your ${dayPart}.`}
        aside={
          <Figures
            label="Right now"
            items={[
              { label: 'running now', value: s ? s.running : unknown, tone: 'active' },
              { label: 'drafts to check', value: ready ?? unknown, tone: ready ? 'waiting' : undefined },
              {
                label: 'decisions waiting',
                value: status ? status.cards_open : unknown,
                tone: status?.cards_open ? 'waiting' : undefined,
              },
              {
                label: 'spent today',
                value: money(status?.spend_today?.usd) ?? unknown,
                of: money(status?.spend_today?.cap_usd)
                  ? `of ${money(status?.spend_today?.cap_usd)}`
                  : undefined,
              },
            ]}
          />
        }
      />
      <Problems status={st.data} down={connection === 'down'} />
      <NeedsYou drafts={ready} cards={status ? status.cards_open : null} asOf={c?.data_as_of ?? null} />

      <section className="flows-home-section" aria-labelledby="sup-title">
        <SectionHead
          id="sup-title"
          overline={s ? `${s.flows.length} workflow${s.flows.length === 1 ? '' : 's'}` : 'Workflows'}
          title="Your workflows"
          meta={sup.asOf ? `updated ${clock(sup.asOf)}` : undefined}
        />
        <WorkflowOrbits res={sup} counts={c} word={sw} />
      </section>

      <section className="flows-home-section" aria-labelledby="every-flow">
        <SectionHead id="every-flow" title="Every workflow" meta="Open a workflow to tune it" />
        <EveryFlow sup={s} counts={c} loading={sup.honesty === 'loading'} />
      </section>

      <WikiCard />
      <MoreProfiles />

      <section className="flows-home-section" aria-label="What the flows are moving">
        <SectionHead title="What they are moving" />
        <RegionProgress res={act} />
      </section>
    </div>
  );
}

/** The one saffron moment: what waits on you. Shown quietly, without saffron, when nothing does. */
function NeedsYou({
  drafts,
  cards,
  asOf,
}: {
  drafts: number | null;
  cards: number | null;
  asOf: string | null;
}) {
  const n = drafts != null && cards != null ? drafts + cards : null;
  if (n == null)
    return (
      <div className="needs-strip needs-strip-unknown">
        <span className="needs-strip-label muted">What needs you is Unknown until fwd answers.</span>
      </div>
    );
  if (n === 0)
    return (
      <div className="needs-strip needs-strip-clear">
        <Icon name="verified" size={18} />
        <span className="needs-strip-label">
          Nothing needs you. <span className="muted">Checked {clock(asOf)}.</span>
        </span>
      </div>
    );
  return (
    <section className="needs-strip" aria-label="Needs you">
      <span className="needs-strip-mark" aria-hidden="true">
        <Icon name="waiting" size={18} />
      </span>
      <span className="needs-strip-label">{n} need you</span>
      <span className="flows-home-chips">
        {(drafts ?? 0) > 0 && (
          <Link to="/inbox" className="flows-home-chip">
            <Icon name="send" size={14} /> {drafts} draft{drafts === 1 ? '' : 's'} ready to send
          </Link>
        )}
        {(cards ?? 0) > 0 && (
          <Link to="/inbox" className="flows-home-chip">
            <Icon name="signoffs" size={14} /> {cards} decision{cards === 1 ? '' : 's'} waiting
          </Link>
        )}
      </span>
      <Link to="/inbox" className="btn btn-primary">
        Review all
      </Link>
    </section>
  );
}

/** One real workflow per orbit. A CSS grid keeps names and rings readable at every width. */
function WorkflowOrbits({
  res,
  counts,
  word,
}: {
  res: Resource<Supervisor>;
  counts: DraftCounts | null;
  word: { word: string; tone: string };
}) {
  const s = res.data;
  const stale = res.honesty !== 'current';
  if (!s)
    return (
      <p className="small muted">
        {res.honesty === 'loading'
          ? 'Checking your workflows.'
          : 'Workflow states are Unknown until fwd answers.'}
      </p>
    );
  return (
    <>
      <fieldset className="workflow-supervisor" aria-label={`Supervisor: ${word.word}`}>
        <span>Supervisor</span> <strong>{stale ? 'Unknown' : word.word}</strong>{' '}
        <span>
          {stale ? 'Last known ' : ''}
          {s.running} of {s.max_concurrent} running
        </span>
      </fieldset>
      <ul className="workflow-orbits" aria-label="Flows the Supervisor runs">
        {s.flows.map((flow, index) => {
          const position = stale
            ? { at: 0, state: 'unknown' as const, word: 'Unknown' }
            : positionOf(flow, counts?.byFlow[flow.key]);
          return (
            <li key={flow.key}>
              <Link
                to={flowHref(flow.key)}
                className={`workflow-orbit is-${position.state}`}
                style={{ '--orbit-hue': `var(--flow-${hueOf(index)})` } as CSSProperties}
              >
                <FlowRing
                  hue={hueOf(index)}
                  at={position.at}
                  state={position.state}
                  size={150}
                  stages={FLOW_STAGES}
                  label={initials(flow.name)}
                  title=""
                />
                <span className="workflow-orbit-name">{flow.name}</span>
                <span className={`workflow-orbit-state fs-${position.state}`}>{position.word}</span>
                <span className="workflow-orbit-dial">{DIAL[flow.dial]}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <Link to="/start" className="workflow-orbit workflow-orbit-add">
            <span className="workflow-add-ring" aria-hidden="true">
              +
            </span>
            <span className="workflow-orbit-name">Add a flow</span>
          </Link>
        </li>
      </ul>
    </>
  );
}

const FILTERS = [
  ['all', 'All'],
  ['waiting', 'Needs you'],
  ['running', 'Running'],
  ['problem', 'Problems'],
] as const;
type WorkflowFilter = (typeof FILTERS)[number][0];

/** Each flow as a line through its five stages, with the reason it is where it is. */
function EveryFlow({
  sup,
  counts,
  loading,
}: {
  sup: Supervisor | null;
  counts: DraftCounts | null;
  loading: boolean;
}) {
  const [filter, setFilter] = useState<WorkflowFilter>('all');
  const matches = (flow: SupervisorFlow, category: WorkflowFilter) => {
    if (category === 'all') return true;
    const position = positionOf(flow, counts?.byFlow[flow.key]);
    return category === 'waiting'
      ? position.state === 'waiting' || (counts?.byFlow[flow.key]?.ready ?? 0) > 0
      : position.state === category;
  };
  if (!sup)
    return (
      <p className="small muted">
        {loading ? 'Checking the flows.' : 'Flow states are Unknown until fwd answers.'}
      </p>
    );
  if (sup.flows.length === 0)
    return (
      <p className="small muted">
        No flows yet. <Link to="/setup">Add your first flow</Link>.
      </p>
    );
  const shown = sup.flows.filter((flow) => matches(flow, filter));
  return (
    <div className="workflow-map-section">
      <fieldset className="workflow-filters" aria-label="Show workflows">
        {FILTERS.map(([key, label]) => (
          <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {label} <span>{sup.flows.filter((flow) => matches(flow, key)).length}</span>
          </button>
        ))}
      </fieldset>
      <div className="flow-map flows-home-map">
        <StageHeader stages={FLOW_STAGES} />
        <ul className="flows-home-lines" aria-label="Flows">
          {shown.map((f) => {
            const i = sup.flows.findIndex((flow) => flow.key === f.key);
            const c = counts?.byFlow[f.key];
            const p = positionOf(f, c);
            return (
              <li key={f.key}>
                <FlowLine
                  name={f.name}
                  meta={f.reason || undefined}
                  hue={hueOf(i)}
                  at={p.at}
                  state={p.state}
                  word={p.word}
                  stages={FLOW_STAGES}
                  when={c ? `${c.sent} sent · ${c.replied} replied` : undefined}
                  to={flowHref(f.key)}
                />
              </li>
            );
          })}
        </ul>
        {shown.length === 0 && <p className="flow-map-empty">No workflows match this filter.</p>}
      </div>
    </div>
  );
}

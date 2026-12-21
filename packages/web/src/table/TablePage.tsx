import { useEffect, useState } from 'react';
import { api, clientSites } from '../api/client';
import { useResource } from '../api/resource';
import type { CardSummary } from '../api/types';
import { DraftsInbox } from '../flows';
import { TableCleared } from '../rewards/Rewards';
import { chordPending, useKeys } from '../shell/keys';
import { usePrefs } from '../shell/prefs';
import { Link, useRouter } from '../shell/router';
import { FlowRing, hueFor } from '../ui-kit/flow';
import { AsOf, Empty, LoadError, Loading, StaleNotice } from '../ui-kit/honest';
import { Icon } from '../ui-kit/Icon';
import { PageHead } from '../ui-kit/page';
import { age, clock, useNow, when } from '../ui-kit/time';
import { CardView, type Decided } from './CardView';
import { useInboxFlows, useReadyMessages } from './waiting';
import './needs-you.css';

export const VARIANT_LABEL: Record<CardSummary['variant'], string> = {
  approve: 'Approve or deny',
  choose: 'Choose',
  answer: 'Answer',
  review: 'Review',
  unblock: 'Unblock',
};

/** Progress through today's table, kept per browser tab. */
/** One line on what waits: "2 messages to send and 1 decision". Unknown counts are left out, never zero. */
export function waitingLine(messages: number | null, decisions: number | null): string {
  const parts: string[] = [];
  if (messages !== null) parts.push(`${messages} message${messages === 1 ? '' : 's'} to send`);
  if (decisions !== null) parts.push(`${decisions} decision${decisions === 1 ? '' : 's'}`);
  if (parts.length === 0) return 'Messages to send and decisions FlowWeb needs from you.';
  if (messages === 0 && decisions === 0) return 'Nothing needs you right now.';
  return `${parts.join(' and ')} waiting on you.`;
}

function useSessionProgress() {
  const key = 'fw.table.session';
  const read = () => {
    try {
      const v = JSON.parse(sessionStorage.getItem(key) ?? 'null') as {
        day: string;
        answered: number;
        startedAt: string;
      } | null;
      if (v && v.day === new Date().toDateString()) return v;
    } catch {
      /* ignore */
    }
    return { day: new Date().toDateString(), answered: 0, startedAt: new Date().toISOString() };
  };
  const [p, setP] = useState(read);
  const bump = () =>
    setP((o) => {
      const n = { ...o, answered: o.answered + 1 };
      try {
        sessionStorage.setItem(key, JSON.stringify(n));
      } catch {
        /* ignore */
      }
      return n;
    });
  return { ...p, bump };
}

type QueueItem = { kind: 'card' | 'flow'; id: string };

export function TablePage({ cardId }: { cardId?: string }) {
  const list = useResource('cards', api.cards, ['cards']);
  const { go } = useRouter();
  const { prefs } = usePrefs();
  const now = useNow();
  const progress = useSessionProgress();
  const messages = useReadyMessages();
  const inboxFlows = useInboxFlows();
  const [flowKey, setFlowKey] = useState<string | null>(null);
  const [visitedFlows, setVisitedFlows] = useState<string[]>([]);
  const [showEvidence, setShowEvidence] = useState(true);
  const [last, setLast] = useState<Decided | null>(null);
  const [cleared, setCleared] = useState<{ count: number; minutes: number } | null>(null);
  const cards = list.data?.cards ?? [];
  const selectedFlow = cardId
    ? undefined
    : (inboxFlows.find((flow) => flow.key === flowKey)?.key ??
      (list.honesty === 'current' && cards.length === 0 && messages !== null && messages > 0
        ? inboxFlows[0]?.key
        : undefined));
  const selected = selectedFlow ? undefined : (cardId ?? cards[0]?.id);
  const idx = cards.findIndex((card) => card.id === selected);
  const queue: QueueItem[] = [
    ...cards.map((card) => ({ kind: 'card' as const, id: card.id })),
    ...inboxFlows.map((flow) => ({ kind: 'flow' as const, id: flow.key })),
  ];
  const position = queue.findIndex(
    (item) => item.kind === (selectedFlow ? 'flow' : 'card') && item.id === (selectedFlow ?? selected),
  );

  useEffect(() => {
    if (!cardId && !flowKey && cards[0] && list.honesty === 'current') go(`/inbox/${cards[0].id}`);
  }, [cardId, flowKey, cards, list.honesty, go]);
  useEffect(() => {
    if (selectedFlow)
      setVisitedFlows((previous) =>
        previous.includes(selectedFlow) ? previous : [...previous, selectedFlow],
      );
  }, [selectedFlow]);

  function choose(item: QueueItem) {
    setFlowKey(item.kind === 'flow' ? item.id : null);
    go(item.kind === 'card' ? `/inbox/${item.id}` : '/inbox');
  }
  function move(offset: number) {
    const item = queue[Math.max(0, Math.min(queue.length - 1, position + offset))];
    if (item) choose(item);
  }
  useKeys(
    {
      j: () => {
        if (!chordPending()) move(1);
      },
      k: () => {
        if (!chordPending()) move(-1);
      },
      enter: (event) => {
        if (!(event.target as HTMLElement).closest('button, a, input, textarea, select'))
          document.getElementById('card-heading')?.focus();
      },
      e: () => setShowEvidence((value) => !value),
    },
    prefs.shortcuts,
  );

  const onDecided = (decision: Decided) => {
    setLast(decision);
    progress.bump();
    const remaining = cards.filter((card) => card.id !== decision.cardId);
    list.reload();
    if (remaining.length) go(`/inbox/${remaining[Math.max(0, Math.min(idx, remaining.length - 1))].id}`);
    else {
      setCleared({
        count: progress.answered + 1,
        minutes: Math.max(1, Math.round((Date.now() - Date.parse(progress.startedAt)) / 60000)),
      });
      go('/inbox');
    }
  };
  const mountedFlows = [...new Set([...visitedFlows, ...(selectedFlow ? [selectedFlow] : [])])];
  return (
    <div className="needs-page">
      <PageHead
        title="Needs you"
        lede={
          <>
            {waitingLine(messages, list.honesty === 'current' ? cards.length : null)}
            <span className="page-meta">
              <AsOf res={list} />
            </span>
          </>
        }
        aside={
          <p className="needs-shortcuts small muted">
            <kbd>J</kbd> <kbd>K</kbd> move · <kbd>E</kbd> evidence
          </p>
        }
      />
      {last && (
        <p className="callout callout-ok" role="status">
          {last.summary} Recorded {clock(last.at)}.
        </p>
      )}
      {list.honesty === 'loading' && <Loading what="decisions" />}
      {!list.data && list.honesty !== 'loading' && (
        <LoadError what="the decision cards" error={list.error} onRetry={list.reload} />
      )}
      {list.data && list.honesty === 'stale' && <StaleNotice res={list} what="list of cards" />}
      {list.honesty === 'current' &&
        cards.length === 0 &&
        cleared &&
        prefs.rewards &&
        prefs.rewardTableCleared && (
          <TableCleared count={cleared.count} minutes={cleared.minutes} checkedAt={list.asOf!} />
        )}
      <div className="needs-layout">
        <nav className="needs-queue" aria-label="Review queue">
          <section aria-labelledby="inbox-decisions-h">
            <h2 id="inbox-decisions-h" className="overline">
              Decisions{list.honesty === 'current' ? ` (${cards.length})` : ''}
            </h2>
            <ol className="queue" aria-label="Waiting cards">
              {cards.map((card) => (
                <li key={card.id}>
                  <button
                    type="button"
                    className="queue-item"
                    aria-current={card.id === selected ? 'true' : undefined}
                    onClick={() => choose({ kind: 'card', id: card.id })}
                  >
                    <span className="queue-kind">
                      <FlowRing
                        hue={hueFor(card.project_name ?? card.row_id ?? card.id)}
                        at={3}
                        state="waiting"
                        size={24}
                        title=""
                      />
                      {VARIANT_LABEL[card.variant]}
                    </span>
                    <span className="queue-title">{card.title}</span>
                    <span className="xs muted">
                      {card.project_name ? `${card.project_name} · ` : ''}
                      waiting {age(card.created_at, now).replace(' ago', '')}
                      {card.deadline_at ? ` · due ${when(card.deadline_at, now)}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            {list.honesty === 'current' && cards.length === 0 && (
              <p className="small muted">No decisions waiting.</p>
            )}
          </section>
          <SiteChanges />
          <section aria-labelledby="inbox-messages-h">
            <h2 id="inbox-messages-h" className="overline">
              Messages to send{messages !== null ? ` (${messages})` : ''}
            </h2>
            <ol className="queue" aria-label="Message flows">
              {inboxFlows.map((flow) => (
                <li key={flow.key}>
                  <button
                    type="button"
                    className="queue-item"
                    aria-current={flow.key === selectedFlow ? 'true' : undefined}
                    onClick={() => choose({ kind: 'flow', id: flow.key })}
                  >
                    <span className="queue-kind">
                      <Icon name="mail" size={18} />
                      Check and send yourself
                    </span>
                    <span className="queue-title">{flow.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </nav>
        <div className="needs-review">
          {queue.length > 1 && (
            <nav className="needs-steps" aria-label="Move between requests">
              <button
                type="button"
                className="btn btn-small"
                disabled={position <= 0}
                onClick={() => move(-1)}
              >
                <Icon name="arrow-left" /> Previous
              </button>
              <span className="small muted">
                {position >= 0 ? `${position + 1} of ${queue.length}` : 'Review queue'}
              </span>
              <button
                type="button"
                className="btn btn-small"
                disabled={position < 0 || position >= queue.length - 1}
                onClick={() => move(1)}
              >
                Next <Icon name="arrow-right" />
              </button>
            </nav>
          )}
          {selected && (
            <CardView
              key={selected}
              id={selected}
              showEvidence={showEvidence}
              onToggleEvidence={() => setShowEvidence((value) => !value)}
              onDecided={onDecided}
            />
          )}
          {mountedFlows.map((key) => {
            const flow = inboxFlows.find((item) => item.key === key);
            return (
              flow && (
                <div key={key} hidden={key !== selectedFlow} inert={key !== selectedFlow}>
                  <DraftsInbox flow={flow.key} title={flow.title} compact />
                </div>
              )
            );
          })}
          {!selected && !selectedFlow && list.honesty === 'current' && (
            <Empty title="No decisions waiting.">
              {messages === 0 ? 'Nothing needs you.' : 'Message availability is still being checked.'}
              <span className="muted"> Checked {clock(list.asOf)}.</span>
            </Empty>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * FW-C-252: a site change waiting for a yes is one more thing that needs you, so it sits in the same queue.
 * It opens on the Your site page, where the preview, Approve and Undo live. Hidden when none waits.
 */
function SiteChanges() {
  const res = useResource('client-sites', () => clientSites.list(), []);
  const waiting = (res.data?.sites ?? []).flatMap((site) =>
    site.proposals.filter((p) => p.status === 'open').map((p) => ({ site, p })),
  );
  if (waiting.length === 0) return null;
  return (
    <section aria-labelledby="inbox-site-h">
      <h2 id="inbox-site-h" className="overline">
        Site changes ({waiting.length})
      </h2>
      <ol className="queue" aria-label="Site changes">
        {waiting.map(({ site, p }) => (
          <li key={`${site.id}-${p.id}`}>
            <Link to="/site" className="queue-item">
              <span className="queue-kind">
                <Icon name="external" size={18} />
                Preview, then approve or undo
              </span>
              <span className="queue-title">{p.title}</span>
              <span className="xs muted">{site.name}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

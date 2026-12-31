// FW-C-293 and FW-C-294: the pages a local AI on this machine writes for an offline wiki. Progress, pause, and one page at a
// time to read and answer. Page text began on the open internet: it is shown as plain text, with no links or
// markup of its own. The only links are the sources' own https addresses, listed under the page.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import { useResource } from '../api/resource';
import type { WikiPage, WikiPageRow, WikiTitle, WikiPages as WikiView } from '../api/types';
import { Link } from '../shell/router';
import { Button } from '../ui-kit/Button';
import { AsOf, ResourceView } from '../ui-kit/honest';
import { PageHead, SectionHead } from '../ui-kit/page';
import { StatusLabel, type StatusSpec } from '../ui-kit/status';
import { age, useNow } from '../ui-kit/time';

const WHY: Record<string, string> = {
  quiet_hours: 'Resting during the nightly backups and study.',
  daily_limit: 'Done for today: it reached its daily limit.',
  too_warm: 'Waiting for the machine to cool down.',
  someone_else: 'Someone else is using the AI, so it stands aside.',
  low_memory: 'Waiting for free memory.',
  ai_away: 'The local AI is not answering.',
  disk_full: 'Stopped: the disk is getting full.',
  nothing_due: 'Nothing to do right now. It looks again soon.',
  no_index: 'Waiting for the index, or for the pages of the wiki.',
  enough_waiting: 'Enough waits for you to read, so it rests.',
};
const PROBLEM: Record<string, string> = {
  nothing_held: 'No sentence passed the checks yet.',
  challenger_not_trusted: 'The second agent missed too many planted mistakes, so its word does not count.',
  key_fact_clash: 'A sentence does not fit one of the checked facts.',
  no_key_facts: 'The index has no checked facts for this page.',
  key_fact_unsure: 'The second agent could not confirm one of the checked facts.',
};
const NOTE: Record<string, string> = {
  facts_changed: 'A checked fact changed after you approved an earlier version.',
  no_official_source: 'No official source was found for this page.',
  few_official_sources: 'Fewer than two official sources from different organisations.',
  official_unread: 'An official source could not be read here.',
  fact_wikipedia_only: 'A checked fact rests on Wikipedia alone.',
};
/** A page can take hours, so silence only means something after a long while. */
const SILENT_MS = 8 * 3_600_000;
const message = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

function stateOf(v: WikiView, now: number): { spec: StatusSpec; line: string } {
  if (v.stopped)
    return {
      spec: { word: 'Stopped', tone: 'stop', icon: 'halted' },
      line: 'FlowWeb is stopped or paused, so this is too.',
    };
  if (v.paused)
    return {
      spec: { word: 'Paused by you', tone: 'neutral', icon: 'halted' },
      line: 'Press Resume to go on.',
    };
  const s = v.status;
  if (!s || now - Date.parse(s.at) > SILENT_MS)
    return {
      spec: { word: 'No sign of life', tone: 'unknown', icon: 'notverified' },
      line: s ? `It last reported ${age(s.at, now)}.` : 'It has not reported yet. It may be switched off.',
    };
  if (s.state === 'working')
    return {
      spec: { word: 'Working', tone: 'active', icon: 'running' },
      line: s.now ? `On “${s.now}”.` : '',
    };
  return { spec: { word: 'Waiting', tone: 'neutral', icon: 'clock' }, line: WHY[s.why] ?? '' };
}

const useWiki = () => useResource('flow:wiki-pages', () => api.wikiPages(), ['runs', 'cards']);
const waiting = (v: WikiView) => v.pages.filter((p) => p.state === 'ready' && !p.answer);

/** Home: one line and a link. Shows nothing on a machine without a wiki writer, or while that is unknown. */
export function WikiCard() {
  const now = useNow();
  const res = useWiki();
  const v = res.honesty === 'current' ? res.data : null;
  if (!v?.configured) return null;
  const { spec, line } = stateOf(v, now);
  const n = waiting(v).length;
  return (
    <section className="flows-home-section" aria-labelledby="wiki-card">
      <SectionHead id="wiki-card" title="Wiki pages" meta="Written by this machine's own AI" />
      <div className="panel stack">
        <p>
          <StatusLabel spec={spec} /> {line}
        </p>
        <p>
          {v.status ? `${v.status.counts.written} of ${v.status.counts.pages} pages written. ` : ''}
          <Link to="/flows/wiki-pages">{n ? `${n} to read` : 'Open wiki pages'}</Link>
        </p>
      </div>
    </section>
  );
}

const bold = (text: string): ReactNode[] =>
  // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one fixed line never move
  text.split('**').map((t, i) => (i % 2 ? <strong key={i}>{t}</strong> : t));

/** The page's words. Headings, list items and bold are the only marks; everything else is shown as it is. */
export function WikiText({ title, body }: { title: string; body: string }) {
  return (
    <div className="stack" data-testid="wiki-text">
      {body.split('\n').map((line, i) => {
        const at = `${i}`;
        if (!line.trim()) return null;
        if (line.startsWith('## ')) return <h3 key={at}>{line.slice(3)}</h3>;
        if (i === 0 && line === `# ${title}`) return null; // the title is already above
        if (line.startsWith('# ')) return <h3 key={at}>{line.slice(2)}</h3>;
        if (line.startsWith('- ')) return <p key={at}>• {bold(line.slice(2))}</p>;
        return <p key={at}>{bold(line)}</p>;
      })}
    </div>
  );
}

/** What the program says it changed, old beside new. FlowWeb does not have the old page, so the whole text stays below. */
function Changes({ page }: { page: WikiPage }) {
  if (!page.changes.length) return null;
  return (
    <section className="stack" aria-label="What changes">
      <h3>What changes</h3>
      {page.changes.map((c) => (
        <div key={`${c.old}\n${c.new}`} className="panel stack">
          {c.old ? (
            <>
              <p>
                <strong>The program says the wiki has now:</strong> <del>{c.old}</del>
              </p>
              <p>
                <strong>Would become:</strong> {c.new}
              </p>
            </>
          ) : (
            <>
              <p>
                <strong>A new part</strong>
              </p>
              <WikiText title="" body={c.new} />
            </>
          )}
          <p className="small muted">
            {c.url ? (
              <a href={c.url} target="_blank" rel="noopener noreferrer">
                Look at {new URL(c.url).hostname}
              </a>
            ) : (
              'No public address for this one. See the sources below.'
            )}
          </p>
        </div>
      ))}
      <p className="small muted">
        The program that wrote this lists its own changes, and others could be missing. The whole page as it
        would be is below.
      </p>
    </section>
  );
}

function Titles({ rows, lock, onDone }: { rows: WikiTitle[]; lock: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plain, setPlain] = useState<string[]>([]);
  if (!rows.length) return null;
  const answer = async (t: WikiTitle, a: 'yes' | 'no') => {
    setBusy(true);
    setError(null);
    try {
      await api.answerWikiTitle(t, a, !plain.includes(t.id));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
    onDone();
  };
  return (
    <section className="panel stack" aria-label="New titles">
      <h2>New titles ({rows.length})</h2>
      <p className="small muted">
        Subjects that the sources of several pages name. Nothing is looked up before you say yes.
      </p>
      {error && (
        <p className="callout callout-warn" role="alert">
          {error}
        </p>
      )}
      {rows.map((t) => (
        <div key={t.id} className="stack">
          <p>
            <strong>{t.title}</strong>{' '}
            <span className="small muted">
              named by the sources of {t.pages} pages{t.from.length > 0 && `, such as ${t.from.join(', ')}`}
            </span>
          </p>
          <label>
            <input
              type="checkbox"
              checked={!plain.includes(t.id)}
              onChange={(e) =>
                setPlain(e.target.checked ? plain.filter((x) => x !== t.id) : [...plain, t.id])
              }
            />{' '}
            A mistake on “{t.title}” could hurt someone. The page then waits for checked facts.
          </label>
          <div className="card-actions">
            <Button
              aria-label={`No to ${t.title}`}
              onClick={() => void answer(t, 'no')}
              disabledReason={busy ? 'Saving your answer.' : lock}
            >
              No
            </Button>
            <span className="spacer" />
            <Button
              aria-label={`Yes to ${t.title}`}
              onClick={() => void answer(t, 'yes')}
              disabledReason={busy ? 'Saving your answer.' : lock}
            >
              Yes, write it
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

function Reader({ id, onDone, onClose }: { id: string; onDone: () => void; onClose: () => void }) {
  const res = useResource(`wiki-page:${id}`, () => api.wikiPage(id));
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLElement>(null);
  // In braces: newer browsers return a promise here, and React would call it as the clean-up and empty the screen.
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  const [error, setError] = useState<string | null>(null);
  const answer = async (p: WikiPage, a: 'yes' | 'no') => {
    setBusy(true);
    setError(null);
    try {
      await api.answerWikiPage(p.id, a, p.seal);
      onDone();
    } catch (e) {
      setError(message(e));
      res.reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section ref={top} className="panel" style={{ scrollMarginTop: 80 }} aria-label="Read this page">
      <ResourceView res={res} what="this page">
        {(p: WikiPage) => {
          const lock = busy
            ? 'Saving your answer.'
            : res.honesty !== 'current'
              ? 'This page may be out of date.'
              : null;
          return (
            <div className="stack">
              <div className="panel-head">
                <h2>{p.title}</h2>
                <Button variant="quiet" onClick={onClose}>
                  Close
                </Button>
              </div>
              {p.safety && (
                <p className="callout callout-warn">
                  A mistake here could hurt someone. Check the amounts against the sources before you approve.
                </p>
              )}
              {p.state === 'held' && p.problems.length === 0 && (
                <p className="callout callout-warn">Held back by its own checks.</p>
              )}
              {p.problems.map((x) => (
                <p key={x} className="callout callout-warn">
                  Held back. {PROBLEM[x] ?? 'Something else to check.'}
                </p>
              ))}
              {p.notes.length > 0 && (
                <div className="callout">
                  <strong>Look closer</strong>
                  <ul>
                    {p.notes.map((n) => (
                      <li key={n}>{NOTE[n] ?? 'Something else to check.'}</li>
                    ))}
                  </ul>
                </div>
              )}
              <Changes page={p} />
              <p className="small muted">
                Sentences: {p.checks.sentences}, with only one source: {p.checks.one_source}. Places where
                sources disagree: {p.checks.clashes}. Planted mistakes the second agent caught:{' '}
                {p.checks.traps_caught} of {p.checks.traps_sent}.
              </p>
              <figure className="panel" style={{ margin: 0 }} aria-label="The draft's own text">
                <figcaption className="small muted">
                  {p.kind === 'correction'
                    ? 'The whole page as it would be. FlowWeb did not write or check these words.'
                    : "The draft's own text, written by the local AI. FlowWeb did not write or check these words."}
                </figcaption>
                <WikiText title={p.title} body={p.body} />
              </figure>
              <h3>Open the sources</h3>
              <ul>
                {p.sources.map((s) => (
                  <li key={`${s.n} ${s.url}`}>
                    [{s.n}]{' '}
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        {s.title || s.url}
                      </a>
                    ) : (
                      s.title
                    )}{' '}
                    <span className="small muted">
                      {s.url
                        ? new URL(s.url).hostname
                        : s.kind === 'shelf'
                          ? 'a document on this machine'
                          : 'its address was refused, so it is not shown'}
                      {s.official ? ', official' : ''}
                      {s.publisher && `. By ${s.publisher}`}
                      {s.licence && `. Licence: ${s.licence}`}
                      {s.fetched && `. Read ${s.fetched.slice(0, 10)}`}
                    </span>
                  </li>
                ))}
              </ul>
              {p.sources_cut > 0 && (
                <p className="callout callout-warn">{p.sources_cut} more sources are not shown here.</p>
              )}
              {error && (
                <p className="callout callout-warn" role="alert">
                  {error}
                </p>
              )}
              {p.answer ? (
                <div className="row">
                  <p>{p.answer === 'yes' ? 'You approved this version.' : 'You turned this version down.'}</p>
                  {p.answer === 'yes' && (
                    <Button onClick={() => void answer(p, 'no')} disabledReason={lock}>
                      Take back
                    </Button>
                  )}
                </div>
              ) : (
                <div className="card-actions">
                  <Button onClick={() => void answer(p, 'no')} disabledReason={lock}>
                    Turn down
                  </Button>
                  <span className="spacer" />
                  <Button
                    variant="primary"
                    onClick={() => void answer(p, 'yes')}
                    disabledReason={lock ?? (p.state === 'held' ? 'Held back by its own checks.' : null)}
                  >
                    {p.kind === 'correction' ? 'Approve this change' : 'Approve this page'}
                  </Button>
                </div>
              )}
            </div>
          );
        }}
      </ResourceView>
    </section>
  );
}

function Rows({ rows, onOpen }: { rows: WikiPageRow[]; onOpen: (id: string) => void }) {
  return (
    <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
      {rows.map((p) => (
        <li key={p.id}>
          <Button variant="quiet" onClick={() => onOpen(p.id)}>
            {p.title}
          </Button>{' '}
          <span className="small muted">
            {p.section}
            {p.safety ? ' · safety' : ''}
            {p.kind === 'correction' ? ' · change to a page' : ''}
            {p.answer === 'yes' ? ' · approved' : p.answer === 'no' ? ' · turned down' : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** /flows/wiki-pages */
export function WikiPages() {
  const now = useNow();
  const res = useWiki();
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pause = async (paused: boolean) => {
    setError(null);
    try {
      await api.pauseWiki(paused);
    } catch (e) {
      setError(message(e));
    }
    res.reload();
  };
  return (
    <>
      <PageHead
        overline="Flow · drafts only"
        title="Wiki pages"
        lede={
          <>
            This machine's own AI gathers sources, writes a page, then a second agent tries to prove it wrong.
            You read it and decide. <AsOf res={res} />
          </>
        }
      />
      <ResourceView res={res} what="the wiki pages">
        {(v: WikiView) => {
          if (!v.configured) return <p>No wiki writer is set up on this machine.</p>;
          const { spec, line } = stateOf(v, now);
          const ready = waiting(v);
          const held = v.pages.filter((p) => p.state === 'held' && !p.answer);
          const done = v.pages.filter((p) => p.answer);
          return (
            <div className="stack">
              <section className="panel stack" aria-label="Progress">
                <div className="panel-head">
                  <p>
                    <StatusLabel spec={spec} /> {line}
                  </p>
                  <Button
                    onClick={() => void pause(!v.paused)}
                    disabledReason={res.honesty !== 'current' ? 'Not current.' : null}
                  >
                    {v.paused ? 'Resume' : 'Pause'}
                  </Button>
                </div>
                {v.status && (
                  <p>
                    {v.status.counts.written} of {v.status.counts.pages} pages written,{' '}
                    {v.status.counts.approved} approved. The AI worked {v.status.minutes_today} minutes today.
                  </p>
                )}
                {v.unreadable > 0 && (
                  <p className="small">{v.unreadable} page files could not be read and are not shown.</p>
                )}
                {error && (
                  <p className="callout callout-warn" role="alert">
                    {error}
                  </p>
                )}
              </section>
              {open && (
                <Reader
                  key={open}
                  id={open}
                  onClose={() => setOpen(null)}
                  onDone={() => {
                    setOpen(ready.find((p) => p.id !== open)?.id ?? null);
                    res.reload();
                  }}
                />
              )}
              <section className="panel stack" aria-label="To read">
                <h2>To read ({ready.length})</h2>
                {ready.length ? <Rows rows={ready} onOpen={setOpen} /> : <p>Nothing waits for you.</p>}
              </section>
              <Titles
                rows={v.titles}
                lock={res.honesty !== 'current' ? 'Not current.' : null}
                onDone={res.reload}
              />
              {held.length > 0 && (
                <details className="fold">
                  <summary>
                    <span className="fold-label">Held back by the checks ({held.length})</span>
                  </summary>
                  <div className="fold-body">
                    <Rows rows={held} onOpen={setOpen} />
                  </div>
                </details>
              )}
              {done.length > 0 && (
                <details className="fold">
                  <summary>
                    <span className="fold-label">Answered ({done.length})</span>
                  </summary>
                  <div className="fold-body">
                    <Rows rows={done} onOpen={setOpen} />
                  </div>
                </details>
              )}
            </div>
          );
        }}
      </ResourceView>
    </>
  );
}

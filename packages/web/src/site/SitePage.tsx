// FW-C-182: the client side of safe workspaces. A person in a business sees their own playground (a
// private copy of the live site), proposes its changes or resets it, reads and comments on previews, and
// an owner or admin makes one live or puts an earlier release back with a code from their authenticator
// app. Nothing here writes a site: every button queues a request for the Owner's machine, and the
// database refuses an approval the policy does not allow, whatever this page shows.
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { type ClientSite, clientSites } from '../api/client';
import { useResource } from '../api/resource';
import {
  chosenAccount,
  enrollTotp,
  HOSTED,
  listAccounts,
  signedInEmail,
  stepUp,
  totpFactors,
} from '../hosted/auth';
import { Button } from '../ui-kit/Button';
import { Empty, ResourceView } from '../ui-kit/honest';
import { PageHead, SectionHead } from '../ui-kit/page';
import { AskChange } from './AskChange';
import { personKey, siteCan } from './can';
import { StoreChanges } from './StoreChanges';

type Proposal = ClientSite['proposals'][number];
type Ask = (path: string, body: unknown, done: string) => Promise<boolean>;
const CHECKS = { running: 'Checks running', passed: 'Checks passed', failed: 'Checks failed' } as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SitePage() {
  const res = useResource('client-sites', () => clientSites.list(), []);
  // On your own machine there are no roles: you are the owner. Approvals still happen on flowweb.app.
  const [role, setRole] = useState<string | null>(HOSTED ? null : 'owner');
  useEffect(() => {
    if (!HOSTED) return;
    listAccounts().then(
      (list) => setRole((list.find((a) => a.id === chosenAccount()) ?? list[0])?.role ?? null),
      () => setRole(null),
    );
  }, []);
  return (
    <>
      <PageHead
        title="Your site"
        lede="Change a private copy, show a preview, and nothing reaches the live site until an owner or admin says yes to that exact preview."
      />
      <ResourceView res={res} what="your site">
        {(d) =>
          d.sites.length === 0 ? (
            <Empty title="No site is connected yet">
              When a site is connected on the machine that runs FlowWeb, your playground and previews show
              here.
            </Empty>
          ) : (
            d.sites.map((s) => <SiteView key={s.id} site={s} role={role} reload={res.reload} />)
          )
        }
      </ResourceView>
    </>
  );
}

function SiteView({ site, role, reload }: { site: ClientSite; role: string | null; reload: () => void }) {
  const me = (signedInEmail() ?? '').toLowerCase();
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const ask: Ask = async (path, body, done) => {
    setNote({ text: 'Sent to the machine that runs FlowWeb. Waiting for its answer…', bad: false });
    try {
      await clientSites.ask(site.id, path, body);
      setNote({ text: done, bad: false });
      reload();
      return true;
    } catch (e) {
      setNote({ text: message(e), bad: true });
      return false;
    }
  };
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    if (me) void personKey(me).then(setKey);
  }, [me]);
  const mine =
    site.playgrounds.find((p) => (me && p.owner?.toLowerCase() === me) || (key && p.person_key === key)) ??
    null;
  const open = site.proposals.filter((p) => p.status === 'open');
  const publish = HOSTED && siteCan(role, 'site_publish');
  return (
    <section className="stack-lg" aria-label={site.name}>
      <SectionHead title={site.name} overline={site.platform} />
      {note && (
        <p className={note.bad ? 'callout callout-fail' : 'callout'} role={note.bad ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}
      <div className="panel stack">
        <h3>Your playground</h3>
        {!siteCan(role, 'site_propose') ? (
          <p className="small muted">
            Viewers can open previews and comment. A helper, admin or owner can change the site.
          </p>
        ) : mine ? (
          <>
            <AskChange site={site.id} done={reload} />
            <Playground mine={mine} ask={ask} />
          </>
        ) : (
          <>
            <p className="small muted">
              A playground is your own private copy of the live site. Break it as much as you like: the live
              site is not touched.
            </p>
            <Button variant="primary" onClick={() => ask('playgrounds', {}, 'Your playground is ready.')}>
              Make my playground
            </Button>
            <AskChange site={site.id} done={reload} />
          </>
        )}
      </div>
      <div className="panel stack">
        <h3>Waiting for a yes</h3>
        {open.length === 0 && (
          <p className="small muted">No change is waiting. Propose one from your playground.</p>
        )}
        {open.map((p) => (
          <ProposalCard key={p.id} p={p} me={me} role={role} ask={ask} siteName={site.name}>
            {publish && (
              <Approve what="publish" id={p.id} siteName={site.name} ask={ask} blocked={blockOf(p, me)} />
            )}
          </ProposalCard>
        ))}
      </div>
      <div className="panel stack">
        <h3>Releases</h3>
        <p className="small muted">
          Every version that has been live is kept. Going back is one approved step.
        </p>
        <ul className="item-list" aria-label="Releases">
          {site.releases.map((r) => (
            <li key={r.id} className="item">
              <span className="item-main">
                <span className="item-title">
                  {r.published_at ? new Date(r.published_at).toLocaleString() : 'Before FlowWeb'}
                </span>
                <span className="item-meta">
                  {r.current ? 'Live now' : r.approved_by ? `Approved by ${r.approved_by}` : 'Kept'}
                </span>
              </span>
              {publish && !r.current && (
                <Approve what="undo" id={r.id} siteName={site.name} ask={ask} blocked={null} />
              )}
            </li>
          ))}
        </ul>
      </div>
      <StoreChanges changes={site.catalog_changes} />
    </section>
  );
}

/** Why this person cannot approve this proposal right now, in words, or null when they can. */
function blockOf(p: Proposal, me: string): string | null {
  if (p.proposed_by.toLowerCase() === me) return 'You proposed this, so someone else has to approve it.';
  if (p.checks === 'running') return 'The checks are still running.';
  if (p.checks === 'failed') return 'The checks failed. Fix the change and propose it again.';
  return null;
}

function Playground({ mine, ask }: { mine: ClientSite['playgrounds'][number]; ask: Ask }) {
  const [title, setTitle] = useState('');
  const [why, setWhy] = useState('');
  const propose = async (e: FormEvent) => {
    e.preventDefault();
    const sent = await ask(
      'proposals',
      { copy_id: mine.copy_id, title: title.trim(), note: why.trim() },
      'Proposed. The checks are running, and an owner or admin will see it.',
    );
    if (sent) setTitle('');
  };
  const reset = () => {
    const sure = window.confirm(
      'Reset your playground to match the live site? Your changes in the playground are replaced. The live site is not touched.',
    );
    if (sure)
      void ask(`playgrounds/${mine.copy_id}/reset`, {}, 'Your playground matches the live site again.');
  };
  return (
    <>
      <p className="small muted">
        {mine.changed === null
          ? 'This is your private copy of the site.'
          : mine.changed
            ? 'Your playground has changes that are not live.'
            : 'Your playground matches the live site.'}
      </p>
      <div className="row">
        {mine.preview_url && (
          <a className="btn" href={mine.preview_url} target="_blank" rel="noreferrer">
            Open my playground
          </a>
        )}
        <Button variant="quiet" onClick={reset}>
          Reset to live
        </Button>
      </div>
      <form className="stack" onSubmit={propose}>
        <label className="field">
          <span className="field-label">What changed</span>
          <input
            type="text"
            value={title}
            maxLength={120}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">Anything the approver should know (optional)</span>
          <textarea value={why} maxLength={2000} rows={2} onChange={(e) => setWhy(e.target.value)} />
        </label>
        <Button
          type="submit"
          variant="primary"
          disabledReason={
            mine.changed !== false ? null : 'Nothing to propose yet: change your playground first.'
          }
        >
          Propose this change
        </Button>
      </form>
    </>
  );
}

function ProposalCard(props: {
  p: Proposal;
  me: string;
  role: string | null;
  ask: Ask;
  siteName: string;
  children: ReactNode;
}) {
  const { p, role, ask } = props;
  const [text, setText] = useState('');
  const comment = async (e: FormEvent) => {
    e.preventDefault();
    if (await ask(`proposals/${p.id}/comments`, { text: text.trim() }, 'Comment added.')) setText('');
  };
  return (
    <article className="request" aria-label={p.title}>
      <div className="request-body stack">
        <strong className="item-title">{p.title}</strong>
        <span className="chip-row">
          <span
            className={
              p.checks === 'failed' ? 'chip chip-fail' : p.checks === 'running' ? 'chip chip-warn' : 'chip'
            }
          >
            {CHECKS[p.checks]}
          </span>
          <span className="small muted">Proposed by {p.proposed_by}</span>
        </span>
        {p.note && <p className="small">{p.note}</p>}
        {p.preview_url && (
          <a href={p.preview_url} target="_blank" rel="noreferrer">
            Open the preview
          </a>
        )}
        {p.comments.length > 0 && (
          <ul className="plain-list small" aria-label={`Comments on ${p.title}`}>
            {p.comments.map((c) => (
              <li key={`${c.at}${c.by}`}>
                <strong>{c.by}</strong> <span>{c.text}</span>
              </li>
            ))}
          </ul>
        )}
        {siteCan(role, 'site_comment') && (
          <form className="row" onSubmit={comment}>
            <input
              type="text"
              aria-label={`Comment on ${p.title}`}
              value={text}
              maxLength={2000}
              required
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="btn btn-small">
              Comment
            </button>
          </form>
        )}
        {props.children ?? null}
        {!siteCan(role, 'site_publish') && <p className="small muted">An owner or admin makes this live.</p>}
      </div>
    </article>
  );
}

/** The one gate to the live site: says what will happen, then takes a code from the authenticator app. */
function Approve(props: {
  what: 'publish' | 'undo';
  id: string;
  siteName: string;
  ask: Ask;
  blocked: string | null;
}) {
  const { what, id, siteName, ask, blocked } = props;
  const [open, setOpen] = useState(false);
  const [factor, setFactor] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const verb = what === 'publish' ? 'Make this live' : 'Put this back';
  const start = async () => {
    setOpen(true);
    setError(null);
    try {
      setFactor((await totpFactors())[0]?.id ?? null);
    } catch (e) {
      setError(message(e));
    }
  };
  const enroll = async () => {
    try {
      const f = await enrollTotp();
      setFactor(f.id);
      setSetup({ qr: `data:image/svg+xml;utf-8,${encodeURIComponent(f.qr)}`, secret: f.secret });
    } catch (e) {
      setError(message(e));
    }
  };
  const approve = async (e: FormEvent) => {
    e.preventDefault();
    if (!factor) return;
    setBusy(true);
    setError(null);
    try {
      await stepUp(factor, code);
      const path = what === 'publish' ? `proposals/${id}/publish` : `releases/${id}/restore`;
      if (
        await ask(
          path,
          {},
          what === 'publish' ? 'Approved. It is live.' : 'Approved. The earlier version is live again.',
        )
      )
        setOpen(false);
    } catch (x) {
      setError(message(x));
    } finally {
      setBusy(false);
      setCode('');
    }
  };
  if (!open)
    return (
      <Button variant="primary" disabledReason={blocked} onClick={start}>
        {verb}…
      </Button>
    );
  return (
    <form className="callout callout-attention stack" onSubmit={approve} aria-label={verb}>
      <p>
        {what === 'publish'
          ? `This replaces what visitors to ${siteName} see with this exact preview. The version that is live now is kept, and you can put it back.`
          : `This puts an earlier version of ${siteName} back in front of visitors. The version that is live now is kept.`}
      </p>
      {!factor && (
        <>
          <p className="small">
            Approving needs a code from an authenticator app, every time. You have not set one up yet.
          </p>
          <Button onClick={enroll}>Set up an authenticator app</Button>
        </>
      )}
      {setup && (
        <>
          <img src={setup.qr} alt="QR code to scan with your authenticator app" width={160} height={160} />
          <p className="small">
            Scan this with your authenticator app, or type this key into it:{' '}
            <span className="mono">{setup.secret}</span>
          </p>
        </>
      )}
      {factor && (
        <label className="field">
          <span className="field-label">Code from your authenticator app</span>
          <input
            type="text"
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            required
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
      )}
      {error && (
        <p className="small" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={!factor || busy}>
          Approve: {verb.toLowerCase()}
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => setOpen(false)}>
          Not now
        </button>
      </div>
    </form>
  );
}

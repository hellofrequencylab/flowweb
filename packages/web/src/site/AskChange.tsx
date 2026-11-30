// FW-C-200: ask for a site change in plain words. An agent on the Owner's machine makes the change on the
// asker's own playground (made from the live site if they have none) and answers with a preview. Nothing
// here proposes or publishes: after a preview the person uses Propose on their playground.
import { type FormEvent, useState } from 'react';
import { clientSites, type SiteAskAnswer } from '../api/client';
import { Button } from '../ui-kit/Button';

const HEAD: Record<SiteAskAnswer['status'], string> = {
  preview_ready: 'Done on your playground. Have a look, then propose it.',
  no_change: 'Nothing was changed.',
  refused: 'That change was not made.',
  failed: 'The change could not be made.',
};
const WAITING =
  'Working on it on your playground. This can take a few minutes; you can leave this page open.';

export function AskChange({ site, done }: { site: string; done: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<SiteAskAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setAnswer(null);
    setError(null);
    try {
      const a = await clientSites.ask<SiteAskAnswer>(site, 'ask', { text: text.trim() }, undefined, 20);
      setAnswer(a);
      if (a?.status === 'preview_ready') setText('');
      done();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const ok = answer?.status === 'preview_ready' || answer?.status === 'no_change';
  return (
    <form className="stack" onSubmit={send} aria-label="Ask for a change">
      <label className="field">
        <span className="field-label">Ask for a change in plain words</span>
        <textarea
          value={text}
          maxLength={2000}
          rows={3}
          required
          disabled={busy}
          placeholder="Make the sale banner green and move it above the menu"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className="small muted">
        The change is made on your playground only. The live site is not touched until an owner or admin
        approves a preview.
      </p>
      <Button
        type="submit"
        disabledReason={busy ? 'Working on your last ask.' : text.trim() ? null : 'Say what to change first.'}
      >
        Make this change on my playground
      </Button>
      {busy && (
        <p className="callout" role="status">
          {WAITING}
        </p>
      )}
      {error && (
        <p className="callout callout-fail" role="alert">
          {error}
        </p>
      )}
      {answer && (
        <div className={ok ? 'callout stack' : 'callout callout-fail stack'} role={ok ? 'status' : 'alert'}>
          <strong>{HEAD[answer.status] ?? HEAD.failed}</strong>
          {answer.reply && <span>{answer.reply}</span>}
          {answer.status === 'preview_ready' && answer.copy?.preview_url && (
            <a className="btn" href={answer.copy.preview_url} target="_blank" rel="noreferrer">
              Open the preview
            </a>
          )}
          {(answer.changed?.length ?? 0) > 0 && (
            <span className="small muted">Changed: {answer.changed.join(', ')}</span>
          )}
          {(answer.skipped ?? []).map((s) => (
            <span className="small muted" key={s.path}>
              Left alone: {s.path} ({s.why})
            </span>
          ))}
          {answer.agent_note && (
            <blockquote className="small muted">Note from the agent: {answer.agent_note}</blockquote>
          )}
        </div>
      )}
    </form>
  );
}

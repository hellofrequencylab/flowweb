import type { WritingEditorState } from './useWritingEditor';
import { briefFields, type Feedback, type Mode } from './writing-model';

export function WritingCoach({
  editor,
  editable,
  modelAvailable,
}: {
  editor: WritingEditorState;
  editable: boolean;
  modelAvailable: boolean;
}) {
  const {
    canEdit,
    mode,
    setMode,
    useModel,
    setUseModel,
    coachBusy,
    ask,
    feedback,
    isStale,
    apply,
    skipped,
    setSkipped,
    setFeedback,
    reply,
    setReply,
    activeSection,
  } = editor;
  return (
    <aside className="panel stack wb-coach">
      <h2>Coach</h2>
      {!editable ? (
        <p className="muted">Activate Writers Block to use coaching.</p>
      ) : (
        <fieldset className="wb-controls stack" disabled={!canEdit} aria-label="Coaching controls">
          <label className="field">
            <span className="field-label">Assistance mode</span>
            <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
              <option value="coach">Coach me</option>
              <option value="prompts">Give me prompts</option>
            </select>
          </label>
          {modelAvailable && (
            <label className="wb-check">
              <input
                type="checkbox"
                checked={useModel}
                disabled={coachBusy}
                onChange={(event) => setUseModel(event.target.checked)}
              />
              Use AI for this request. Sends the brief and relevant draft material to the configured provider.
            </label>
          )}
          <div className="wb-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={coachBusy}
              onClick={() => void ask('coach')}
            >
              {mode === 'coach' ? 'Coach this section' : 'Get writing prompts'}
            </button>
            <button type="button" className="btn" disabled={coachBusy} onClick={() => void ask('review')}>
              Review whole piece
            </button>
            <button type="button" className="btn" disabled={coachBusy} onClick={() => void ask('brief')}>
              Suggest brief
            </button>
            <button type="button" className="btn" disabled={coachBusy} onClick={() => void ask('outline')}>
              Suggest outline
            </button>
          </div>
          {coachBusy && <p role="status">Reading your piece…</p>}
          {feedback && (
            <section className="stack wb-feedback" aria-label="Editorial feedback">
              {feedback.modelStatus === 'used' && <p className="small muted">AI-assisted feedback</p>}
              {feedback.modelStatus === 'disabled' && (
                <p className="small muted">AI is unavailable. Feedback came from the built-in coach.</p>
              )}
              {feedback.modelStatus === 'fallback' && (
                <p className="small muted">
                  The provider could not complete this request. Feedback came from the built-in coach.
                </p>
              )}
              {isStale && (
                <p className="small muted">
                  Based on an earlier version. Get fresh feedback to apply a change.
                </p>
              )}
              {feedback.takeaway && (
                <p>
                  <strong>Likely reader takeaway</strong>
                  <br />
                  {feedback.takeaway}
                </p>
              )}
              <FeedbackCard item={feedback.primary} />
              {feedback.prompts.length > 0 && (
                <ul>
                  {[...new Set(feedback.prompts)].map((prompt) => (
                    <li key={prompt}>{prompt}</li>
                  ))}
                </ul>
              )}
              {feedback.additional.map((item) => (
                <FeedbackCard item={item} key={item.kind} />
              ))}
              {feedback.proposal && (
                <div className="stack">
                  <h3>Proposed change</h3>
                  {feedback.proposal.kind === 'replace_text' && (
                    <>
                      <p>
                        <strong>Before</strong>
                      </p>
                      <pre className="wb-quote">{feedback.proposal.quote}</pre>
                      <p>
                        <strong>After</strong>
                      </p>
                      <pre className="wb-quote">
                        {feedback.proposal.replacement || '(Remove selected text)'}
                      </pre>
                    </>
                  )}
                  {feedback.proposal.kind === 'update_brief' && (
                    <dl>
                      {briefFields.map(([key, label]) => {
                        const proposal = feedback.proposal;
                        return proposal?.kind === 'update_brief' && proposal.brief[key] !== undefined ? (
                          <div key={key}>
                            <dt>{label}</dt>
                            <dd>{proposal.brief[key]}</dd>
                          </div>
                        ) : null;
                      })}
                    </dl>
                  )}
                  {feedback.proposal.kind === 'suggest_outline' && (
                    <>
                      <ol>
                        {feedback.proposal.sections.map((item, index) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: Proposal rows have no IDs and never reorder within a response.
                          <li key={index}>
                            <strong>{item.title}</strong> · {item.purpose}
                          </li>
                        ))}
                      </ol>
                      <p className="small muted">
                        Sections with existing text and skipped sections remain in the outline.
                      </p>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isStale || coachBusy}
                    onClick={() => {
                      if (feedback.proposal) apply(feedback.proposal);
                    }}
                  >
                    Apply change
                  </button>
                </div>
              )}
              <div className="wb-actions">
                {!feedback.proposal && (
                  <button
                    type="button"
                    className="btn"
                    disabled={coachBusy}
                    onClick={() => {
                      const next = [...new Set([...skipped, feedback.primary.kind])];
                      setSkipped(next);
                      void ask('coach', next);
                    }}
                  >
                    Skip this and continue
                  </button>
                )}
                <button type="button" className="btn" disabled={coachBusy} onClick={() => setFeedback(null)}>
                  Dismiss
                </button>
              </div>
            </section>
          )}
          <label className="field">
            <span className="field-label">Reply or describe an edit</span>
            <textarea
              rows={3}
              disabled={coachBusy}
              value={reply}
              onChange={(event) => setReply(event.target.value)}
            />
          </label>
          <div className="wb-actions">
            <button
              type="button"
              className="btn"
              disabled={coachBusy || !reply.trim()}
              onClick={() => void ask('coach')}
            >
              Send reply
            </button>
            <button
              type="button"
              className="btn"
              disabled={coachBusy || !reply.trim() || !activeSection?.text}
              onClick={() => void ask('edit')}
            >
              Propose line edit
            </button>
          </div>
        </fieldset>
      )}
    </aside>
  );
}

function FeedbackCard({ item }: { item: Feedback }) {
  return (
    <div className="stack">
      <h3>{item.title}</h3>
      <p>{item.action}</p>
      {item.reason && <p className="small muted">{item.reason}</p>}
      {item.anchor?.quote && <blockquote className="wb-quote">{item.anchor.quote}</blockquote>}
    </div>
  );
}

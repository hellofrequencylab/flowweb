import { useRef, useState } from 'react';
import { Dialog } from '../shell/KillSwitch';
import { useWritingEditor, type WritingEditorOptions } from './useWritingEditor';
import { WritingCoach } from './WritingCoach';
import { briefFields } from './writing-model';

export function WritingEditor({ onBack, ...options }: WritingEditorOptions & { onBack: () => void }) {
  const [discardOpen, setDiscardOpen] = useState(false);
  const discardCancel = useRef<HTMLButtonElement>(null);
  const { modelAvailable } = options;
  const editor = useWritingEditor(options);
  const {
    draft,
    latest,
    flush,
    saveState,
    save,
    canEdit,
    writeAccess,
    accessLost,
    recovering,
    changeContent,
    problem,
    conflicted,
    copying,
    saveCopy,
    downloadUnsaved,
    discardUnsaved,
    pane,
    setPane,
    change,
    changeBrief,
    briefChanged,
    selectedId,
    select,
    reorder,
    addSection,
    activeSection,
    changeSection,
    selection,
    exportFormat,
    setExportFormat,
    exportBusy,
    exportPiece,
  } = editor;

  function closeDiscard() {
    discardCancel.current?.closest('dialog')?.close();
    setDiscardOpen(false);
  }

  return (
    <div className="wb stack-lg">
      <button
        type="button"
        className="btn btn-quiet"
        onClick={async () => {
          if (!writeAccess || (await flush())) onBack();
        }}
      >
        ← Your pieces
      </button>
      <header className="page-head wb-editor-head">
        <div>
          <h1 tabIndex={-1}>{draft.title || 'Untitled piece'}</h1>
          <p className="lede">{latest.format === 'essay' ? 'Personal essay' : 'Practical explainer'}</p>
        </div>
        <div className="wb-actions">
          <span className="small muted" role="status" aria-live="polite">
            {saveState}
          </span>
          {writeAccess && (
            <button
              type="button"
              className="btn"
              onClick={() => void save()}
              disabled={!canEdit || saveState === 'Saving…' || saveState === 'Saved'}
            >
              Save now
            </button>
          )}
          {writeAccess && (
            <button
              type="button"
              className="btn"
              disabled={!canEdit}
              onClick={() =>
                changeContent({ ...latest, status: latest.status === 'finished' ? 'draft' : 'finished' })
              }
            >
              {latest.status === 'finished' ? 'Reopen piece' : 'Mark finished'}
            </button>
          )}
        </div>
      </header>
      {problem && <p role="alert">{problem}</p>}
      {!writeAccess && (
        <p className="muted">
          {accessLost
            ? 'Writing access changed. Your unsaved edits remain here. Reopen Writers Block to refresh access.'
            : 'You can read and export saved pieces while Writers Block is inactive.'}
        </p>
      )}
      {recovering && (
        <div className="panel stack">
          <p>
            {conflicted
              ? 'Save your edits as a new piece or download a copy before leaving.'
              : 'Download your unsaved edits before leaving. You can also export the last saved version.'}
          </p>
          <div className="wb-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!writeAccess || copying}
              onClick={() => void saveCopy()}
            >
              {copying ? 'Saving copy…' : 'Save as new piece'}
            </button>
            <button type="button" className="btn" onClick={downloadUnsaved}>
              Download unsaved edits
            </button>
            <button type="button" className="btn" disabled={copying} onClick={() => setDiscardOpen(true)}>
              Discard edits and return to pieces
            </button>
          </div>
        </div>
      )}
      <nav className="wb-panes wb-actions" aria-label="Workspace panels">
        {(['outline', 'draft', 'coach'] as const).map((value) => (
          <button
            type="button"
            className={pane === value ? 'btn btn-primary' : 'btn'}
            key={value}
            aria-pressed={pane === value}
            onClick={() => setPane(value)}
          >
            {value[0]?.toUpperCase()}
            {value.slice(1)}
          </button>
        ))}
      </nav>
      <div className="wb-layout" data-pane={pane}>
        <aside className="panel stack wb-outline">
          <h2>Brief</h2>
          <label className="field">
            <span className="field-label">Piece title</span>
            <input
              type="text"
              readOnly={!canEdit}
              value={draft.title}
              maxLength={200}
              onChange={(event) => change({ ...draft, title: event.target.value })}
            />
          </label>
          {briefFields.map(([key, label]) => (
            <label className="field" key={key}>
              <span className="field-label">{label}</span>
              <textarea
                readOnly={!canEdit}
                rows={key === 'channel' ? 1 : 2}
                value={latest.brief[key]}
                onChange={(event) =>
                  changeBrief({ ...latest.brief, [key]: event.target.value, confirmed: false })
                }
              />
            </label>
          ))}
          <label className="wb-check">
            <input
              type="checkbox"
              disabled={!canEdit}
              checked={latest.brief.confirmed}
              onChange={(event) =>
                changeContent({ ...latest, brief: { ...latest.brief, confirmed: event.target.checked } })
              }
            />
            Confirm brief
          </label>
          {briefChanged && (
            <p className="small muted">
              Brief changed. Revisit your opening and ending against the updated reader promise.
            </p>
          )}
          <h2>Outline</h2>
          <ol className="wb-outline-list">
            {latest.sections.map((item, index) => (
              <li key={item.id} className="wb-outline-item">
                <button
                  type="button"
                  className={item.id === selectedId ? 'btn btn-primary' : 'btn btn-quiet'}
                  aria-pressed={item.id === selectedId}
                  onClick={() => {
                    select(item.id);
                    setPane('draft');
                  }}
                >
                  {item.title || 'Untitled section'}
                  {item.skipped && ' (skipped)'}
                </button>
                <div className="wb-actions">
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={!canEdit || index === 0}
                    aria-label={`Move ${item.title || 'section'} up`}
                    onClick={() => reorder(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={!canEdit || index === latest.sections.length - 1}
                    aria-label={`Move ${item.title || 'section'} down`}
                    onClick={() => reorder(index, 1)}
                  >
                    ↓
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {writeAccess && (
            <button type="button" className="btn" disabled={!canEdit} onClick={addSection}>
              Add section
            </button>
          )}
          {latest.original && (
            <details>
              <summary>
                Original {latest.source === 'idea' ? 'idea' : latest.source === 'notes' ? 'notes' : 'draft'}
              </summary>
              <pre className="wb-quote">{latest.original}</pre>
            </details>
          )}
        </aside>
        <section className="panel stack wb-draft" aria-label="Draft">
          <h2>Draft</h2>
          {activeSection && (
            <>
              <label className="field">
                <span className="field-label">Section heading</span>
                <input
                  type="text"
                  readOnly={!canEdit}
                  value={activeSection.title}
                  onChange={(event) => changeSection(activeSection.id, { title: event.target.value })}
                />
              </label>
              <label className="field">
                <span className="field-label">Section purpose</span>
                <input
                  type="text"
                  readOnly={!canEdit}
                  value={activeSection.purpose}
                  onChange={(event) => changeSection(activeSection.id, { purpose: event.target.value })}
                />
              </label>
              <label className="field">
                <span className="field-label">Section text</span>
                <textarea
                  className="wb-writing"
                  key={activeSection.id}
                  rows={17}
                  readOnly={!canEdit}
                  value={activeSection.text}
                  onSelect={(event) => {
                    selection.current = {
                      sectionId: activeSection.id,
                      start: event.currentTarget.selectionStart,
                      end: event.currentTarget.selectionEnd,
                    };
                  }}
                  onChange={(event) => changeSection(activeSection.id, { text: event.target.value })}
                />
              </label>
              <label className="wb-check">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={activeSection.skipped}
                  onChange={(event) => changeSection(activeSection.id, { skipped: event.target.checked })}
                />{' '}
                Skip this section in export
              </label>
            </>
          )}
          <div className="wb-actions">
            <label className="field">
              <span className="field-label">Export format</span>
              <select
                value={exportFormat}
                onChange={(event) => setExportFormat(event.target.value as 'markdown' | 'text')}
              >
                <option value="markdown">Markdown</option>
                <option value="text">Plain text</option>
              </select>
            </label>
            <button
              type="button"
              className="btn"
              disabled={exportBusy}
              onClick={() => void exportPiece(recovering || !writeAccess)}
            >
              {exportBusy ? 'Exporting…' : recovering ? 'Export saved version' : 'Export piece'}
            </button>
          </div>
        </section>
        <WritingCoach editor={editor} editable={writeAccess} modelAvailable={modelAvailable} />
      </div>
      {discardOpen && (
        <Dialog label="Discard unsaved edits" onClose={closeDiscard}>
          <h2>Discard unsaved edits?</h2>
          <p>This removes the unsaved changes from this browser.</p>
          <div className="dialog-actions">
            <button type="button" className="btn" ref={discardCancel} onClick={closeDiscard}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                closeDiscard();
                discardUnsaved();
                onBack();
              }}
            >
              Discard unsaved edits
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

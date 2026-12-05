import type { FormEvent } from 'react';
import { useEffect, useState } from 'react';
import { WritingEditor } from './WritingEditor';
import {
  type Content,
  emptyBrief,
  errorMessage,
  frameworks,
  type Project,
  type ProjectSummary,
  projectPath,
  projectsPath,
  recoveryKey,
  request,
  type Source,
  section,
  unsaved,
} from './writing-model';
import './writers-block.css';

export function WritersBlock({ active = true }: { active?: boolean } = {}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [modelAvailable, setModelAvailable] = useState(false);
  const [opened, setOpened] = useState<Project | null>(null);
  const [creating, setCreating] = useState(false);
  const [source, setSource] = useState<Source>('idea');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [listLoading, setListLoading] = useState(true);

  useEffect(() => {
    if (!listLoading) return;
    let ignore = false;
    setProblem('');
    request<{ projects: ProjectSummary[]; modelAvailable?: boolean }>(projectsPath).then(
      (result) => {
        if (ignore) return;
        setProjects(result.projects);
        setModelAvailable(result.modelAvailable === true);
        setListLoading(false);
      },
      (error) => {
        if (ignore) return;
        setProblem(errorMessage(error, 'Could not load your pieces.'));
        setListLoading(false);
      },
    );
    return () => {
      ignore = true;
    };
  }, [listLoading]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get('title') ?? '').trim() || 'Untitled piece';
    const original = String(form.get('material') ?? '');
    const format = form.get('format') === 'explainer' ? 'explainer' : 'essay';
    const sections =
      source === 'idea'
        ? frameworks[format].map(([name, purpose]) => section(name, purpose))
        : [section(source === 'draft' ? 'Draft' : 'Working notes', '', original)];
    const content: Content = {
      type: 'writers-block',
      format,
      frameworkVersion: 1,
      source,
      status: 'draft',
      brief: { ...emptyBrief, idea: source === 'idea' ? original : '' },
      sections,
      original,
    };
    setBusy(true);
    setProblem('');
    try {
      const { project } = await request<{ project: Project }>(projectsPath, 'POST', { title, content });
      setCreating(false);
      setOpened(project);
    } catch (error) {
      setProblem(errorMessage(error, 'Could not create this piece. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    setBusy(true);
    setProblem('');
    try {
      const { project } = await request<{ project: Project }>(projectPath(id));
      setOpened(project);
    } catch (error) {
      setProblem(errorMessage(error, 'Could not open this piece.'));
    } finally {
      setBusy(false);
    }
  }

  if (opened)
    return (
      <WritingEditor
        key={opened.id}
        initial={opened}
        editable={active}
        modelAvailable={modelAvailable}
        onCopy={setOpened}
        onBack={() => {
          setOpened(null);
          setListLoading(true);
        }}
      />
    );

  return (
    <div className="wb stack-lg">
      <header className="page-head">
        <div>
          <h1 tabIndex={-1}>Writers Block</h1>
          <p className="lede">Develop an idea, shape a draft, or finish a piece.</p>
        </div>
        {active && !creating && (
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            New piece
          </button>
        )}
      </header>
      {problem && <p role="alert">{problem}</p>}
      {active && creating && (
        <form className="panel stack" onSubmit={create}>
          <h2>New piece</h2>
          <label className="field">
            <span className="field-label">Title</span>
            <input type="text" name="title" maxLength={200} />
          </label>
          <label className="field">
            <span className="field-label">Format</span>
            <select name="format">
              <option value="essay">Personal essay</option>
              <option value="explainer">Practical explainer</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Starting material</span>
            <select value={source} onChange={(event) => setSource(event.target.value as Source)}>
              <option value="idea">Idea</option>
              <option value="notes">Notes</option>
              <option value="draft">Existing draft</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">
              {source === 'idea'
                ? 'What do you want to write about?'
                : source === 'notes'
                  ? 'Paste your notes'
                  : 'Paste your draft'}
            </span>
            <textarea name="material" rows={8} required={source !== 'idea'} />
          </label>
          <div className="wb-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Create piece
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setProblem('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      <section className="section" aria-labelledby="wb-pieces">
        <header className="section-head">
          <h2 id="wb-pieces">Your pieces</h2>
        </header>
        {projects === null && !problem && <p className="muted">Loading pieces…</p>}
        {projects === null && problem && !creating && (
          <button type="button" className="btn" onClick={() => setListLoading(true)}>
            Retry
          </button>
        )}
        {projects?.length === 0 && <p className="muted">Pieces you create will appear here.</p>}
        {projects && projects.length > 0 && (
          <ul className="wb-projects">
            {projects.map((project) => (
              <li className="panel wb-project" key={project.id}>
                <button
                  type="button"
                  className="btn btn-quiet"
                  disabled={busy}
                  onClick={() => void open(project.id)}
                >
                  {project.title}
                </button>
                <span className="small muted">
                  {unsaved.has(recoveryKey(project.id)) && 'Unsaved edits · '}
                  {project.status === 'finished' && 'Finished · '}
                  Edited{' '}
                  <time dateTime={project.updated_at}>{new Date(project.updated_at).toLocaleString()}</time>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

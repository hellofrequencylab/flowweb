import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Brief,
  type Coaching,
  type Content,
  type Draft,
  errorMessage,
  type Mode,
  type Operation,
  type Pane,
  type Project,
  type Proposal,
  projectPath,
  projectsPath,
  RequestFailure,
  recoveryKey,
  request,
  type Section,
  section,
  unsaved,
} from './writing-model';

export interface WritingEditorOptions {
  initial: Project;
  editable: boolean;
  modelAvailable: boolean;
  onCopy: (project: Project) => void;
}

/** Keeps draft persistence and coaching tied to the saved revision and writer. */
export function useWritingEditor({ initial, editable, modelAvailable, onCopy }: WritingEditorOptions) {
  const [cacheKey] = useState(() => recoveryKey(initial.id));
  const [recovery] = useState(() => (editable ? unsaved.get(cacheKey) : undefined));
  const startingDraft = recovery?.draft ?? initial;
  const [draft, setDraft] = useState<Draft>(startingDraft);
  const [revision, setRevision] = useState(initial.revision);
  const [saveState, setSaveState] = useState(recovery ? 'Recovered unsaved changes' : 'Saved');
  const [problem, setProblem] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const [conflicted, setConflicted] = useState(Boolean(recovery && recovery.revision !== initial.revision));
  const [copying, setCopying] = useState(false);
  const [pane, setPane] = useState<Pane>('draft');
  const [selectedId, select] = useState(startingDraft.content.sections[0]?.id ?? '');
  const [mode, setMode] = useState<Mode>('coach');
  const [useModel, setUseModel] = useState(false);
  const [feedback, setFeedback] = useState<Coaching | null>(null);
  const [reply, setReply] = useState('');
  const [coachBusy, setCoachBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportFormat, setExportFormat] = useState<'markdown' | 'text'>('markdown');
  const [skipped, setSkipped] = useState<string[]>([]);
  const [briefChanged, setBriefChanged] = useState(false);
  const current = useRef<Draft>(startingDraft);
  const persisted = useRef<Draft>(initial);
  const revisionRef = useRef(initial.revision);
  const pending = useRef<Promise<boolean> | null>(null);
  const selection = useRef<{ sectionId: string; start: number; end: number } | null>(null);
  const feedbackDraft = useRef<Draft | null>(null);
  const path = projectPath(initial.id);
  const latest = draft.content;
  const activeSection = latest.sections.find((item) => item.id === selectedId);
  const writeAccess = editable && !accessLost;
  const canEdit = writeAccess && !conflicted;
  const recovering =
    conflicted || saveState === 'Save failed' || (!writeAccess && draft !== persisted.current);
  const isStale = Boolean(
    feedback && (feedback.inputRevision !== revision || feedbackDraft.current !== draft),
  );

  function change(next: Draft) {
    current.current = next;
    unsaved.set(cacheKey, { draft: next, revision: revisionRef.current });
    setDraft(next);
    if (!pending.current) setSaveState('Unsaved changes');
  }

  function changeContent(content: Content) {
    change({ ...current.current, content });
  }

  function changeBrief(brief: Brief) {
    if (current.current.content.sections.some((item) => item.text.trim())) setBriefChanged(true);
    changeContent({ ...current.current.content, brief });
  }

  function changeSection(id: string, changes: Partial<Section>) {
    const content = current.current.content;
    changeContent({
      ...content,
      sections: content.sections.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    });
  }

  const save = useCallback((): Promise<boolean> => {
    if (pending.current) return pending.current;
    if (!writeAccess) return Promise.resolve(current.current === persisted.current);
    const snapshot = current.current;
    if (snapshot === persisted.current) return Promise.resolve(true);
    if (!snapshot.title.trim()) {
      setSaveState('Unsaved changes');
      setProblem('Enter a title to save this piece.');
      return Promise.resolve(false);
    }
    setSaveState('Saving…');
    setProblem('');
    const operation = (async () => {
      try {
        const { project } = await request<{ project: Project }>(path, 'PATCH', {
          title: snapshot.title,
          content: snapshot.content,
          revision: revisionRef.current,
        });
        revisionRef.current = project.revision;
        persisted.current = snapshot;
        const retained = unsaved.get(cacheKey);
        if (retained?.draft === current.current) {
          if (current.current === snapshot) unsaved.delete(cacheKey);
          else unsaved.set(cacheKey, { draft: current.current, revision: project.revision });
        }
        setRevision(project.revision);
        setConflicted(false);
        setSaveState(current.current === snapshot ? 'Saved' : 'Unsaved changes');
        return true;
      } catch (error) {
        setConflicted(error instanceof RequestFailure && error.status === 409);
        if (error instanceof RequestFailure && error.status === 403) setAccessLost(true);
        setSaveState('Save failed');
        setProblem(errorMessage(error, 'Could not save. Your changes are still in this editor.'));
        return false;
      } finally {
        pending.current = null;
      }
    })();
    pending.current = operation;
    return operation;
  }, [path, writeAccess, cacheKey]);

  async function flush() {
    while (current.current !== persisted.current) {
      if (!(await save())) return false;
    }
    return true;
  }

  useEffect(() => {
    if (draft === persisted.current || !canEdit || saveState === 'Saving…' || saveState === 'Save failed')
      return;
    const timer = window.setTimeout(() => {
      void save();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [draft, canEdit, save, saveState]);

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (current.current === persisted.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  function reorder(index: number, offset: number) {
    const sections = [...latest.sections];
    const item = sections[index];
    const target = sections[index + offset];
    if (!item || !target) return;
    sections[index] = target;
    sections[index + offset] = item;
    changeContent({ ...latest, sections });
  }

  function addSection() {
    const next = section('Untitled section');
    changeContent({ ...latest, sections: [...latest.sections, next] });
    select(next.id);
    setPane('draft');
  }

  async function ask(operation: Operation, skippedKinds = skipped) {
    const modelRequested = modelAvailable && useModel && (operation === 'coach' || operation === 'review');
    setUseModel(false);
    setCoachBusy(true);
    setProblem('');
    try {
      if (!(await flush())) return;
      const input = persisted.current;
      const selected = selection.current;
      const range =
        selected && selected.sectionId === selectedId && selected.start < selected.end
          ? { start: selected.start, end: selected.end }
          : undefined;
      const result = await request<{ coaching: Coaching }>(`${path}/coach`, 'POST', {
        revision: revisionRef.current,
        mode,
        operation,
        sectionId: selectedId || undefined,
        request: operation === 'edit' ? reply.trim() : undefined,
        reply: operation !== 'edit' ? reply.trim() || undefined : undefined,
        selection: operation === 'edit' ? range : undefined,
        skipped: skippedKinds,
        ...(modelRequested && { useModel: true }),
      });
      feedbackDraft.current = input;
      setFeedback(result.coaching);
      setReply('');
    } catch (error) {
      if (error instanceof RequestFailure && error.status === 403) setAccessLost(true);
      setProblem(errorMessage(error, 'Could not get coaching. Try again when you’re ready.'));
    } finally {
      setCoachBusy(false);
    }
  }

  function apply(proposal: Proposal) {
    if (
      isStale ||
      proposal.inputRevision !== revisionRef.current ||
      feedbackDraft.current !== current.current
    )
      return;
    const content = current.current.content;
    if (proposal.kind === 'replace_text') {
      const target = content.sections.find((item) => item.id === proposal.sectionId);
      if (
        !target ||
        proposal.start < 0 ||
        proposal.end > target.text.length ||
        proposal.start > proposal.end ||
        target.text.slice(proposal.start, proposal.end) !== proposal.quote
      ) {
        setProblem('The proposed edit no longer matches the draft.');
        return;
      }
      changeSection(target.id, {
        text: target.text.slice(0, proposal.start) + proposal.replacement + target.text.slice(proposal.end),
      });
    } else if (proposal.kind === 'update_brief') {
      changeBrief({ ...content.brief, ...proposal.brief, confirmed: true });
    } else {
      const remaining = [...content.sections];
      const suggested = proposal.sections.map(({ title, purpose }) => {
        const index = remaining.findIndex(
          (item) => item.title.trim().toLowerCase() === title.trim().toLowerCase(),
        );
        const match = index < 0 ? undefined : remaining.splice(index, 1)[0];
        return match ? { ...match, title, purpose } : section(title, purpose);
      });
      const existing = remaining.filter((item) => item.text.trim() || item.skipped);
      changeContent({ ...content, sections: [...suggested, ...existing] });
      if (suggested[0]) select(suggested[0].id);
    }
    setFeedback(null);
  }

  function download(content: string, format: 'markdown' | 'text' | 'json') {
    const link = document.createElement('a');
    const url = URL.createObjectURL(
      new Blob([content], { type: format === 'json' ? 'application/json' : 'text/plain;charset=utf-8' }),
    );
    link.href = url;
    link.download = `${current.current.title.trim().replace(/[/\\:*?"<>|]/g, '-') || 'piece'}.${format === 'markdown' ? 'md' : format === 'json' ? 'json' : 'txt'}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  async function saveCopy() {
    setCopying(true);
    setProblem('');
    try {
      const snapshot = current.current;
      const title = `${(snapshot.title.trim() || 'Untitled piece').slice(0, 193)} (copy)`;
      const { project } = await request<{ project: Project }>(projectsPath, 'POST', {
        title,
        content: snapshot.content,
      });
      unsaved.delete(cacheKey);
      onCopy(project);
    } catch (error) {
      if (error instanceof RequestFailure && error.status === 403) setAccessLost(true);
      setProblem(errorMessage(error, 'Could not save a copy. Your changes are still in this editor.'));
    } finally {
      setCopying(false);
    }
  }

  async function exportPiece(savedOnly = false) {
    setExportBusy(true);
    setProblem('');
    try {
      if (!savedOnly && writeAccess && !(await flush())) return;
      const result = await request<{ text: string }>(
        `${path}/export?revision=${revisionRef.current}&format=${exportFormat}`,
      );
      download(result.text, exportFormat);
    } catch (error) {
      setProblem(errorMessage(error, 'Could not export this piece.'));
    } finally {
      setExportBusy(false);
    }
  }

  function downloadUnsaved() {
    download(JSON.stringify(current.current, null, 2), 'json');
  }

  function discardUnsaved() {
    unsaved.delete(cacheKey);
  }

  return {
    draft,
    saveState,
    problem,
    conflicted,
    copying,
    pane,
    setPane,
    selectedId,
    select,
    mode,
    setMode,
    useModel,
    setUseModel,
    feedback,
    setFeedback,
    reply,
    setReply,
    coachBusy,
    exportBusy,
    exportFormat,
    setExportFormat,
    skipped,
    setSkipped,
    briefChanged,
    selection,
    latest,
    activeSection,
    writeAccess,
    accessLost,
    recovering,
    canEdit,
    isStale,
    change,
    changeContent,
    changeBrief,
    changeSection,
    save,
    flush,
    reorder,
    addSection,
    ask,
    apply,
    saveCopy,
    exportPiece,
    downloadUnsaved,
    discardUnsaved,
  };
}

export type WritingEditorState = ReturnType<typeof useWritingEditor>;

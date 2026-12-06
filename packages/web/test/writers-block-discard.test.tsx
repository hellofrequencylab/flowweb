import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WritingEditor } from '../src/apps/WritingEditor';
import { type Project, recoveryKey, unsaved } from '../src/apps/writing-model';

vi.mock('../src/hosted/auth', () => ({
  accessToken: async () => 'writer-token',
  chosenAccount: () => 'discard-business',
  signedInUserId: () => 'discard-writer',
}));

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      this.querySelector<HTMLButtonElement>('button')?.focus();
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: {} }, { status: 409 })),
  );
});

afterEach(() => {
  cleanup();
  unsaved.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
});

function initial(): Project {
  return {
    id: 'discard-piece',
    title: 'A private essay',
    revision: 1,
    updated_at: '2026-12-05T12:00:00Z',
    content: {
      type: 'writers-block',
      frameworkVersion: 1,
      format: 'essay',
      source: 'draft',
      status: 'draft',
      original: 'Saved writing',
      brief: { reader: '', idea: '', outcome: '', channel: '', confirmed: false },
      sections: [{ id: 'opening', title: 'Opening', purpose: '', text: 'Saved writing', skipped: false }],
    },
  };
}

async function conflict() {
  const onBack = vi.fn();
  const view = render(
    <WritingEditor initial={initial()} editable modelAvailable={false} onCopy={vi.fn()} onBack={onBack} />,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Section text' }), {
    target: { value: 'My unsaved writing' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Discard edits and return to pieces' }));
  const dialog = screen.getByRole('dialog', { name: 'Discard unsaved edits' });
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
  return { ...view, dialog, onBack };
}

describe('Writers Block discard confirmation', () => {
  it.each(['Cancel', 'Escape'])(
    '%s preserves the actual unsaved draft and keeps the editor open',
    async (action) => {
      const { dialog, onBack } = await conflict();
      if (action === 'Cancel') fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      else fireEvent(dialog, new Event('cancel', { cancelable: true }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(onBack).not.toHaveBeenCalled();
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Section text' }).value).toBe(
        'My unsaved writing',
      );
      expect(unsaved.get(recoveryKey('discard-piece'))?.draft.content.sections[0]?.text).toBe(
        'My unsaved writing',
      );
    },
  );

  it('discards only after explicit confirmation and reopens the last saved revision', async () => {
    const { dialog, onBack, unmount } = await conflict();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard unsaved edits' }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(unsaved.has(recoveryKey('discard-piece'))).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    render(
      <WritingEditor initial={initial()} editable modelAvailable={false} onCopy={vi.fn()} onBack={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Section text' }).value).toBe(
        'Saved writing',
      ),
    );
  });
});

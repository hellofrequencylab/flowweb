import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WritersBlock } from '../src/apps/WritersBlock';

vi.mock('../src/hosted/auth', () => ({
  accessToken: async () => 'writer-token',
  chosenAccount: () => 'business-1',
  signedInUserId: () => 'writer-1',
}));

function project(id: string) {
  return {
    id,
    title: 'An essay',
    revision: 1,
    updated_at: '2026-12-05T12:00:00Z',
    content: {
      type: 'writers-block',
      source: 'draft',
      frameworkVersion: 1,
      format: 'essay',
      status: 'draft',
      original: 'Original text',
      brief: { reader: '', idea: '', outcome: '', channel: '', confirmed: false },
      sections: [
        { id: 'first', title: 'Opening', purpose: 'Set the scene', text: 'Original text', skipped: false },
      ],
    },
  };
}

function api(
  id: string,
  options: { modelAvailable?: boolean; conflict?: boolean; saveStatus?: number } = {},
) {
  let saved = project(id);
  const fetchMock = vi.fn(async (path: string, options_?: RequestInit) => {
    const body = options_?.body ? JSON.parse(String(options_.body)) : undefined;
    if (path.endsWith('/projects') && options_?.method === 'POST') {
      return Response.json({ data: { project: { ...saved, ...body, id: `${id}-copy` } } });
    }
    if (path.endsWith('/projects'))
      return Response.json({ data: { projects: [saved], modelAvailable: options.modelAvailable } });
    if (path.includes('/export?')) return Response.json({ data: { text: saved.content.sections[0]?.text } });
    if (path.endsWith('/coach'))
      return Response.json({
        data: {
          coaching: {
            inputRevision: saved.revision,
            primary: { kind: 'concision', title: 'Trim the opening', action: 'Start with fewer words.' },
            prompts: body.mode === 'prompts' ? ['Recall the scene.'] : [],
            additional: [],
            proposal: {
              kind: 'replace_text',
              sectionId: 'first',
              start: 0,
              end: 8,
              quote: 'Original',
              replacement: 'First',
              inputRevision: saved.revision,
            },
            ...(body.useModel && { modelStatus: 'fallback' }),
          },
        },
      });
    if (options_?.method === 'PATCH') {
      if (options.conflict) return Response.json({ error: {} }, { status: 409 });
      if (options.saveStatus) return Response.json({ error: {} }, { status: options.saveStatus });
      saved = { ...saved, ...body, revision: saved.revision + 1 };
    }
    return Response.json({ data: { project: saved } });
  });
  vi.stubGlobal('fetch', fetchMock);
  const calls = () =>
    fetchMock.mock.calls.map(([path, init]) => ({
      path,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));
  return { calls };
}

async function open() {
  fireEvent.click(await screen.findByRole('button', { name: 'An essay' }));
  return await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Section text' });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Writers Block editor', () => {
  it('recovers an unsaved section across in-app navigation and autosaves it', async () => {
    const server = api('recovery');
    const first = render(<WritersBlock />);
    fireEvent.change(await open(), { target: { value: 'Recovered draft' } });
    first.unmount();

    render(<WritersBlock />);
    expect(await screen.findByText(/Unsaved edits/)).toBeTruthy();
    expect((await open()).value).toBe('Recovered draft');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'), { timeout: 2_000 });
    const save = server.calls().find((call) => call.method === 'PATCH');
    expect(save?.body.revision).toBe(1);
    expect(save?.body.content.sections[0].text).toBe('Recovered draft');
  });

  it('keeps draft text when changing modes and disables an older proposal', async () => {
    const server = api('proposal', { modelAvailable: true });
    render(<WritersBlock />);
    const text = await open();

    fireEvent.change(screen.getByLabelText('Assistance mode'), { target: { value: 'prompts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get writing prompts' }));
    expect(await screen.findByText('Recall the scene.')).toBeTruthy();
    expect(text.value).toBe('Original text');
    expect(server.calls().find((call) => call.path.endsWith('/coach'))?.body.useModel).toBeUndefined();

    fireEvent.change(text, { target: { value: 'Edited by the writer' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply change' }).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Use AI for this request/));
    fireEvent.click(screen.getByRole('button', { name: 'Review whole piece' }));
    expect(await screen.findByText(/Feedback came from the built-in coach/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Use AI for this request/ }).checked).toBe(
      false,
    );
    expect(
      server
        .calls()
        .filter((call) => call.path.endsWith('/coach'))
        .at(-1)?.body.useModel,
    ).toBe(true);
    expect(text.value).toBe('Edited by the writer');
  });

  it('retains conflicting edits and saves them as a new piece', async () => {
    const server = api('conflict', { conflict: true });
    render(<WritersBlock />);
    const text = await open();
    fireEvent.change(text, { target: { value: 'My newer local text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(text.value).toBe('My newer local text');
    fireEvent.click(screen.getByRole('button', { name: 'Save as new piece' }));
    expect(await screen.findByRole('heading', { name: 'An essay (copy)' })).toBeTruthy();
    expect(
      server.calls().find((call) => call.path.endsWith('/projects') && call.method === 'POST')?.body.content
        .sections[0].text,
    ).toBe('My newer local text');
  });

  it.each([403, 500])(
    'preserves local edits and saved exports after a save fails with %s',
    async (status) => {
      const server = api(`save-failed-${status}`, { saveStatus: status });
      class DownloadURL extends URL {
        static createObjectURL = vi.fn((_blob: Blob) => 'blob:piece');
        static revokeObjectURL = vi.fn();
      }
      vi.stubGlobal('URL', DownloadURL);
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      render(<WritersBlock />);
      const text = await open();
      fireEvent.change(text, { target: { value: 'Unsaved writing after activation' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(text.value).toBe('Unsaved writing after activation');
      expect(text.readOnly).toBe(status === 403);
      if (status === 403) {
        expect(screen.queryByRole('button', { name: 'Save now' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Review whole piece' })).toBeNull();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Download unsaved edits' }));
      const localCopy = DownloadURL.createObjectURL.mock.calls[0]![0];
      expect(localCopy.type).toBe('application/json');
      const recovered = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(localCopy);
      });
      expect(JSON.parse(recovered).content.sections[0].text).toBe('Unsaved writing after activation');
      fireEvent.click(screen.getByRole('button', { name: 'Export saved version' }));
      await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(2));
      expect(server.calls().filter((call) => call.method === 'PATCH')).toHaveLength(1);
      expect(server.calls().some((call) => call.path.endsWith('/export?revision=1&format=markdown'))).toBe(
        true,
      );
      if (status === 403) {
        fireEvent.click(screen.getByRole('button', { name: '← Your pieces' }));
        expect(await screen.findByText(/Unsaved edits/)).toBeTruthy();
      }
    },
  );

  it('keeps exports available in the inactive app', async () => {
    const server = api('inactive');
    class DownloadURL extends URL {
      static createObjectURL = vi.fn(() => 'blob:piece');
      static revokeObjectURL = vi.fn();
    }
    vi.stubGlobal('URL', DownloadURL);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<WritersBlock active={false} />);
    const text = await open();
    expect(text.readOnly).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review whole piece' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export piece' }));
    await waitFor(() => expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce());
    expect(server.calls().some((call) => call.path.endsWith('/export?revision=1&format=markdown'))).toBe(
      true,
    );
  });
});

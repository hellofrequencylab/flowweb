// The component checks for FW-C-286; run by probes/ui/local-ai-settings.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub that answers /v1/local-ai with fwd's envelope.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalAiSettings } from '../../packages/web/src/settings/LocalAiSettings';

const STEPS = [
  { id: 'reply', label: 'Sort a reply', about: 'Reads a reply and says what kind it is.' },
  { id: 'intake', label: 'Read an event page', about: 'Pulls the date and place out of a page.' },
  { id: 'rewrite', label: 'Rewrite a draft', about: 'Changes a draft the way you asked.' },
];
const SAVED = { url: 'http://192.168.1.20:11434/v1', model: 'qwen3.5:4b', extra: { reasoning_effort: 'none', num_ctx: 8192 }, steps: ['reply'] };

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
/** `saved` is the local_ai that GET /v1/local-ai answers; undefined stands for a fwd that has no such route. */
function stubFwd(saved: typeof SAVED | null | undefined) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const envelope = (data: unknown, status = 200) =>
      new Response(JSON.stringify(status === 200 ? { data, as_of: new Date().toISOString(), head_seq: 1 } : { error: { code: 'not_found', message: 'no such route' } }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url !== '/v1/local-ai' || saved === undefined) return envelope(null, 404);
    if (method === 'GET') return envelope({ local_ai: saved, steps: STEPS });
    return envelope({ local_ai: { extra: {}, ...body }, steps: STEPS });
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const section = () => screen.getByRole('region', { name: /^Local AI/ });
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const saveButton = () => [...section().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save') as HTMLButtonElement;
const posts = () => calls.filter((c) => c.method === 'POST');

describe('Local AI in Settings', () => {
  it('shows the three jobs with what each is, and what was saved', async () => {
    stubFwd(SAVED);
    render(<LocalAiSettings />);
    const address = (await screen.findByLabelText('Server address')) as HTMLInputElement;
    expect(address.value).toBe(SAVED.url);
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe(SAVED.model);
    expect(screen.getAllByRole('checkbox').length).toBe(3);
    for (const s of STEPS) expect(section().textContent).toContain(s.about);
    expect(box(/Sort a reply/).checked).toBe(true);
    expect(box(/Read an event page/).checked).toBe(false);
    expect(box(/Rewrite a draft/).checked).toBe(false);
    expect(section().textContent).toMatch(/runs on your own machine/);
    expect(section().textContent).not.toMatch(/[\u2013\u2014]/);
    expect(calls).toEqual([{ method: 'GET', url: '/v1/local-ai', body: undefined }]);
  });

  it('saves the address, the model and the ticked jobs, and sends the options back as it read them', async () => {
    stubFwd(SAVED);
    render(<LocalAiSettings />);
    fireEvent.change(await screen.findByLabelText('Server address'), { target: { value: 'http://127.0.0.1:8080/v1' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gemma4:12b' } });
    fireEvent.click(box(/Rewrite a draft/));
    fireEvent.click(saveButton());
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0]).toEqual({
      method: 'POST',
      url: '/v1/local-ai',
      body: { url: 'http://127.0.0.1:8080/v1', model: 'gemma4:12b', steps: ['reply', 'rewrite'], extra: SAVED.extra },
    });
    await waitFor(() => expect(section().querySelector('[role="status"]')?.textContent).toMatch(/Saved/));
    expect(box(/Rewrite a draft/).checked).toBe(true);
  });

  it('starts empty when nothing was saved, with examples as placeholders and no reasoning by default', async () => {
    stubFwd(null);
    render(<LocalAiSettings />);
    const address = (await screen.findByLabelText('Server address')) as HTMLInputElement;
    const model = screen.getByLabelText('Model') as HTMLInputElement;
    expect([address.value, address.placeholder]).toEqual(['', 'http://127.0.0.1:11434/v1']);
    expect([model.value, model.placeholder]).toEqual(['', 'qwen3.5:4b']);
    expect((screen.getAllByRole('checkbox') as HTMLInputElement[]).every((c) => !c.checked)).toBe(true);
    fireEvent.change(address, { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.change(model, { target: { value: 'qwen3.5:4b' } });
    fireEvent.click(box(/Read an event page/));
    fireEvent.click(saveButton());
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0].body).toEqual({ url: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:4b', steps: ['intake'], extra: { reasoning_effort: 'none' } });
  });

  it('says so in one sentence, with no form, when the machine has no local AI yet', async () => {
    stubFwd(undefined);
    render(<LocalAiSettings />);
    await waitFor(() => expect(section().textContent).toMatch(/does not have local AI yet/));
    expect(calls.some((c) => c.method === 'GET' && c.url === '/v1/local-ai')).toBe(true);
    expect(section().querySelectorAll('input, button, select, textarea').length).toBe(0);
  });

  it('lets a person who may not change it read the choice and change nothing', async () => {
    stubFwd(SAVED);
    render(<LocalAiSettings canChange={false} />);
    const address = (await screen.findByLabelText('Server address')) as HTMLInputElement;
    expect(address.readOnly || address.disabled).toBe(true);
    const model = screen.getByLabelText('Model') as HTMLInputElement;
    expect(model.readOnly || model.disabled).toBe(true);
    expect((screen.getAllByRole('checkbox') as HTMLInputElement[]).every((c) => c.disabled)).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(section().textContent).toContain('Only an owner or admin can change this.');
    fireEvent.click(saveButton());
    expect(posts().length).toBe(0);
  });
});

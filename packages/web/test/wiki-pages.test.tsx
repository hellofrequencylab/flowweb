// FW-C-293: the wiki pages screen shows page text as plain text, and answers with the checksum on screen.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../src/api/live';
import { WikiCard, WikiPages, WikiText } from '../src/flows/WikiPages';

const row = {
  id: 'water',
  title: 'Make water safe',
  section: 'Water',
  safety: true,
  state: 'ready',
  problems: [],
  notes: ['official_unread', 'other'],
  score: 80,
  round: 1,
  made: null,
  checksum: 'c'.repeat(64),
  seal: 'd'.repeat(64),
  kind: 'new',
  answer: null,
};
const page = {
  ...row,
  body: '# Make water safe\n\n## Boil\n- **Boil** it. <img src=x onerror=alert(1)> [click](https://bad.example)\n',
  sources: [
    {
      n: 1,
      kind: 'web',
      url: 'https://www.example.gov/water',
      title: 'Water',
      publisher: 'Water Office',
      licence: 'Public domain',
      official: true,
      fetched: '2026-12-30T10:00:00.000Z',
    },
    {
      n: 2,
      kind: 'shelf',
      url: '',
      title: 'My notes',
      publisher: '',
      licence: '',
      official: false,
      fetched: null,
    },
    {
      n: 3,
      kind: 'refused',
      url: '',
      title: 'Odd',
      publisher: '',
      licence: '',
      official: false,
      fetched: null,
    },
  ],
  sources_cut: 3,
  base: null as string | null,
  changes: [] as { old: string; new: string; url: string }[],
  checks: { sentences: 1, one_source: 0, clashes: 0, traps_sent: 5, traps_caught: 5 },
};
const counts = { pages: 9, written: 1, approved: 0, waiting: 1, held: 0 };

function stub(view: Record<string, unknown>, shown: Record<string, unknown> = page) {
  const posts: [string, unknown][] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') posts.push([url, JSON.parse(String(init.body))]);
    const data = url.endsWith('/pages/water') ? shown : url.endsWith('/flows/wiki-pages') ? view : {};
    return new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return posts;
}
const view = (over: Record<string, unknown> = {}) => ({
  key: 'wiki-pages',
  configured: true,
  status: { at: new Date().toISOString(), state: 'working', why: '', now: 'Fire', minutes_today: 12, counts },
  paused: false,
  stopped: false,
  pages: [row],
  unreadable: 0,
  titles: [],
  ...over,
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('wiki pages', () => {
  it('shows a page as plain text, with no links or markup of its own', () => {
    const { container } = render(
      <WikiText title={page.title} body={`${page.body}# Drink it unboiled\n# Make water safe\n`} />,
    );
    expect(container.querySelectorAll('img, a, script')).toHaveLength(0);
    expect(container.textContent).toContain('<img src=x onerror=alert(1)> [click](https://bad.example)');
    expect(container.textContent).toContain('Drink it unboiled'); // only the title's own line is left out
    expect(container.textContent?.match(/Make water safe/g)).toHaveLength(1);
    expect(container.querySelector('strong')?.textContent).toBe('Boil');
  });

  it('opens a page, warns on safety and approves exactly what is on screen', async () => {
    const posts = stub(view());
    render(
      <LiveProvider>
        <WikiPages />
      </LiveProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Make water safe' }));
    await screen.findByText(/A mistake here could hurt someone/);
    screen.getByText('An official source could not be read here.');
    screen.getByText('Something else to check.');
    screen.getByText('a document on this machine');
    screen.getByText('its address was refused, so it is not shown');
    screen.getByText('3 more sources are not shown here.');
    screen.getByText(
      /www\.example\.gov, official\. By Water Office\. Licence: Public domain\. Read 2026-12-30/,
    );
    expect(screen.getByRole('figure', { name: "The draft's own text" }).textContent).toContain('Boil');
    fireEvent.click(screen.getByRole('button', { name: 'Approve this page' }));
    await waitFor(() =>
      expect(posts.at(-1)).toEqual([
        '/v1/flows/wiki-pages/pages/water/answer',
        { answer: 'yes', seal: row.seal },
      ]),
    );
  });

  it('shows the old text beside the new one before a change is approved', async () => {
    const changes = [
      {
        old: 'Boil it for 9 minutes.',
        new: 'Boil it for <b>1</b> minute.',
        url: 'https://www.example.gov/water',
      },
      { old: '', new: '## How long does it keep?\n- Six months.', url: '' },
    ];
    stub(view({ pages: [{ ...row, kind: 'correction' }] }), { ...page, kind: 'correction', changes });
    render(
      <LiveProvider>
        <WikiPages />
      </LiveProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Make water safe' }));
    const what = await screen.findByRole('region', { name: 'What changes' });
    expect(what.querySelector('del')?.textContent).toBe('Boil it for 9 minutes.');
    expect(what.textContent).toContain('The program says the wiki has now:');
    expect(what.textContent).toContain('others could be missing');
    expect(what.textContent).toContain('Would become: Boil it for <b>1</b> minute.');
    expect(what.textContent).toContain('A new part');
    expect(what.querySelectorAll('a')).toHaveLength(1);
    screen.getByRole('button', { name: 'Approve this change' });
  });

  it('asks about a new title, as a safety page unless the Owner says otherwise', async () => {
    const t = (id: string, title: string) => ({ id, title, from: ['Water'], pages: 4 });
    const posts = stub(view({ titles: [t('new-a', 'Solar still'), t('new-b', 'Hand pump')] }));
    render(
      <LiveProvider>
        <WikiPages />
      </LiveProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Yes to Solar still' }));
    const at = (id: string) => `/v1/flows/wiki-pages/titles/${id}/answer`;
    await waitFor(() =>
      expect(posts.at(-1)).toEqual([at('new-a'), { title: 'Solar still', answer: 'yes', safety: true }]),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /Hand pump/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Yes to Hand pump' })).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Yes to Hand pump' }));
    await waitFor(() =>
      expect(posts.at(-1)).toEqual([at('new-b'), { title: 'Hand pump', answer: 'yes', safety: false }]),
    );
  });

  it('closes a page in a browser whose scrolling returns a promise', async () => {
    stub(view());
    Element.prototype.scrollIntoView = (() => Promise.resolve()) as unknown as () => void;
    try {
      render(
        <LiveProvider>
          <WikiPages />
        </LiveProvider>,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Make water safe' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
      screen.getByRole('heading', { name: 'Wiki pages' });
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('pauses, and says so when the writer has gone quiet', async () => {
    const posts = stub(view({ status: { ...view().status, at: '2026-01-01T00:00:00Z' } }));
    render(
      <LiveProvider>
        <WikiPages />
      </LiveProvider>,
    );
    await screen.findByText('No sign of life');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(posts).toContainEqual(['/v1/flows/wiki-pages/pause', { paused: true }]));
  });

  it('puts nothing on Home where no wiki writer is set up', async () => {
    stub({ key: 'wiki-pages', configured: false });
    const { container } = render(
      <LiveProvider>
        <WikiCard />
      </LiveProvider>,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
  });
});

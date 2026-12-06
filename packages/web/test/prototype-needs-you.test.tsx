import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrefsProvider } from '../src/shell/prefs';
import { RouterProvider, useRouter } from '../src/shell/router';
import { TablePage } from '../src/table/TablePage';

const data = vi.hoisted(() => ({
  honesty: 'current',
  messages: 2 as number | null,
  emptyCards: false,
  emailQueue: false,
}));
const cards = [
  { id: 'first', title: 'First decision', variant: 'approve', created_at: '2026-12-05T08:00:00Z' },
  { id: 'second', title: 'Second decision', variant: 'answer', created_at: '2026-12-05T09:00:00Z' },
];
vi.mock('../src/api/resource', () => ({
  useResource: (key: string) => ({
    data:
      key === 'cards'
        ? data.honesty === 'unknown'
          ? null
          : { cards: data.emptyCards ? [] : cards }
        : key === 'supervisor'
          ? { sender: { installed: false } }
          : key.startsWith('flow-drafts:')
            ? {
                drafts: [
                  {
                    id: key,
                    subject: 'A private message',
                    body: 'Original message',
                    to: 'reader@example.test',
                    status: data.messages === 0 ? 'approved' : 'waiting_for_owner',
                    created_at: '2026-12-05T08:00:00Z',
                    channel: 'founder_email',
                  },
                  {
                    id: `${key}-second`,
                    subject: 'Another private message',
                    body: 'Older message',
                    to: 'reader@example.test',
                    status: data.messages === 0 ? 'approved' : 'waiting_for_owner',
                    created_at: '2026-12-04T08:00:00Z',
                    channel: 'founder_email',
                  },
                ],
              }
            : null,
    honesty: data.honesty,
    asOf: '2026-12-05T09:00:00Z',
    error: new Error('Connection unavailable'),
    reload: () => {},
  }),
}));
vi.mock('../src/table/waiting', () => ({
  useReadyMessages: () => data.messages,
  useInboxFlows: () =>
    data.emailQueue
      ? [{ key: 'email-queue', title: 'Email templates' }]
      : [
          { key: 'alpha', title: 'Alpha messages' },
          { key: 'beta', title: 'Beta messages' },
        ],
}));
vi.mock('../src/flows', async () => ({
  DraftsInbox: (await import('../src/flows/DraftsInbox')).DraftsInbox,
}));
vi.mock('../src/table/CardView', () => ({
  CardView: ({
    id,
    showEvidence,
    onToggleEvidence,
  }: {
    id: string;
    showEvidence: boolean;
    onToggleEvidence: () => void;
  }) => (
    <article aria-label="Selected decision">
      <h2 id="card-heading" tabIndex={-1}>
        {id}
      </h2>
      <button type="button" onClick={onToggleEvidence}>
        {showEvidence ? 'Hide evidence' : 'Show evidence'}
      </button>
    </article>
  ),
}));

beforeEach(() => {
  data.honesty = 'current';
  data.messages = 2;
  data.emptyCards = false;
  data.emailQueue = false;
  history.replaceState(null, '', '/inbox/first');
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Route() {
  const { loc } = useRouter();
  return <TablePage cardId={loc.path.startsWith('/inbox/') ? loc.path.split('/')[2] : undefined} />;
}
function show() {
  return render(
    <PrefsProvider>
      <RouterProvider>
        <Route />
      </RouterProvider>
    </PrefsProvider>,
  );
}

describe('the prototype review queue', () => {
  it('keeps deep card links and keyboard selection with one review panel', () => {
    show();
    expect(screen.getAllByRole('article', { name: 'Selected decision' })).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(location.pathname).toBe('/inbox/second');
    expect(screen.getByRole('heading', { name: 'second' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'e' });
    expect(screen.getByRole('button', { name: 'Show evidence' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'k' });
    expect(location.pathname).toBe('/inbox/first');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(location.pathname).toBe('/inbox/second');
  });

  it('reviews one message flow at a time and retains unsaved editing across flow switches', () => {
    show();
    const flows = screen.getByRole('list', { name: 'Message flows' });
    fireEvent.click(within(flows).getByRole('button', { name: /Alpha messages/ }));
    expect(screen.queryByRole('article', { name: 'Selected decision' })).toBeNull();
    fireEvent.click(screen.getByText(/Choose a message/));
    expect(screen.getByRole('listbox', { name: 'All drafts' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ready 2/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /Another private message/ }));
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
    const message = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    fireEvent.change(message, { target: { value: 'My unsaved message' } });
    fireEvent.click(within(flows).getByRole('button', { name: /Beta messages/ }));
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    fireEvent.click(within(flows).getByRole('button', { name: /Alpha messages/ }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe(
      'My unsaved message',
    );
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Subject' }).value).toBe(
      'Another private message',
    );
    expect(screen.queryByRole('button', { name: 'Approve and send' })).toBeNull();
  });

  it('keeps an existing email preview visible while new-template composition starts collapsed', () => {
    data.emailQueue = true;
    show();
    fireEvent.click(screen.getByRole('button', { name: /Email templates/ }));
    expect(screen.getByRole('heading', { name: 'A private message' })).toBeTruthy();
    const summary = screen.getByText('Write a new email template');
    expect(summary.closest('details')?.open).toBe(false);
    expect(screen.getByRole('textbox', { name: 'Draft name' }).closest('details')).toBe(
      summary.closest('details'),
    );
    fireEvent.click(summary);
    expect(screen.getByRole('textbox', { name: 'Draft name' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stage draft for Email Studio' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'A private message' })).toBeTruthy();
  });

  it('shows a confirmed empty queue while keeping message history selectable', () => {
    data.emptyCards = true;
    data.messages = 0;
    history.replaceState(null, '', '/inbox');
    show();
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Alpha messages' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Alpha messages/ }));
    expect(screen.getByRole('heading', { name: 'Alpha messages' })).toBeTruthy();
  });

  it('does not claim the queue is empty when decisions and message counts are unavailable', () => {
    data.honesty = 'unknown';
    data.messages = null;
    show();
    expect(screen.getByText(/decision cards/)).toBeTruthy();
    expect(screen.queryByText('Nothing needs you.')).toBeNull();
  });
});

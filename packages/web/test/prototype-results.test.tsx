import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunsPage } from '../src/runs/RunsPage';
import { RouterProvider } from '../src/shell/router';

const state = vi.hoisted(() => ({ current: true, flowName: '' }));
const data = {
  data_as_of: '2026-12-05T12:00:00Z',
  runs: [
    {
      run_id: 'checked',
      row_id: 'FW-C-301',
      status: 'artifact_verified',
      vendor: 'fake',
      adapter: 'fake',
      cost_usd: 0,
      sandbox: 'none',
    },
    {
      run_id: 'unchecked',
      row_id: 'FW-C-302',
      status: 'finished_unchecked',
      vendor: 'fake',
      adapter: 'fake',
      cost_usd: 0,
      sandbox: 'none',
    },
    { run_id: 'active', status: 'running', vendor: 'fake', adapter: 'fake', cost_usd: 0, sandbox: 'none' },
  ],
  flow_runs: [
    {
      id: 'drafts',
      kind: 'cycle',
      flow: 'weekly-newsletter',
      outcome: 'drafted',
      drafts: 3,
      found: 5,
      started_at: '2026-12-05T12:00:00Z',
      ended_at: '2026-12-05T12:01:00Z',
    },
    {
      id: 'failure',
      kind: 'cycle',
      flow: 'newsletter-hunt',
      outcome: 'failed',
      drafts: 0,
      found: 0,
      reason: 'Source unavailable',
      started_at: '2026-12-05T12:00:00Z',
      ended_at: '2026-12-05T12:01:00Z',
    },
  ],
};
vi.mock('../src/api/resource', () => ({
  useResource: (key: string) => ({
    data:
      key === 'result:flow-names'
        ? { flows: state.flowName ? [{ key: 'weekly-newsletter', name: state.flowName }] : [] }
        : data,
    honesty: state.current ? 'current' : 'stale',
    asOf: data.data_as_of,
    reload: vi.fn(),
  }),
}));
vi.mock('../src/runs/RunsTimeline', () => ({ RunsTimeline: () => <p>Run timeline</p> }));
beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  state.current = true;
  state.flowName = '';
  history.replaceState(null, '', '/runs');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const show = () =>
  render(
    <RouterProvider>
      <RunsPage />
    </RouterProvider>,
  );

describe('Prototype Results page', () => {
  it('leads with real grouped outcomes and keeps telemetry in a closed disclosure', () => {
    show();
    expect(screen.getByRole('heading', { name: 'What got done.' })).toBeTruthy();
    const feed = screen.getByRole('region', { name: 'Recorded results' });
    expect(within(feed).getByRole('heading', { name: 'Weekly newsletter' })).toBeTruthy();
    expect(within(feed).getByText('3 drafts prepared')).toBeTruthy();
    expect(within(feed).getByText('Not checked yet · 5 leads found')).toBeTruthy();
    expect(within(feed).getByRole('heading', { name: 'FW-C-301' })).toBeTruthy();
    expect(within(feed).getByText('Work checked')).toBeTruthy();
    expect(within(feed).queryByText('active')).toBeNull();
    expect(
      within(feed)
        .getByRole('link', { name: 'Open 3 drafts prepared for Weekly newsletter' })
        .getAttribute('href'),
    ).toBe('/flows/weekly-newsletter');
    const details = screen.getByText('Run details and filters').closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText('Run details and filters'));
    expect(details.open).toBe(true);
    expect(screen.getByRole('link', { name: 'active' })).toBeTruthy();
    expect(screen.getByLabelText('Status')).toBeTruthy();
    expect(screen.getByLabelText('Vendor')).toBeTruthy();
  });

  it('filters the feed by real group while preserving existing status and vendor query values', () => {
    history.replaceState(null, '', '/runs?status=unchecked&vendor=fake');
    show();
    const filter = screen.getByRole('group', { name: 'Filter results' });
    fireEvent.click(within(filter).getByRole('button', { name: 'Weekly newsletter' }));
    const feed = screen.getByRole('region', { name: 'Recorded results' });
    expect(within(feed).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('results recorded').parentElement?.querySelector('dd')?.textContent).toBe('1');
    expect(screen.getByText('not checked yet').parentElement?.querySelector('dd')?.textContent).toBe('1');
    expect(within(feed).queryByText('Work checked')).toBeNull();
    expect(location.search).toContain('status=unchecked');
    expect(location.search).toContain('vendor=fake');
    expect(new URLSearchParams(location.search).get('group')).toBe('Weekly newsletter');
  });

  it('never promotes unchecked flow reports into checked results', () => {
    history.replaceState(null, '', '/runs?status=succeeded');
    show();
    const feed = screen.getByRole('region', { name: 'Recorded results' });
    expect(within(feed).getAllByRole('listitem')).toHaveLength(1);
    expect(within(feed).getByText('Work checked')).toBeTruthy();
    expect(within(feed).queryByText('3 drafts prepared')).toBeNull();
  });

  it('uses the current workflow name when the owner has renamed it', () => {
    state.flowName = 'The community letter';
    show();
    expect(screen.getByRole('heading', { name: 'The community letter' })).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Open 3 drafts prepared for The community letter' })
        .getAttribute('href'),
    ).toBe('/flows/weekly-newsletter');
  });

  it('shows Unknown summary figures and last known result labels when stale', () => {
    state.current = false;
    show();
    expect(screen.getAllByText('Unknown')).toHaveLength(2);
    expect(
      within(screen.getByRole('region', { name: 'Recorded results' })).getAllByText(/Last known result/),
    ).toHaveLength(4);
  });
});

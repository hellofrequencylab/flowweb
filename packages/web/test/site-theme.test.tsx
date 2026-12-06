import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunsPage } from '../src/runs/RunsPage';
import { App } from '../src/shell/App';
import { RouterProvider } from '../src/shell/router';

const data = vi.hoisted(() => ({
  runs: [
    {
      run_id: 'checked-run',
      status: 'artifact_verified',
      vendor: 'fake',
      adapter: 'fake',
      cost_usd: 0,
      sandbox: 'none',
    },
    {
      run_id: 'unchecked-run',
      status: 'finished_unchecked',
      vendor: 'fake',
      adapter: 'fake',
      cost_usd: 0,
      sandbox: 'none',
    },
  ],
  flow_runs: [
    {
      id: 'draft-report',
      kind: 'cycle',
      flow: 'weekly-newsletter',
      outcome: 'drafted',
      drafts: 1,
      found: 1,
      started_at: '2026-12-05T00:00:00Z',
    },
  ],
  data_as_of: '2026-12-05T00:00:00Z',
}));
vi.mock('../src/api/resource', () => ({
  useResource: () => ({ data, honesty: 'current', reload: vi.fn() }),
}));
vi.mock('../src/runs/RunsTimeline', () => ({ RunsTimeline: () => null }));
vi.mock('../src/ui-kit/honest', () => ({
  AsOf: () => null,
  Empty: ({ children }: { children: React.ReactNode }) => children,
  ResourceView: ({ children }: { children: (d: typeof data) => React.ReactNode }) => children(data),
}));
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/privacy');
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});

describe('Shared site appearance', () => {
  it.each(['/privacy', '/terms'])('applies the navy preference on direct %s entry', (path) => {
    history.replaceState(null, '', path);
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });
  it('preserves an explicit light preference on public legal pages', () => {
    localStorage.setItem('fw.prefs.v2', JSON.stringify({ theme: 'light' }));
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe('light');
  });
  it('keeps unchecked work out of checked results', () => {
    history.replaceState(null, '', '/runs?status=succeeded');
    render(
      <RouterProvider>
        <RunsPage />
      </RouterProvider>,
    );
    expect(screen.getByRole('heading', { name: 'What got done.', level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'checked-run' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'unchecked-run' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Weekly newsletter' })).toBeNull();
    expect(
      within(screen.getByLabelText('Status')).getByRole('option', { name: 'Not checked yet' }),
    ).toBeTruthy();
  });
  it('shows unchecked work in its own explicitly named result filter', () => {
    history.replaceState(null, '', '/runs?status=unchecked');
    render(
      <RouterProvider>
        <RunsPage />
      </RouterProvider>,
    );
    expect(screen.getByRole('link', { name: 'unchecked-run' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Weekly newsletter' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'checked-run' })).toBeNull();
  });
});

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Supervisor, SupervisorFlow } from '../src/api/types';
import { FlowsHome } from '../src/flows/FlowsHome';
import { RouterProvider } from '../src/shell/router';

const source = vi.hoisted(() => ({ current: true, supervisor: null as Supervisor | null }));
const at = '2026-12-05T18:00:00Z';
const resource = (data: unknown) => ({ data, honesty: source.current ? 'current' : 'stale', asOf: at });
vi.mock('../src/api/resource', () => ({
  useResource: (key: string) =>
    resource(
      key === 'supervisor'
        ? source.supervisor
        : {
            byFlow: { writing: { ready: 2, sent: 0, replied: 0, total: 2, blanks: 0 } },
          },
    ),
}));
vi.mock('../src/api/live', () => ({
  useLive: () => ({ connection: 'up' }),
  useStatusResource: () => resource({ cards_open: 1, spend_today: { usd: 1.25, cap_usd: 20 } }),
}));
vi.mock('../src/dawn/DawnLog', () => ({ Problems: () => null }));
vi.mock('../src/dawn/Today', () => ({ RegionProgress: () => null }));
vi.mock('../src/flows/MoreProfiles', () => ({ MoreProfiles: () => null }));

function flow(key: string, state: SupervisorFlow['state'], gate: SupervisorFlow['gate'] = null) {
  return {
    key,
    name: key === 'writing' ? 'Writing practice' : key,
    state,
    gate,
    enabled: true,
    dial: 'draft',
    tier: 'L1',
    reason: '',
    open_asks: 0,
    budget: null,
  } as SupervisorFlow;
}
function show() {
  return render(
    <RouterProvider>
      <FlowsHome />
    </RouterProvider>,
  );
}
afterEach(cleanup);
beforeEach(() => {
  source.current = true;
  source.supervisor = {
    data_as_of: at,
    kill_switch: false,
    paused: false,
    running: 1,
    max_concurrent: 4,
    gates: [],
    next: [],
    flows: [
      flow('Research', 'running'),
      flow('writing', 'held', 'open_asks'),
      flow('Publishing', 'held', 'stalled'),
      flow('Archive', 'held', 'not_due'),
    ],
  };
});

describe('Deep water workflow overview', () => {
  it('uses a large-ring grid of real workflows and keeps the supervisor status compact', () => {
    const view = show();
    expect(screen.getByRole('heading', { name: 'Your workflows' })).toBeTruthy();
    const grid = screen.getByRole('list', { name: 'Flows the Supervisor runs' });
    const links = within(grid).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/flows/Research',
      '/flows/writing',
      '/flows/Publishing',
      '/flows/Archive',
      '/start',
    ]);
    expect(within(grid).getByText('Writing practice')).toBeTruthy();
    expect(within(grid).getByText('Add a flow')).toBeTruthy();
    expect(grid.className).toBe('workflow-orbits');
    expect(grid.querySelectorAll('.flow-ring')).toHaveLength(4);
    expect(grid.querySelector<HTMLElement>('.flow-ring')?.style.width).toBe('150px');
    expect(view.container.querySelector('.sup-map')).toBeNull();
    expect(screen.getByRole('group', { name: 'Supervisor: Working' }).textContent).toContain(
      '1 of 4 running',
    );
  });

  it('filters workflow rows by the real running, waiting, and problem states', () => {
    show();
    const filters = screen.getByRole('group', { name: 'Show workflows' });
    const list = screen.getByRole('list', { name: 'Flows' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    for (const [filter, title] of [
      ['Needs you', 'Writing practice'],
      ['Running', 'Research'],
      ['Problems', 'Publishing'],
    ]) {
      fireEvent.click(within(filters).getByRole('button', { name: new RegExp(filter) }));
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);
      expect(within(list).getByRole('link').textContent).toContain(title);
    }
    fireEvent.click(within(filters).getByRole('button', { name: /All/ }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
  });

  it('shows stale workflow rings as Unknown and removes all live animation', () => {
    source.current = false;
    show();
    const grid = screen.getByRole('list', { name: 'Flows the Supervisor runs' });
    expect(within(grid).getAllByText('Unknown')).toHaveLength(4);
    expect(grid.querySelector('.fw-motion')).toBeNull();
    expect(screen.getByRole('group', { name: 'Supervisor: Unknown' }).textContent).toContain('Last known');
    expect(screen.queryByRole('group', { name: 'Show workflows' })).toBeNull();
  });
});

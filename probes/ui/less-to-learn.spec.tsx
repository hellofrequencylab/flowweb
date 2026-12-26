// The component checks for FW-C-253; run by probes/ui/less-to-learn.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub answering GET /v1/setup; HOSTED stays off (the Mac).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../packages/web/src/hosted/auth', async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, HOSTED: false, accessToken: async () => null, signedInEmail: () => 'owner@example.com' };
});

import { LiveProvider } from '../../packages/web/src/api/live';
import { PLACES, TODO_SHAPES, viewFromUrl } from '../../packages/web/src/office/Views';
import { groupsOf, SetupPage } from '../../packages/web/src/setup/SetupPage';
import { PrefsProvider } from '../../packages/web/src/shell/prefs';
import { RouterProvider } from '../../packages/web/src/shell/router';

const step = (id: string, done: boolean, required = true) => ({
  id,
  title: `Check ${id}`,
  required,
  done,
  detail: `Detail for ${id}.`,
  fix: done ? null : `pnpm fw fix-${id}`,
});
// The six checks `fw setup` reports: the machine and sign-ins are done, the project is labelled but not briefed.
const setup = {
  ready: false,
  next: 'brief',
  fwd: 'up',
  checked_at: '2026-12-21T00:00:00Z',
  steps: [
    step('machine', true),
    step('sign_ins', true),
    step('project', true),
    step('brief', false),
    step('flow', false),
    step('live_site', false, false),
  ],
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/setup')
      return new Response(JSON.stringify({ data: setup, as_of: '2026-12-21T00:00:00Z', head_seq: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'not here', details: {} } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

describe('Less to learn (FW-C-253)', () => {
  it('folds the six setup checks into three steps', () => {
    const g = groupsOf(setup as never);
    expect(g.map((x) => x.title)).toEqual(['Connect the AI', 'Pick a project', 'Turn on a first flow']);
    expect(g.map((x) => x.done)).toEqual([true, false, false]);
    expect(g[1]?.open?.id).toBe('brief');
  });

  it('shows Get started as three steps, the next one marked, with its fix', async () => {
    render(
      <RouterProvider>
        <PrefsProvider>
          <LiveProvider>
            <SetupPage />
          </LiveProvider>
        </PrefsProvider>
      </RouterProvider>,
    );
    expect(await screen.findByText('1 of 3 steps done.')).toBeTruthy();
    const list = screen.getAllByRole('list').find((l) => l.tagName === 'OL');
    const items = within(list as HTMLElement).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[1]?.getAttribute('aria-current')).toBe('step');
    expect(within(items[1] as HTMLElement).getByText('pnpm fw fix-brief')).toBeTruthy();
    expect(screen.queryByText(/required steps/)).toBeNull();
  });

  it('gives the Office three places, To-dos shown four ways, and no Projects view', () => {
    expect(PLACES.map((p) => p.label)).toEqual(['Office', 'To-dos', 'Team']);
    expect(TODO_SHAPES.map((p) => p.label)).toEqual(['List', 'Board', 'Calendar', 'People']);
    history.replaceState(null, '', '/office?view=projects');
    expect(viewFromUrl()).toBe('office');
  });
});

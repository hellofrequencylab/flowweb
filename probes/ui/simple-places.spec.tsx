// The component checks for FW-C-251; run by probes/ui/simple-places.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub; HOSTED stays off (the Mac).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../packages/web/src/hosted/auth', async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return { ...real, HOSTED: false, accessToken: async () => null, signedInEmail: () => 'owner@example.com' };
});

import { LiveProvider } from '../../packages/web/src/api/live';
import type { Supervisor } from '../../packages/web/src/api/types';
import { homeLine } from '../../packages/web/src/flows/FlowsHome';
import { SettingsPage } from '../../packages/web/src/settings/SettingsPage';
import { MorePage, TopNav } from '../../packages/web/src/shell/Nav';
import { PrefsProvider } from '../../packages/web/src/shell/prefs';
import { RouterProvider } from '../../packages/web/src/shell/router';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ error: { code: 'not_found', message: 'not here', details: {} } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flow = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  name: key,
  enabled: true,
  state: 'idle',
  gate: null,
  reason: '',
  dial: 'draft',
  ...over,
});
const sup = (flows: unknown[], over: Record<string, unknown> = {}) =>
  ({ flows, running: 0, max_concurrent: 4, paused: false, kill_switch: false, ...over }) as unknown as Supervisor;
const counts = (ready: number) => ({
  data_as_of: '2026-12-21T00:00:00Z',
  byFlow: { a: { ready, blanks: 0, sent: 0, replied: 0, total: ready } },
});

describe('four clear places (FW-C-251)', () => {
  it('Home says one thing: what is on and what waits, or what is wrong', () => {
    expect(homeLine(null, null, null)).toBeNull();
    expect(homeLine(sup([flow('a'), flow('b', { enabled: false })]), counts(2), 1)).toBe(
      '1 flow on. 3 things wait for you.',
    );
    expect(homeLine(sup([flow('a'), flow('b')]), counts(0), 0)).toBe('2 flows on. Nothing needs you.');
    expect(homeLine(sup([flow('a')]), counts(1), 0)).toBe('1 flow on. 1 thing waits for you.');
    expect(homeLine(sup([flow('a')], { kill_switch: true }), counts(0), 0)).toBe('Everything is stopped.');
    expect(homeLine(sup([flow('a')], { paused: true }), counts(0), 0)).toBe('Your flows are paused.');
    expect(homeLine(sup([flow('a', { gate: 'no_engine' })]), counts(0), 0)).toBe('1 flow needs a fix.');
    expect(homeLine(sup([flow('a')]), null, 0)).toBeNull();
  });

  it('More holds four links and no tab repeats one of them', () => {
    history.replaceState(null, '', '/more');
    const more = render(
      <RouterProvider>
        <LiveProvider>
          <MorePage />
        </LiveProvider>
      </RouterProvider>,
    );
    const links = within(more.container)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/site', '/hood', '/setup', '/settings']);
    more.unmount();
    const top = render(
      <RouterProvider>
        <LiveProvider>
          <TopNav />
        </LiveProvider>
      </RouterProvider>,
    );
    const tabs = within(top.container)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    for (const l of ['/site', '/hood', '/setup', '/settings', '/runs']) expect(tabs).not.toContain(l);
  });

  it('Settings opens with a jump row over named bands, in order', () => {
    render(
      <PrefsProvider>
        <LiveProvider>
          <SettingsPage pairedAt={new Date().toISOString()} onSignedOut={() => {}} onOpenKill={() => {}} />
        </LiveProvider>
      </PrefsProvider>,
    );
    const jump = screen.getByRole('navigation', { name: 'Settings sections' });
    const words = within(jump)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(words).toEqual(['Safety', 'This browser', 'AI and voice', 'Connections', 'Look']);
    for (const a of within(jump).getAllByRole('link')) {
      const id = (a.getAttribute('href') ?? '').slice(1);
      expect(document.getElementById(id), id).not.toBeNull();
    }
    const kill = screen.getByRole('heading', { level: 2, name: /^Kill switch/ });
    const ai = document.getElementById('band-ai') as Element;
    expect(Boolean(kill.compareDocumentPosition(ai) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });
});

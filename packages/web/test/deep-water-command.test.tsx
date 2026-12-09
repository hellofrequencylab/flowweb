import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Layout } from '../src/shell/Layout';
import { BottomNav, TopNav } from '../src/shell/Nav';
import { PrefsProvider } from '../src/shell/prefs';
import { RouterProvider } from '../src/shell/router';
import { StatusStrip } from '../src/shell/StatusStrip';

const fixture = vi.hoisted(() => ({ status: null as unknown }));
vi.mock('../src/hosted/auth', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  HOSTED: true,
}));
vi.mock('../src/api/live', () => ({
  useLive: () => ({ connection: 'live', status: fixture.status, statusAt: null, refreshStatus: vi.fn() }),
}));
vi.mock('../src/api/resource', () => ({
  useResource: () => ({ data: { flows: [{ key: 'newsletter', name: 'Weekly newsletter' }] } }),
}));
vi.mock('../src/table/waiting', () => ({ useWaiting: () => ({ total: 3 }) }));
vi.mock('../src/flows/FlowsHome', () => ({ FlowsHome: () => <h1 tabIndex={-1}>Flows</h1> }));
vi.mock('../src/setup/SetupPage', () => ({ SetupNudge: () => null, SetupPage: () => null }));
vi.mock('../src/apps/AppsPage', () => ({
  AppsPage: () => <h1 tabIndex={-1}>Apps</h1>,
  WritersBlockAccess: () => null,
}));
vi.mock('../src/settings/siteSettings', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  useHomeRedirect: () => {},
}));

beforeEach(() => {
  fixture.status = null;
  history.replaceState(null, '', '/');
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open');
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
});

function workspace() {
  return render(
    <PrefsProvider>
      <RouterProvider>
        <Layout pairedAt="2026-12-05T00:00:00Z" onSignedOut={() => {}} />
      </RouterProvider>
    </PrefsProvider>,
  );
}

describe('Deep water command search', () => {
  it('opens from the header, filters Apps, and navigates on Enter', async () => {
    workspace();
    const primary = screen.getAllByRole('navigation', { name: 'Main' })[0]!;
    expect(
      within(primary)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/', '/inbox', '/runs', '/office', '/apps']);
    expect(within(primary).getByRole('link', { name: /^Flow\b/ })).toBeTruthy();
    expect(within(primary).getByRole('link', { name: /^Results\b/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search FlowWeb' }));
    const dialog = screen.getByRole('dialog', { name: 'Search FlowWeb' });
    const search = within(dialog).getByRole('searchbox', { name: 'Find a page or flow' });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'Apps' } });
    expect(within(dialog).getAllByRole('link')).toHaveLength(1);
    expect(within(dialog).getByRole('link', { name: 'Apps' }).getAttribute('href')).toBe('/apps');
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(location.pathname).toBe('/apps'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeTruthy();
  });

  it('keeps the Office (which holds the team) reachable and active from /team in desktop and phone navigation', () => {
    history.replaceState(null, '', '/team');
    render(
      <RouterProvider>
        <TopNav />
        <BottomNav />
      </RouterProvider>,
    );
    const bars = screen.getAllByRole('navigation', { name: 'Main' });
    for (const bar of bars) {
      const team = within(bar).getByRole('link', { name: 'Office' });
      expect(team.getAttribute('href')).toBe('/office');
      expect(team.getAttribute('aria-current')).toBe('page');
    }
    expect(within(bars[1]!).getByRole('link', { name: 'More' }).getAttribute('aria-current')).toBeNull();
  });

  it.each(['metaKey', 'ctrlKey'])('opens with %s K and restores focus after Escape', (modifier) => {
    workspace();
    const trigger = screen.getByRole('button', { name: 'Search FlowWeb' });
    trigger.focus();
    fireEvent.keyDown(window, { key: 'k', [modifier]: true });
    const dialog = screen.getByRole('dialog', { name: 'Search FlowWeb' });
    const search = within(dialog).getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'newsletter' } });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(within(dialog).getByRole('link', { name: 'Weekly newsletter' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on the backdrop and retains the available navigation destinations', () => {
    workspace();
    fireEvent.click(screen.getByRole('button', { name: 'Search FlowWeb' }));
    const dialog = screen.getByRole('dialog', { name: 'Search FlowWeb' });
    for (const name of [
      'Flows',
      'Needs you',
      'Runs and results',
      'Apps',
      'Your team',
      'Under the hood',
      'Settings',
    ]) {
      expect(within(dialog).getByRole('link', { name })).toBeTruthy();
    }
    fireEvent.click(dialog, { clientX: -1, clientY: -1 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows spend without an invented cap when the business has no cap', () => {
    fixture.status = {
      spend_today: { usd: 2, cap_usd: null },
      integrity: { ok: true },
      kill_switch: { state: 'ready' },
    };
    render(
      <PrefsProvider>
        <RouterProvider>
          <StatusStrip onStop={() => {}} onCommand={() => {}} />
        </RouterProvider>
      </PrefsProvider>,
    );
    expect(screen.getByText('$2.00').parentElement?.textContent).toBe('$2.00 today');
  });
});

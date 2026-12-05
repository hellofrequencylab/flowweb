import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppsPage, WritersBlockAccess } from '../src/apps/AppsPage';
import { RouterProvider } from '../src/shell/router';

const hosted = vi.hoisted(() => ({ account: 'business-a', request: vi.fn() }));
vi.mock('../src/hosted/auth', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  HOSTED: true,
  chosenAccount: () => hosted.account,
  v1: hosted.request,
}));

const app = {
  id: 'writers-block',
  name: 'Writers Block',
  description: 'Write and export long-form drafts.',
};

function catalog(active: boolean, canManage: boolean) {
  return { apps: [{ ...app, active }], can_manage: canManage };
}

function apps() {
  return (
    <RouterProvider>
      <AppsPage />
    </RouterProvider>
  );
}

beforeEach(() => {
  hosted.account = 'business-a';
  hosted.request.mockReset();
});
afterEach(cleanup);

describe('hosted Apps catalog', () => {
  it('enables and disables Writers Block for the current business', async () => {
    hosted.request
      .mockResolvedValueOnce(catalog(false, true))
      .mockResolvedValueOnce({ app: { ...app, active: true } })
      .mockResolvedValueOnce({ app: { ...app, active: false } });
    render(apps());

    fireEvent.click(await screen.findByRole('button', { name: 'Enable' }));
    expect(hosted.request).toHaveBeenNthCalledWith(
      2,
      'POST',
      '/apps/writers-block/activate',
      undefined,
      'business-a',
    );
    expect((await screen.findByRole('link', { name: 'Open app' })).getAttribute('href')).toBe(
      '/apps/writers-block',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    expect(hosted.request).toHaveBeenNthCalledWith(
      3,
      'DELETE',
      '/apps/writers-block/activate',
      undefined,
      'business-a',
    );
    expect(await screen.findByRole('link', { name: 'Open exports' })).toBeTruthy();
  });

  it('replaces status and permissions when the business changes', async () => {
    hosted.request.mockResolvedValueOnce(catalog(true, true)).mockResolvedValueOnce(catalog(false, false));
    const view = render(apps());
    expect(await screen.findByRole('button', { name: 'Disable' })).toBeTruthy();

    hosted.account = 'business-b';
    view.rerender(apps());
    expect(await screen.findByRole('link', { name: 'Open exports' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enable' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disable' })).toBeNull();
    expect(hosted.request).toHaveBeenLastCalledWith('GET', '/apps', undefined, 'business-b');
  });

  it('renders additional registered apps from the API', async () => {
    hosted.request.mockResolvedValueOnce({
      apps: [{ id: 'example-app', name: 'Example app', description: 'Another app.', active: true }],
      can_manage: false,
    });
    render(apps());
    expect(await screen.findByRole('heading', { name: 'Example app' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open app' }).getAttribute('href')).toBe('/apps/example-app');
  });

  it.each([true, false])('renders the deep link with active=%s', async (active) => {
    hosted.request.mockResolvedValueOnce(catalog(active, false));
    render(
      <RouterProvider>
        <WritersBlockAccess>
          {(enabled) => <p>{enabled ? 'Writing workspace' : 'Exports workspace'}</p>}
        </WritersBlockAccess>
      </RouterProvider>,
    );
    expect(await screen.findByText(active ? 'Writing workspace' : 'Exports workspace')).toBeTruthy();
  });
});

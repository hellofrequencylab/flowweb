// The component checks for FW-C-252; run by probes/flows/one-yes.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub that answers each route with fwd's envelope and records every write.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { DraftsInbox } from '../../packages/web/src/flows';
import { PrefsProvider } from '../../packages/web/src/shell/prefs';
import { RouterProvider } from '../../packages/web/src/shell/router';
import { TablePage } from '../../packages/web/src/table/TablePage';

const KEY = 'neighborhood-activation';
const D = `/v1/supervisor/flows/${KEY}/drafts`;
const draft = (id: string, subject: string) => ({
  id,
  fire_id: 'f_1',
  lead_id: `lead:${id}`,
  channel: 'founder_email',
  subject,
  body: `Hi there, ${subject}.`,
  status: 'waiting_for_owner',
  to: `${id}@studio.example`,
  created_at: '2026-12-20T10:00:00Z',
});

let writes: string[] = [];
let sites: unknown[] = [];
function stubFwd() {
  writes = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = String(url).split('?')[0];
    if (method !== 'GET') writes.push(`${method} ${path}`);
    const data: unknown =
      method !== 'GET'
        ? draft('d_one', 'One note')
        : path === D
          ? [draft('d_one', 'One note')]
          : path === '/v1/supervisor'
            ? { flows: [{ key: KEY, name: 'Neighborhood activation', enabled: true }], sender: null }
            : path === '/v1/sites'
              ? sites
              : path === '/v1/decision-cards'
                ? []
                : {};
    return new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sites = [];
});

describe('one way to say yes (FW-C-252)', () => {
  it('a draft offers Change and Skip, and a skip can be undone', async () => {
    stubFwd();
    render(
      <LiveProvider>
        <DraftsInbox flow={KEY} />
      </LiveProvider>,
    );
    const viewer = await screen.findByRole('region', { name: 'Draft viewer' });
    const bar = await within(viewer).findByRole('toolbar', { name: 'Draft actions' });
    expect(within(bar).getByRole('button', { name: /Change/ })).toBeTruthy();
    expect(within(bar).queryByRole('button', { name: 'Reject' })).toBeNull();
    fireEvent.click(within(bar).getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(writes).toContain(`POST ${D}/d_one/reject`));
    const undo = await within(viewer).findByRole('button', { name: 'Undo' });
    expect(viewer.textContent).toMatch(/Skipped/);
    fireEvent.click(undo);
    await waitFor(() => expect(writes).toContain(`POST ${D}/d_one/restore`));
  });

  it('a site change waiting for a yes sits in the Needs you queue and opens Your site', async () => {
    sites = [
      {
        id: 'p_shop',
        name: 'Shop',
        platform: 'shopify',
        live: null,
        playgrounds: [],
        proposals: [
          {
            id: 'pr_1',
            copy_id: 'c',
            content_hash: 'h',
            title: 'Shorter Flex headline',
            note: '',
            proposed_by: 'a',
            created_at: '2026-12-20T10:00:00Z',
            preview_url: null,
            pr_url: null,
            checks: 'passed',
            status: 'open',
            comments: [],
          },
        ],
        releases: [],
      },
    ];
    stubFwd();
    history.replaceState(null, '', '/inbox');
    render(
      <PrefsProvider>
        <RouterProvider>
          <LiveProvider>
            <TablePage />
          </LiveProvider>
        </RouterProvider>
      </PrefsProvider>,
    );
    const queue = await screen.findByRole('list', { name: 'Site changes' });
    const link = within(queue).getByRole('link', { name: /Shorter Flex headline/ });
    expect(link.getAttribute('href')).toBe('/site');
  });
});

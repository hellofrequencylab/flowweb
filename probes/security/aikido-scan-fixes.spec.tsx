// The component checks for FW-C-254; run by probes/security/aikido-scan-fixes.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub that answers the Today route with fwd's envelope, as probes/flows/today.spec.tsx does.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { Today } from '../../packages/web/src/flows';

const KEY = 'neighborhood-activation';
const T = `/v1/flows/${KEY}/today`;

const action = (id: string, open_url: string) => ({
  id: `draft:${id}`,
  kind: 'cold',
  draft_id: id,
  lead_id: `lead:${id}`,
  name: `Host ${id}`,
  niche: 'yoga',
  town: 'Encinitas',
  source_url: null,
  route: 'dm',
  open_url,
  to: null,
  subject: `Hello ${id}`,
  body: `Hi ${id}`,
  words: 2,
  score: 0.5,
  created_at: '2026-12-28T10:00:00Z',
});

const ACTIONS = [
  action('a_script', 'javascript:alert(document.cookie)'),
  action('b_data', 'data:text/html,<script>alert(1)</script>'),
  action('c_upper', 'JaVaScRiPt:alert(1)'),
  action('d_web', 'https://studio9.example/contact'),
  action('e_mail', 'mailto:hello@harbor.example'),
];

let opened: unknown[][] = [];
function stub() {
  opened = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const data = url === T ? { flow: KEY, size: 15, ranked_by: 'age', actions: ACTIONS, skips: {} } : {};
    return new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => undefined } });
  vi.spyOn(window, 'open').mockImplementation((...args: unknown[]) => {
    opened.push(args);
    return null;
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Today action links', () => {
  it('never opens a script or data link, and still opens web and mail links', async () => {
    stub();
    render(
      <LiveProvider>
        <Today flow={KEY} />
      </LiveProvider>,
    );
    const box = await screen.findByRole('listbox', { name: "Today's actions" });
    for (let i = 0; i < ACTIONS.length; i++) {
      await waitFor(() =>
        expect(screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent).toContain(
          ACTIONS[i].name,
        ),
      );
      fireEvent.keyDown(box, { key: 'c' });
      if (i < ACTIONS.length - 1) fireEvent.keyDown(box, { key: 'j' });
    }
    await waitFor(() => expect(opened.length).toBeGreaterThanOrEqual(2));
    const urls = opened.map((o) => String(o[0]));
    expect(urls.filter((u) => /^(javascript|data):/i.test(u))).toEqual([]);
    expect(urls).toContain('https://studio9.example/contact');
    expect(urls).toContain('mailto:hello@harbor.example');
  });
});

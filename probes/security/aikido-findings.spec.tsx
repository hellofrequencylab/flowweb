// The component checks for FW-C-255; run by probes/security/aikido-findings.mjs (not on its own). Tier 0.
// fwd is stood in by a fetch stub that answers the Today route and /v1/security/findings with fwd's envelope.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../../packages/web/src/api/live';
import { Today } from '../../packages/web/src/flows';

const KEY = 'neighborhood-activation';
const T = `/v1/flows/${KEY}/today`;
const F = '/v1/security/findings';

function stub(findings: { status: number; data?: unknown }) {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === F && findings.status !== 200)
      return new Response(JSON.stringify({ error: { code: 'not_configured', message: 'no Aikido key' } }), {
        status: findings.status,
        headers: { 'content-type': 'application/json' },
      });
    const data =
      url === T ? { flow: KEY, size: 15, ranked_by: 'age', actions: [], skips: {} } : url === F ? findings.data : {};
    return new Response(JSON.stringify({ data, as_of: new Date().toISOString(), head_seq: 1 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

const show = () =>
  render(
    <LiveProvider>
      <Today flow={KEY} />
    </LiveProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Today security line', () => {
  it('names how many critical or high Aikido findings are open and links to the Aikido feed', async () => {
    stub({
      status: 200,
      data: {
        open: 7,
        critical: 1,
        high: 2,
        top: [{ id: 101, title: 'Open redirect in sign-in', severity: 'critical', url: 'https://app.aikido.dev/issues/101/detail' }],
        checked_at: '2026-12-28T15:00:00Z',
      },
    });
    show();
    const line = await screen.findByText(/3 urgent security findings?/i);
    expect(line).toBeTruthy();
    const link = screen.getByRole('link', { name: /Aikido/i });
    expect(link.getAttribute('href') ?? '').toMatch(/^https:\/\/app\.aikido\.dev\//);
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('shows no security line when nothing urgent is open, or when Aikido is not set up', async () => {
    stub({ status: 200, data: { open: 4, critical: 0, high: 0, top: [], checked_at: '2026-12-28T15:00:00Z' } });
    show();
    await screen.findByRole('listbox', { name: "Today's actions" }).catch(() => undefined);
    await waitFor(() => expect(screen.queryByText(/urgent security finding/i)).toBeNull());
    cleanup();
    vi.unstubAllGlobals();
    stub({ status: 404 });
    show();
    await waitFor(() => expect(screen.queryByText(/urgent security finding/i)).toBeNull());
    expect(screen.queryByText(/not_configured|no Aikido key/i)).toBeNull();
  });
});

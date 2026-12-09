import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveProvider } from '../src/api/live';
import { OfficePage } from '../src/office/OfficePage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Office before the machine has sent it', () => {
  it('says it is waiting instead of showing an error when the read is not there yet', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'not_found', message: 'Not in the mirror.', details: {} } }),
          {
            status: 404,
            headers: { 'content-type': 'application/json' },
          },
        ),
    );
    render(
      <LiveProvider>
        <OfficePage />
      </LiveProvider>,
    );
    expect(await screen.findByText(/Waiting for/)).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });
});

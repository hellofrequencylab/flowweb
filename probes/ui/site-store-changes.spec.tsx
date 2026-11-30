// Page checks for FW-C-207, run by probes/ui/site-store-changes.mjs. Tier 0.
// StoreChanges({ changes }) from packages/web/src/site/StoreChanges.tsx. `changes` is a site's
// catalog_changes as the machine reports it: null or undefined (no record yet), { error } (the record could
// not be read) or { day, taken_at, compared_with, changes, summary: string[], currency }. With a record it
// shows a heading "Store changes on <day>" and a list named "Store changes" with one item per sentence.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StoreChanges } from '../../packages/web/src/site/StoreChanges';

afterEach(cleanup);

const record = {
  day: '2026-11-30',
  taken_at: '2026-11-30T06:00:00Z',
  compared_with: '2026-11-29',
  changes: [],
  summary: ['Blue mug went from 12.00 to 14.00.', 'Tea towel is new at 9.00.'],
  currency: 'USD',
};

describe('Store changes on the Your site page', () => {
  it('lists one line per change under the day', () => {
    render(<StoreChanges changes={record} />);
    expect(screen.getByRole('heading', { name: 'Store changes on 2026-11-30' })).toBeTruthy();
    const items = within(screen.getByRole('list', { name: 'Store changes' })).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(record.summary);
  });

  it('says so when nothing changed that day', () => {
    render(<StoreChanges changes={{ ...record, summary: [] }} />);
    expect(screen.getByRole('heading', { name: 'Store changes on 2026-11-30' })).toBeTruthy();
    expect(screen.getByText(/No product or price changes/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Store changes' })).toBeNull();
  });

  it('says plainly when the record could not be read', () => {
    render(<StoreChanges changes={{ error: 'ENOENT: /Users/someone/.flowweb/catalog' }} />);
    expect(screen.getByText(/could not be read/)).toBeTruthy();
    expect(screen.queryByText(/ENOENT/)).toBeNull();
  });

  it('shows nothing before the first record', () => {
    const { container } = render(
      <>
        <StoreChanges changes={null} />
        <StoreChanges changes={undefined} />
      </>,
    );
    expect(container.textContent).toBe('');
  });
});

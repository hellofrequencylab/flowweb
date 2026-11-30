// FW-C-207: the store's newest product and price changes, as the Owner's machine recorded them for the day.
// Read-only: the sentences come from the machine's daily record and are shown as text, nothing more.
import type { ClientSite } from '../api/client';

export function StoreChanges({ changes }: { changes: ClientSite['catalog_changes'] }) {
  if (!changes) return null;
  const failed = 'error' in changes;
  const lines = failed ? [] : (changes.summary ?? []).filter((s) => typeof s === 'string' && s.trim());
  return (
    <div className="panel stack">
      <h3>{failed ? 'Store changes' : `Store changes on ${changes.day}`}</h3>
      {failed ? (
        <p className="small muted">
          The record of product and price changes could not be read. Your site is not affected.
        </p>
      ) : lines.length === 0 ? (
        <p className="small muted">No product or price changes that day.</p>
      ) : (
        <>
          <p className="small muted">
            {changes.compared_with
              ? `What changed in the store since ${changes.compared_with}.`
              : 'What changed in the store since the last record.'}
          </p>
          <ul className="item-list" aria-label="Store changes">
            {lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: sentences from one record, never reordered
              <li key={i} className="item">
                {line}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

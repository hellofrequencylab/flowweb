// FW-C-252: every flow's page has the same four parts, base flow and copies alike: Now (what it is doing),
// Drafts (what waits for a yes), Results (what it moved and learned) and Tune (who it looks for, how it
// writes, its hunts and admin). This row jumps between them; each page marks where each part starts.

export const FLOW_PARTS = [
  ['flow-now', 'Now'],
  ['flow-drafts', 'Drafts'],
  ['flow-results', 'Results'],
  ['flow-tune', 'Tune'],
] as const;

export type FlowPart = (typeof FLOW_PARTS)[number][0];

export function FlowParts() {
  return (
    <nav className="settings-jump flow-parts" aria-label="This flow">
      {FLOW_PARTS.map(([id, label]) => (
        <a key={id} href={`#${id}`} className="nav-pill">
          {label}
        </a>
      ))}
    </nav>
  );
}

/** Where one part starts on a flow's page. */
export function PartMark({ id }: { id: FlowPart }) {
  return <span id={id} className="flow-part-mark" aria-hidden="true" />;
}

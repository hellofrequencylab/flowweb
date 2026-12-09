// FW-C-223: pieces the Office floor and an opened department share.
import type { CSSProperties } from 'react';
import type { OfficeDepartment, OfficeDepartmentKey, OfficeItem, OfficeMember } from '../api/types';

export type Room = OfficeDepartmentKey | 'staff' | 'building';

export const busy = (i: OfficeItem) => i.status === 'running' || i.status === 'checking';
export const open = (i: OfficeItem) => i.status !== 'off' && i.status !== 'done';

/** Which desk an item sits at: its owner's, else the department lead's. */
export function seatOf(d: OfficeDepartment, i: OfficeItem): string | null {
  return i.owner && d.members.some((m) => m.id === i.owner) ? i.owner : (d.lead?.id ?? null);
}

export type SeatState = 'working' | 'waiting' | 'idle' | 'off';

export function Station({
  label,
  state,
  marks = 0,
  kind,
  hue,
  onClick,
}: {
  label: string;
  state: SeatState;
  marks?: number;
  kind: 'ceo' | 'exec' | 'manager' | 'person' | 'staff';
  hue?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="st-marks" aria-hidden="true" style={{ '--m': Math.min(5, marks) } as CSSProperties} />
      <span className="st-desk" aria-hidden="true">
        <i className="st-screen" />
      </span>
      <span className={`st-fig k-${kind}`} aria-hidden="true" />
    </>
  );
  const cls = `station s-${state}${hue ? ` hue-${hue}` : ''}`;
  const name = `${label}: ${state === 'off' ? 'not hired' : state}${marks ? `, ${marks} open` : ''}`;
  return onClick ? (
    <button type="button" className={cls} aria-label={name} title={name} onClick={onClick}>
      {body}
    </button>
  ) : (
    <span className={cls} role="img" aria-label={name} title={name}>
      {body}
    </span>
  );
}

export function seatState(d: OfficeDepartment, m: OfficeMember): SeatState {
  if (!m.enabled) return 'off';
  const mine = d.items.filter((i) => seatOf(d, i) === m.id);
  if (mine.some(busy)) return 'working';
  if (mine.some((i) => i.status === 'waiting')) return 'waiting';
  return 'idle';
}

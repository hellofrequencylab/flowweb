// FW-C-223: pieces the Office floor and an opened department share.
import type { CSSProperties } from 'react';
import type {
  OfficeApp,
  OfficeBuilding,
  OfficeDepartment,
  OfficeDepartmentKey,
  OfficeHolder,
  OfficeItem,
  OfficeMember,
} from '../api/types';

export type Room = OfficeDepartmentKey | 'staff' | 'building' | 'leadership';

export const busy = (i: OfficeItem) => i.status === 'running' || i.status === 'checking';
export const open = (i: OfficeItem) => i.status !== 'off' && i.status !== 'done';

/** Which desk an item sits at: its owner's, else the department lead's. */
export function seatOf(d: OfficeDepartment, i: OfficeItem): string | null {
  return i.owner && d.members.some((m) => m.id === i.owner) ? i.owner : (d.lead?.id ?? null);
}

/** FW-C-229: Leadership as a room: the CEO and the managers who report straight to them, and the CEO's to-dos. */
export function leadershipOf(b: OfficeBuilding): OfficeDepartment {
  const items = b.ceo_items ?? [];
  return {
    key: 'leadership' as OfficeDepartmentKey,
    label: 'Leadership',
    lead: b.ceo,
    hired: true,
    members: [b.ceo, ...b.leadership],
    items,
    working: 0,
    waiting: 0,
    done_today: items.reduce((n, i) => n + (i.done_today ?? 0), 0),
  };
}

/** FW-C-230: Shared Staff as a room: the seats the Owner added there, and the to-dos they hold. */
export function staffOf(b: OfficeBuilding): OfficeDepartment {
  const items = b.staff_items ?? [];
  return {
    key: 'staff' as OfficeDepartmentKey,
    label: 'Shared staff',
    lead: null,
    hired: true,
    members: b.staff ?? [],
    items,
    working: 0,
    waiting: 0,
    done_today: items.reduce((n, i) => n + (i.done_today ?? 0), 0),
  };
}

/** Every seat's room, for pickers: Leadership, each department, then Shared Staff. */
export const roomsOf = (b: OfficeBuilding) => [leadershipOf(b), ...b.departments, staffOf(b)];

/** FW-C-230: the apps a seat's work can go to, by the name the Apps page shows. */
export const APP_WORD: Record<OfficeApp, string> = { 'writers-block': "Writer's Block" };

export const HOLDER_WORD: Record<OfficeHolder, string> = {
  agent: 'AI',
  person: 'In person',
  remote: 'Remote',
  firm: 'Firm',
};

export type SeatState = 'working' | 'waiting' | 'idle' | 'off';

export function Station({
  label,
  state,
  marks = 0,
  kind,
  hue,
  holder = 'agent',
  onClick,
}: {
  label: string;
  state: SeatState;
  marks?: number;
  kind: 'ceo' | 'exec' | 'manager' | 'person' | 'staff';
  hue?: string;
  holder?: OfficeHolder;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="st-marks" aria-hidden="true" style={{ '--m': Math.min(5, marks) } as CSSProperties} />
      <span className="st-desk" aria-hidden="true">
        <i className="st-screen" />
      </span>
      <span className={`st-fig k-${kind} h-${holder}`} aria-hidden="true" />
    </>
  );
  const cls = `station s-${state}${hue ? ` hue-${hue}` : ''}`;
  const who = holder === 'agent' ? '' : `, ${HOLDER_WORD[holder].toLowerCase()}`;
  const name = `${label}${who}: ${state === 'off' ? 'not hired' : state}${marks ? `, ${marks} open` : ''}`;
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

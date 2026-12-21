// FW-C-225: the same work as the Office floor, shown as a master list, a board by state, a week of
// schedules and the people who hold it. Every view reads the one GET /v1/office answer; tapping anything
// opens its department with it selected. Items are flows and runs: fwd has no task table, so the
// calendar shows each flow's schedule and puts the rest under "No time set".
import type { CSSProperties } from 'react';
import type { OfficeBuilding, OfficeDepartment, OfficeItem } from '../api/types';
import { AddTodo } from './AddTodo';
import { busy, HOLDER_WORD, open, type Room, roomsOf, seatOf } from './parts';

export type View = 'office' | 'list' | 'board' | 'calendar' | 'people' | 'team';
/** FW-C-253: three places in the Office. To-dos is one place shown four ways. */
export type Place = 'office' | 'todos' | 'team';
export const PLACES: { key: Place; label: string }[] = [
  { key: 'office', label: 'Office' },
  { key: 'todos', label: 'To-dos' },
  { key: 'team', label: 'Team' },
];
export const TODO_SHAPES: { key: View; label: string }[] = [
  { key: 'list', label: 'List' },
  { key: 'board', label: 'Board' },
  { key: 'calendar', label: 'Calendar' },
  { key: 'people', label: 'People' },
];
/** Every view, in the order the old switch showed them. */
export const VIEWS: { key: View; label: string }[] = [
  { key: 'office', label: 'Office' },
  ...TODO_SHAPES,
  { key: 'team', label: 'Team' },
];
export const placeOf = (v: View): Place => (v === 'office' || v === 'team' ? v : 'todos');

/** FW-C-227: the view in the address (?view=), and /team opens the Team view. An old ?view=projects opens the floor. */
export function viewFromUrl(): View {
  if (typeof window === 'undefined') return 'office';
  if (window.location.pathname.replace(/\/+$/, '') === '/team') return 'team';
  const v = new URLSearchParams(window.location.search).get('view');
  if (v === 'todos') return 'list';
  return VIEWS.some((x) => x.key === v) ? (v as View) : 'office';
}

/** The address stays /office whatever the view (a reload opens the floor). */
export function writeView(_v: View) {
  if (typeof window === 'undefined') return;
  window.history.replaceState(window.history.state, '', '/office');
}
export type Pick = (dept: Room, item: string | null, seat: string | null) => void;

type Row = { i: OfficeItem; d: OfficeDepartment; owner: string };
const rowsOf = (b: OfficeBuilding): Row[] =>
  roomsOf(b).flatMap((d) =>
    d.items.map((i) => ({
      i,
      d,
      owner: d.members.find((m) => m.id === seatOf(d, i))?.name ?? 'No owner yet',
    })),
  );
const GROUPS: { title: string; has: (i: OfficeItem) => boolean; mark: string }[] = [
  { title: 'Waiting on you', has: (i) => i.status === 'waiting', mark: 'waiting' },
  { title: 'In progress', has: busy, mark: 'running' },
  { title: 'Up next', has: (i) => i.status === 'next', mark: 'next' },
  { title: 'Held', has: (i) => i.status === 'held', mark: 'held' },
  { title: 'Off', has: (i) => i.status === 'off', mark: 'off' },
  { title: 'Done today', has: (i) => i.done_today > 0, mark: 'done' },
];
const DIAL: Record<string, string> = { draft: 'Draft', copilot: 'Copilot', autopilot: 'Autopilot' };
const whenOf = (i: OfficeItem) =>
  i.due
    ? `Due ${i.due}`
    : i.schedule?.time
      ? `${i.schedule.time}${i.schedule.days === 'weekdays' ? ' weekdays' : ' daily'}`
      : 'No time set';

function Card({ r, pick, mark, note }: { r: Row; pick: Pick; mark: string; note?: string }) {
  return (
    <button type="button" className={`dept-card hue-${r.d.key}`} onClick={() => pick(r.d.key, r.i.id, null)}>
      <i className={`mark m-${mark}`} aria-hidden="true" />
      <span>
        <strong>{r.i.name}</strong>
        <small>
          {note ? `${note} · ` : ''}
          {r.owner} · {r.d.label}
        </small>
      </span>
    </button>
  );
}

export function ListView({ b, pick, onChanged }: { b: OfficeBuilding; pick: Pick; onChanged?: () => void }) {
  const rows = rowsOf(b);
  return (
    <section className="office-list" aria-label="All work">
      {onChanged && <AddTodo b={b} onChanged={onChanged} variant="list" />}
      {GROUPS.map((g) => {
        const list = rows.filter((r) => g.has(r.i));
        if (!list.length) return null;
        return (
          <div key={g.title} className="list-group">
            <h3>
              {g.title} <span>{list.length}</span>
            </h3>
            {list.map((r) => (
              <button
                key={`${g.title}-${r.i.id}`}
                type="button"
                className={`list-row hue-${r.d.key}`}
                onClick={() => pick(r.d.key, r.i.id, null)}
              >
                <i className={`mark m-${g.mark}`} aria-hidden="true" />
                <strong>{r.i.name}</strong>
                <span className="list-dept">{r.d.label}</span>
                <span>{r.owner}</span>
                <span className="list-when">
                  {g.mark === 'done' ? `${r.i.done_today} done today` : whenOf(r.i)}
                </span>
                <span>{r.i.kind === 'task' ? 'To-do' : r.i.dial ? DIAL[r.i.dial] : 'Run'}</span>
              </button>
            ))}
          </div>
        );
      })}
      {rows.length === 0 && <p className="dept-empty">No work on this team yet.</p>}
    </section>
  );
}

export function BoardView({ b, pick }: { b: OfficeBuilding; pick: Pick }) {
  const rows = rowsOf(b);
  const cols = [GROUPS[2], GROUPS[1], GROUPS[0], GROUPS[5]] as typeof GROUPS;
  return (
    <section className="dept-cols office-board" aria-label="Board">
      {cols.map((c) => {
        const list = rows.filter((r) => c.has(r.i) || (c.mark === 'next' && r.i.status === 'held'));
        return (
          <div key={c.title} className={`dept-col${c.mark === 'waiting' && list.length ? ' lit' : ''}`}>
            <div className="dept-col-h">
              <strong>{c.title}</strong> <span>{list.length}</span>
            </div>
            {list.length === 0 && <p className="dept-empty">Nothing here.</p>}
            {list.map((r) => (
              <Card key={r.i.id} r={r} pick={pick} mark={c.mark === 'next' ? r.i.status : c.mark} />
            ))}
          </div>
        );
      })}
    </section>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function CalendarView({ b, pick, now = new Date() }: { b: OfficeBuilding; pick: Pick; now?: Date }) {
  const rows = rowsOf(b).filter((r) => open(r.i));
  const today = (now.getDay() + 6) % 7;
  const timed = rows
    .filter((r) => r.i.schedule?.time)
    .sort((x, y) => (x.i.schedule?.time ?? '').localeCompare(y.i.schedule?.time ?? ''));
  // FW-C-228: to-dos with a due day this week sit on that day; the rest wait below.
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - today);
  const dayOf = (n: number) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const week = DAYS.map((_, n) => dayOf(n));
  const loose = rows.filter((r) => !r.i.schedule?.time && !(r.i.due && week.includes(r.i.due)));
  return (
    <section className="office-cal" aria-label="This week">
      <div className="cal-week">
        {DAYS.map((day, n) => (
          <div key={day} className={`cal-day${n === today ? ' is-today' : ''}`}>
            <h3>
              {day}
              {n === today && <span className="visually-hidden"> (today)</span>}
            </h3>
            {timed
              .filter((r) => r.i.schedule?.days !== 'weekdays' || n < 5)
              .map((r) => (
                <Card key={r.i.id} r={r} pick={pick} mark={r.i.status} note={r.i.schedule?.time ?? ''} />
              ))}
            {rows
              .filter((r) => r.i.due === week[n])
              .map((r) => (
                <Card key={r.i.id} r={r} pick={pick} mark={r.i.status} note="Due" />
              ))}
          </div>
        ))}
      </div>
      <h3 className="dept-h">No time set</h3>
      <div className="cal-loose">
        {loose.map((r) => (
          <Card
            key={r.i.id}
            r={r}
            pick={pick}
            mark={r.i.status}
            note={r.i.due ? `Due ${r.i.due}` : undefined}
          />
        ))}
        {loose.length === 0 && <p className="dept-empty">Everything open has a time.</p>}
      </div>
    </section>
  );
}

export function PeopleView({ b, pick }: { b: OfficeBuilding; pick: Pick }) {
  const seats = roomsOf(b)
    .filter((d) => d.hired)
    .flatMap((d) => d.members.filter((m) => m.enabled).map((m) => ({ d, m })));
  return (
    <section className="office-people" aria-label="People">
      {seats.map(({ d, m }) => {
        const mine = d.items.filter((i) => open(i) && seatOf(d, i) === m.id);
        const waiting = mine.some((i) => i.status === 'waiting');
        return (
          <button
            key={`${d.key}-${m.id}`}
            type="button"
            className={`person-card hue-${d.key}${waiting ? ' waiting' : ''}`}
            onClick={() => pick(d.key, null, m.id)}
          >
            <span className="person-top">
              <i
                className={`st-fig${m.level === 'exec' ? ' k-exec' : m.level === 'ceo' ? ' k-ceo' : ''} h-${m.holder ?? 'agent'}`}
                aria-hidden="true"
              />
              <span>
                <strong>{m.name}</strong>
                <small>
                  {m.title} · {d.label} · {HOLDER_WORD[m.holder ?? 'agent']}
                </small>
              </span>
              <b>{mine.length}</b>
            </span>
            <span
              className="st-marks"
              aria-hidden="true"
              style={{ '--m': Math.min(5, mine.length) } as CSSProperties}
            />
            <small>
              {mine
                .slice(0, 2)
                .map((i) => i.name)
                .join(', ') || 'Nothing open'}
            </small>
          </button>
        );
      })}
    </section>
  );
}

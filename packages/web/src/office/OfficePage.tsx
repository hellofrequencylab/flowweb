// FW-C-223: the Office, a top-down floor of the Owner's business. Each department is an office off a shared
// hall; agents sit at desks and a short line shows work coming In, being checked, waiting on the Owner and
// going Out. Every number is GET /v1/office: nothing moves unless a real cycle or run is live, a room that is
// not hired is dark, and saffron only ever means "waiting on you". Design: Claude Design handoff
// design_handoff_flowweb_office (2026-12-09).
import { type CSSProperties, useEffect, useState } from 'react';
import { ApiError, api } from '../api/client';
import { useResource } from '../api/resource';
import type { Office, OfficeBuilding, OfficeDepartment } from '../api/types';
import { HOSTED } from '../hosted/auth';
import { TeamPage } from '../team/TeamPage';
import { Button } from '../ui-kit/Button';
import { ResourceView } from '../ui-kit/honest';
import { clock } from '../ui-kit/time';
import { AddTodo } from './AddTodo';
import { CeoBar } from './CeoBar';
import { Department } from './Department';
import { HireFlow, type HireTarget } from './Hire';
import { busy, open, type Room, Station, seatOf, seatState, staffOf } from './parts';
import {
  BoardView,
  CalendarView,
  ListView,
  PeopleView,
  type Pick,
  PLACES,
  placeOf,
  TODO_SHAPES,
  type View,
  viewFromUrl,
  writeView,
} from './Views';
import './office.css';

const SUBTITLE: Record<View, string> = {
  office:
    'Work comes in on the left, crosses the desks, is checked, and goes out on the right. Anything moving is live work.',
  list: 'Every piece of work in the business, by what it needs.',
  board: 'The same work across every department, by state.',
  calendar: 'This week: each flow’s schedule and the to-dos due.',
  people: 'Every seat that is hired, and what it holds.',
  team: 'Your agents, from the CEO down: names, voices, who reports to whom, and what each one owns.',
};

/** The floor plan: top row doors face down onto the hall, bottom row doors face up. */
const TOP: Room[] = ['marketing', 'sales', 'operations', 'customers'];
const BOTTOM: Room[] = ['finance', 'staff', 'build', 'building'];

export function OfficePage() {
  const res = useResource('office', () => api.office(), ['runs', 'status', 'cards']);
  const [team, setTeam] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [seat, setSeat] = useState<string | null>(null);
  const [item, setItem] = useState<string | null>(null);
  const [view, setViewState] = useState<View>(viewFromUrl);
  const [editing, setEditing] = useState(false);
  const [editMsg, setEditMsg] = useState('');
  // FW-C-243: the hire flow: undefined is closed, null starts by picking the seat.
  const [hire, setHire] = useState<HireTarget | null | undefined>(undefined);
  const setView = (v: View) => {
    setViewState(v);
    writeView(v);
  };
  // /team is the Office's Team view now: the address becomes /office.
  useEffect(() => {
    if (window.location.pathname.replace(/\/+$/, '') === '/team') writeView('team');
  }, []);
  const pick: Pick = (r, i, s) => {
    setRoom(r);
    setItem(i);
    setSeat(s);
  };
  // The page can ship before the Owner's Mac has the matching fwd and relay: then the mirror has no /office yet.
  if (!res.data && res.error instanceof ApiError && res.error.code === 'not_found') return <WaitingForMac />;
  return (
    <div className="office">
      <ResourceView res={res} what="the office">
        {(o) => {
          // FW-C-238: once a business has its own office, the Office shows business offices only (the Owner's
          // own main team stays in fwd and keeps running; it is just not a floor here).
          const shown = o.buildings.some((x) => x.brand) ? o.buildings.filter((x) => x.brand) : o.buildings;
          const b = shown.find((x) => x.team === team) ?? shown[0];
          if (!b) return <p className="lede">No business yet. The office opens when your first team does.</p>;
          return (
            <>
              <Header o={o} b={b} />
              <div className="office-title">
                <h1>{b.label}</h1>
                <p>
                  {room ? 'One department: its people, its work, and what you can change.' : SUBTITLE[view]}
                </p>
                {shown.length > 1 && !room && view !== 'team' && (
                  <label className="office-switch">
                    Business
                    <select value={b.team} onChange={(e) => setTeam(e.target.value)}>
                      {shown.map((x) => (
                        <option key={x.team} value={x.team}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!room && (
                  <fieldset className="segmented office-views" aria-label="View">
                    {PLACES.map((p) => (
                      <label key={p.key}>
                        <input
                          type="radio"
                          name="office-view"
                          checked={placeOf(view) === p.key}
                          onChange={() => setView(p.key === 'todos' ? 'list' : p.key)}
                        />
                        <span>{p.label}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {!room && placeOf(view) === 'todos' && (
                  <fieldset className="segmented office-shapes" aria-label="Show to-dos as">
                    {TODO_SHAPES.map((v) => (
                      <label key={v.key}>
                        <input
                          type="radio"
                          name="office-shape"
                          checked={view === v.key}
                          onChange={() => setView(v.key)}
                        />
                        <span>{v.label}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {!room && view === 'office' && (
                  <Button variant="primary" onClick={() => setHire(null)}>
                    New hire
                  </Button>
                )}
                {!room && view === 'office' && (
                  <Button variant={editing ? 'primary' : 'quiet'} onClick={() => setEditing(!editing)}>
                    {editing ? 'Done editing' : 'Edit office'}
                  </Button>
                )}
                {editMsg && !room && view === 'office' && (
                  <span className="office-edit-msg" role="status">
                    {editMsg}
                  </span>
                )}
              </div>
              {room ? (
                <Department
                  o={o}
                  b={b}
                  room={room}
                  seat={seat}
                  initialItem={item}
                  onSeat={setSeat}
                  onCraft={(m) => setHire({ member: m })}
                  onBack={() => {
                    setRoom(null);
                    setSeat(null);
                    setItem(null);
                  }}
                  onChanged={res.reload}
                />
              ) : view === 'list' ? (
                <ListView b={b} pick={pick} onChanged={res.reload} />
              ) : view === 'board' ? (
                <BoardView b={b} pick={pick} />
              ) : view === 'calendar' ? (
                <CalendarView b={b} pick={pick} />
              ) : view === 'people' ? (
                <PeopleView b={b} pick={pick} />
              ) : view === 'team' ? (
                <section className="office-embed" aria-label="Team">
                  <TeamPage embedded />
                </section>
              ) : (
                <Floor
                  o={o}
                  b={b}
                  onOpen={(r, s = null) => pick(r, null, s)}
                  onChanged={res.reload}
                  onHire={
                    editing
                      ? async (role) => {
                          setEditMsg('Saving…');
                          try {
                            await api.setTeamMember(b.team, role, { enabled: true }, () =>
                              setEditMsg('Queued for your FlowWeb daemon.'),
                            );
                            setEditMsg(`Saved ${clock(new Date().toISOString())}.`);
                            res.reload();
                          } catch (e) {
                            setEditMsg(e instanceof Error ? e.message : String(e));
                          }
                        }
                      : undefined
                  }
                />
              )}
              {hire !== undefined && (
                <HireFlow
                  key={hire?.member?.id ?? 'pick'}
                  b={b}
                  target={hire}
                  onClose={() => setHire(undefined)}
                  onDone={() => {
                    setHire(undefined);
                    res.reload();
                  }}
                />
              )}
            </>
          );
        }}
      </ResourceView>
    </div>
  );
}

/** Not an error: the read exists, the machine running FlowWeb has not sent it yet. */
export function WaitingForMac() {
  return (
    <div className="office">
      <div className="callout callout-row" role="status">
        <p>
          <strong>Waiting for {HOSTED ? 'your Mac' : 'fwd'}.</strong>{' '}
          {HOSTED
            ? 'The office appears once FlowWeb on your Mac has the latest update and the relay has copied it here. Pull the latest code, then restart fwd and the relay.'
            : 'This fwd is older than this page. Pull the latest code and restart fwd.'}
        </p>
      </div>
    </div>
  );
}

function Header({ o, b }: { o: Office; b: OfficeBuilding }) {
  const done = b.done_today;
  return (
    <header className="office-head">
      <div className="office-count" aria-live="polite">
        <span className="office-big">{b.working_now}</span>
        <span>
          <strong>working now</strong>
          <small>
            {o.seats.used} of {o.seats.max} run seats in use
          </small>
        </span>
      </div>
      <span className="chip tone-verified">{done} done today</span>
      {o.waiting_on_you > 0 && (
        <a className="chip tone-waiting" href="/inbox">
          Waiting on you: {o.waiting_on_you}
        </a>
      )}
      <span className="office-asof">as of {clock(o.data_as_of)}</span>
    </header>
  );
}

function Floor({
  o,
  b,
  onOpen,
  onChanged,
  onHire,
}: {
  o: Office;
  b: OfficeBuilding;
  onOpen?: (r: Room, seat?: string | null) => void;
  onChanged?: () => void;
  /** FW-C-229: Edit office mode: hire the chief of an office that is not hired yet. */
  onHire?: (role: string) => void;
}) {
  const dept = (k: Room) => (k === 'staff' ? staffOf(b) : b.departments.find((d) => d.key === k));
  const working = b.departments.filter((d) => d.working > 0);
  return (
    <section
      className={`office-stage${o.kill_switch ? ' is-stopped' : ''}`}
      aria-label={`${b.label} office floor`}
    >
      <Leadership o={o} b={b} onChanged={onChanged} onOpen={onOpen && (() => onOpen('leadership'))} />
      <div className="office-row">
        {TOP.map((k) => (
          <Office1 key={k} room={k} d={dept(k)} o={o} onOpen={onOpen} onHire={onHire} door="down" />
        ))}
      </div>
      <div className="office-hall" aria-hidden="true">
        {working.slice(0, 4).map((d, n) => (
          <span key={d.key} className={`office-walker hue-${d.key}`} style={{ '--n': n } as CSSProperties} />
        ))}
      </div>
      <div className="office-row">
        {BOTTOM.map((k) => (
          <Office1 key={k} room={k} d={dept(k)} o={o} onOpen={onOpen} onHire={onHire} door="up" />
        ))}
      </div>
      {o.kill_switch && (
        <div className="office-shutter" role="status">
          Stopped. Nothing runs until you start it again.
        </div>
      )}
      {o.paused && !o.kill_switch && (
        <div className="office-paused">Paused. Running work finishes; nothing new starts.</div>
      )}
    </section>
  );
}

function Leadership({
  o,
  b,
  onChanged,
  onOpen,
}: {
  o: Office;
  b: OfficeBuilding;
  onChanged?: () => void;
  onOpen?: () => void;
}) {
  const withCeo = (b.ceo_items ?? []).filter(open).length;
  const waiting = o.waiting_on_you;
  return (
    <div className={`office-lead${waiting > 0 ? ' is-waiting' : ''}`}>
      <div className="office-name hue-ceo">Leadership</div>
      <div className="office-sub">{waiting > 0 ? `${waiting} waiting on you` : 'Nothing waiting on you'}</div>
      <div className="office-desks">
        <Station
          label="You"
          marks={Math.min(5, waiting)}
          state={waiting > 0 ? 'waiting' : 'idle'}
          kind="person"
        />
        <Station
          label={b.ceo.name}
          state="idle"
          kind="ceo"
          holder={b.ceo.holder}
          marks={Math.min(5, (b.ceo_items ?? []).filter(open).length)}
        />
        {b.leadership.map((m) => (
          <Station
            key={m.id}
            label={m.name}
            state={m.enabled ? 'idle' : 'off'}
            kind="manager"
            holder={m.holder}
          />
        ))}
      </div>
      <div className="office-lead-actions">
        {waiting > 0 && (
          <a className="office-lead-link" href="/inbox">
            Open what waits on you
          </a>
        )}
        {onOpen && (
          <button type="button" className="office-lead-open" onClick={onOpen}>
            {withCeo ? `${withCeo} with ${b.ceo.name}` : `Open Leadership`}
          </button>
        )}
      </div>
      {onChanged && <AddTodo b={b} onChanged={onChanged} variant="direction" />}
      {onChanged && <CeoBar b={b} onChanged={onChanged} />}
    </div>
  );
}

function Office1({
  room,
  d,
  o,
  onOpen,
  onHire,
  door,
}: {
  room: Room;
  d: OfficeDepartment | undefined;
  o: Office;
  onOpen?: (r: Room, seat?: string | null) => void;
  onHire?: (role: string) => void;
  door: 'up' | 'down';
}) {
  if (room === 'staff' || room === 'building') {
    // FW-C-230: seats the Owner added to Shared Staff sit first, then the built-in helpers.
    const seats = room === 'staff' ? (d?.members ?? []) : [];
    const people = room === 'staff' ? o.pool : o.building;
    const label = room === 'staff' ? 'Shared staff' : 'The building';
    const marked = (id: string) => (d?.items ?? []).filter((i) => open(i) && seatOf(d!, i) === id).length;
    return (
      <section
        className={`office-room r-idle door-${door}`}
        aria-label={onOpen ? undefined : `${label}: ${people.length}`}
      >
        <Hit label={`${label}: ${people.length}`} onClick={onOpen && (() => onOpen(room))} />
        <div className="office-name hue-staff">{label}</div>
        <div className="office-sub">{room === 'staff' ? 'Helps every office' : 'Code, not agents'}</div>
        <div className={room === 'staff' ? 'office-desks wrap' : 'office-fixtures'}>
          {room === 'staff'
            ? [
                ...seats.map((m) => (
                  <Station
                    key={m.id}
                    label={m.name}
                    state={m.enabled ? 'idle' : 'off'}
                    marks={marked(m.id)}
                    kind="staff"
                    holder={m.holder}
                    onClick={onOpen && (() => onOpen('staff', m.id))}
                  />
                )),
                ...people.map((p) => <Station key={p.id} label={p.name} state="idle" kind="staff" />),
              ]
            : people.map((p) => (
                <span key={p.id} className="fixture">
                  <i aria-hidden="true" />
                  {p.name}
                </span>
              ))}
        </div>
      </section>
    );
  }
  if (!d) return null;
  const live = d.items.filter(busy);
  const state = d.working > 0 ? 'r-live' : d.hired ? 'r-idle' : 'r-off';
  const line = d.working > 0 ? `${d.working} working` : d.hired ? 'Idle' : 'Not hired';
  const next = d.items.filter((i) => i.status === 'next').length;
  const checking = d.items.reduce((n, i) => n + i.checking, 0);
  const openN = d.items.filter(open).length;
  const name = `${d.label}: ${line}${d.waiting ? `, ${d.waiting} waiting on you` : ''}. ${openN} open.`;
  return (
    <section
      className={`office-room ${state} door-${door} hue-${d.key}`}
      style={{ '--live': live.length } as CSSProperties}
      aria-label={onOpen ? undefined : name}
    >
      <Hit label={name} onClick={onOpen && (() => onOpen(d.key))} />
      <div className="office-name">{d.label}</div>
      <div className="office-sub">{line}</div>
      {onHire && !d.hired && d.lead && (
        <Button className="office-hire" variant="primary" onClick={() => d.lead && onHire(d.lead.id)}>
          Hire {d.lead.title}
        </Button>
      )}
      <div className="office-desks">
        {d.members.map((m) => (
          <Station
            key={m.id}
            label={m.name}
            hue={d.key}
            kind={m.level === 'exec' ? 'exec' : 'manager'}
            holder={m.holder}
            state={seatState(d, m)}
            marks={d.items.filter((i) => open(i) && seatOf(d, i) === m.id).length}
            onClick={onOpen && (() => onOpen(d.key, m.id))}
          />
        ))}
      </div>
      {d.hired && (
        <div className="office-line" aria-hidden="true">
          <span className="tray in">
            <b>{next}</b>In
          </span>
          <span className="track">
            {live.map((i, n) => (
              <i
                key={i.id}
                className={i.status === 'checking' ? 'tok chk' : 'tok'}
                style={{ '--n': n } as CSSProperties}
              />
            ))}
            <span className={`check${checking ? ' on' : ''}`}>Check</span>
            {d.waiting > 0 && (
              <span className="you">
                <b>{d.waiting}</b>You
              </span>
            )}
          </span>
          <span className="tray out">
            <b key={d.done_today}>{d.done_today}</b>Out
          </span>
        </div>
      )}
    </section>
  );
}

/** The whole room is one button once a department can open. */
function Hit({ label, onClick }: { label: string; onClick?: () => void }) {
  if (!onClick) return null;
  return <button type="button" className="office-hit" aria-label={label} onClick={onClick} />;
}

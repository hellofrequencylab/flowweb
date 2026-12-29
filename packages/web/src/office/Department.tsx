// FW-C-223: one opened department of the Office: its people, its work in four columns, and the controls
// the Owner already has (mode, owner, run now, on/off, hire), each through an existing fwd write.
import { useState } from 'react';
import { api } from '../api/client';
import type {
  Office,
  OfficeApp,
  OfficeBuilding,
  OfficeDepartment,
  OfficeHolder,
  OfficeItem,
  OfficeJob,
  OfficeMember,
  SupervisorDial,
} from '../api/types';
import { HOSTED } from '../hosted/auth';
import { Button } from '../ui-kit/Button';
import { clock } from '../ui-kit/time';
import { PersonaCard } from './PersonaCard';
import {
  APP_WORD,
  busy,
  HOLDER_WORD,
  leadershipOf,
  open,
  type Room,
  roomsOf,
  Station,
  seatOf,
  seatState,
  staffOf,
} from './parts';
import { saveToWritersBlock } from './writersBlock';

const COLUMNS: { key: string; title: string; note: string; has: (i: OfficeItem) => boolean }[] = [
  {
    key: 'next',
    title: 'Up next',
    note: 'Due, held or off',
    has: (i) => ['next', 'held', 'off'].includes(i.status),
  },
  { key: 'busy', title: 'In progress', note: 'Running or being checked', has: busy },
  {
    key: 'waiting',
    title: 'Waiting on you',
    note: 'Drafts or questions',
    has: (i) => i.status === 'waiting',
  },
  { key: 'done', title: 'Done today', note: 'Finished cycles', has: (i) => i.done_today > 0 },
];
const DIALS: { stop: SupervisorDial; label: string; note: string }[] = [
  { stop: 'draft', label: 'Draft', note: 'Writes drafts; you send.' },
  { stop: 'copilot', label: 'Copilot', note: 'Does the safe steps; asks before anything goes out.' },
  { stop: 'autopilot', label: 'Autopilot', note: 'Runs inside the caps you confirmed.' },
];
const WORD: Record<OfficeItem['status'], string> = {
  running: 'In progress',
  checking: 'Being checked',
  waiting: 'Waiting on you',
  next: 'Up next',
  held: 'Held',
  off: 'Off',
  done: 'Done',
};

export function Department({
  o,
  b,
  room,
  seat,
  initialItem = null,
  onSeat,
  onBack,
  onChanged,
  onCraft,
}: {
  o: Office;
  b: OfficeBuilding;
  room: Room;
  seat: string | null;
  initialItem?: string | null;
  onSeat: (id: string | null) => void;
  onBack: () => void;
  onChanged: () => void;
  /** FW-C-243: open the hire flow for this seat (hire with an interview, onboard, or re-craft). */
  onCraft?: (m: OfficeMember) => void;
}) {
  const [item, setItem] = useState<string | null>(initialItem);
  const [msg, setMsg] = useState('');
  const [busyNow, setBusy] = useState(false);
  async function act(fn: (queued: () => void) => Promise<unknown>) {
    if (busyNow) return;
    setBusy(true);
    setMsg('Saving…');
    try {
      await fn(() => setMsg('Queued for your FlowWeb daemon.'));
      setMsg(`Saved ${clock(new Date().toISOString())}.`);
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const back = (
    <Button variant="quiet" onClick={onBack}>
      Whole floor
    </Button>
  );
  if (room === 'building') {
    return (
      <section className="office-dept">
        <div className="dept-main">
          {back}
          <h2>The building</h2>
          <p className="lede">
            Code, not agents: it keeps time, holds the gates, moves stuck work up and keeps the receipts.
            Nothing here is a seat.
          </p>
          <ul className="dept-people">
            {o.building.map((p) => (
              <li key={p.id}>
                <strong>{p.name}</strong> <span>{p.title}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>
    );
  }
  const d =
    room === 'leadership'
      ? leadershipOf(b)
      : room === 'staff'
        ? staffOf(b)
        : (b.departments.find((x) => x.key === room) as OfficeDepartment);
  const picked = d.items.find((i) => i.id === item) ?? null;
  const person = picked ? null : (d.members.find((m) => m.id === seat) ?? null);
  const shown = seat && !picked ? d.items.filter((i) => seatOf(d, i) === seat) : d.items;
  return (
    <section className={`office-dept hue-${d.key}`}>
      <div className="dept-main">
        {back}
        <h2 className="office-name">{d.label}</h2>
        {room === 'staff' && (
          <p className="lede">
            Seats any office can call on. Helpers built in: {o.pool.map((p) => p.name).join(', ')}.
          </p>
        )}
        <div className="dept-people">
          {d.members.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`dept-chip${seat === m.id && !picked ? ' on' : ''}`}
              aria-pressed={seat === m.id && !picked}
              onClick={() => {
                setItem(null);
                onSeat(seat === m.id ? null : m.id);
              }}
            >
              <Station
                label={m.name}
                state={seatState(d, m)}
                kind={
                  m.level === 'ceo'
                    ? 'ceo'
                    : m.level === 'exec'
                      ? 'exec'
                      : m.level === 'staff'
                        ? 'staff'
                        : 'manager'
                }
                holder={m.holder}
                hue={d.key}
              />
              <span>
                <strong>{m.name}</strong>
                <small>{m.enabled ? m.title : `${m.title}, not hired`}</small>
              </span>
            </button>
          ))}
        </div>
        <h3 className="dept-h">{room === 'leadership' ? `With ${b.ceo.name}` : 'Project list'}</h3>
        <div className="dept-cols">
          {COLUMNS.map((c) => {
            const list = shown.filter(c.has);
            return (
              <div
                key={c.key}
                className={`dept-col c-${c.key}${c.key === 'waiting' && list.length ? ' lit' : ''}`}
              >
                <div className="dept-col-h">
                  <strong>{c.title}</strong> <span>{list.length}</span>
                  <small>{c.note}</small>
                </div>
                {list.length === 0 && <p className="dept-empty">Nothing here.</p>}
                {list.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    className={`dept-card${item === i.id ? ' on' : ''}`}
                    aria-pressed={item === i.id}
                    onClick={() => setItem(item === i.id ? null : i.id)}
                  >
                    <i className={`mark m-${c.key === 'done' ? 'done' : i.status}`} aria-hidden="true" />
                    <span>
                      <strong>{i.name}</strong>
                      <small>
                        {c.key === 'done' ? `${i.done_today} done today` : WORD[i.status]}
                        {' · '}
                        {nameOf(d, seatOf(d, i))}
                        {i.schedule?.time && c.key === 'next' ? ` · ${i.schedule.time}` : ''}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      <aside className="dept-panel" aria-live="polite">
        {picked ? (
          picked.kind === 'task' ? (
            <TaskPanel b={b} d={d} i={picked} act={act} disabled={busyNow} onGone={() => setItem(null)} />
          ) : (
            <ItemPanel b={b} d={d} i={picked} act={act} disabled={busyNow} />
          )
        ) : person ? (
          <PersonPanel
            b={b}
            m={person}
            act={act}
            disabled={busyNow}
            onCraft={onCraft && (() => onCraft(person))}
          />
        ) : (
          <>
            <Summary d={d} />
            {d.hired && <AddTask team={b.team} d={d} seat={seat} act={act} disabled={busyNow} />}
            {room === 'staff' && <AddSeat team={b.team} act={act} disabled={busyNow} />}
          </>
        )}
        {msg && <p className="dept-msg">{msg}</p>}
      </aside>
    </section>
  );
}

/** FW-C-230: add a seat to Shared Staff: it is created, switched on and placed in one press. */
function AddSeat({ team, act, disabled }: { team: string; act: Act; disabled: boolean }) {
  const [title, setTitle] = useState('');
  const id = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return (
    <form
      className="dept-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!id) return;
        act((q) =>
          api.setTeamMember(
            team,
            id,
            { title: title.trim(), enabled: true, reports_to: 'coo', seat: { room: 'staff' } },
            q,
          ),
        );
        setTitle('');
      }}
    >
      <h4>Add a seat to Shared Staff</h4>
      <label>
        <span className="visually-hidden">Seat title</span>
        <input
          type="text"
          value={title}
          maxLength={80}
          placeholder="For example, Writer"
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <Button type="submit" disabled={disabled || !id}>
        Add seat
      </Button>
    </form>
  );
}

/** FW-C-228: add a to-do for this department, held by the picked seat or the lead. */
function AddTask({
  team,
  d,
  seat,
  act,
  disabled,
}: {
  team: string;
  d: OfficeDepartment;
  seat: string | null;
  act: Act;
  disabled: boolean;
}) {
  const [name, setName] = useState('');
  const [due, setDue] = useState('');
  const holder = d.members.find((m) => m.id === seat && m.enabled) ?? d.lead;
  if (!holder) return null;
  return (
    <form
      className="dept-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        act((q) => api.setTeamMember(team, holder.id, { task: { name: name.trim(), due: due || null } }, q));
        setName('');
        setDue('');
      }}
    >
      <h4>Add a to-do for {holder.name}</h4>
      <label>
        <span className="visually-hidden">To-do</span>
        <input
          type="text"
          value={name}
          maxLength={200}
          placeholder="What needs doing"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Due <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      <Button type="submit" disabled={disabled || !name.trim()}>
        Add
      </Button>
    </form>
  );
}

/** FW-C-228: one to-do: who holds it, when it is due, done or not. */
function TaskPanel({
  b,
  d,
  i,
  act,
  disabled,
  onGone,
}: {
  b: OfficeBuilding;
  d: OfficeDepartment;
  i: OfficeItem;
  act: Act;
  disabled: boolean;
  onGone: () => void;
}) {
  const owner = seatOf(d, i) ?? d.lead?.id ?? 'ceo';
  const send = (role: string, task: NonNullable<Parameters<typeof api.setTeamMember>[2]['task']>) =>
    act((q) => api.setTeamMember(b.team, role, { task }, q));
  const done = i.status === 'done';
  // FW-C-231: the seat's agent can do it, on the Owner's machine; its result waits here.
  const seat = roomsOf(b)
    .flatMap((x) => x.members)
    .find((m) => m.id === owner);
  const byAgent = (seat?.holder ?? 'agent') === 'agent';
  const who = seat?.name ?? 'The seat';
  const running = i.run === 'running';
  return (
    <>
      <h3>{i.name}</h3>
      <p className="dept-reason">
        <i className={`mark m-${i.status}`} aria-hidden="true" /> A to-do. {i.reason}
      </p>
      {i.run === 'review' && i.result && (
        <>
          <h4>What {who} wrote</h4>
          <div className="task-result" role="document" aria-label={`What ${who} wrote`}>
            {i.result}
          </div>
          {HOSTED && (seat?.apps ?? []).includes('writers-block') && <ToWritersBlock i={i} />}
        </>
      )}
      {!done && byAgent && (
        <Button
          variant={i.run ? 'default' : 'primary'}
          disabled={disabled || running}
          onClick={() => send(owner, { id: i.id, run: true })}
        >
          {running ? `${who} is on it` : i.run ? 'Run it again' : `Have ${who} do it`}
        </Button>
      )}
      <h4>Held by</h4>
      <div className="dept-owners">
        {roomsOf(b)
          .flatMap((x) => x.members.filter((m) => m.enabled).map((m) => ({ m, x })))
          .map(({ m, x }) => (
            <button
              key={`${x.key}-${m.id}`}
              type="button"
              aria-pressed={owner === m.id}
              disabled={disabled}
              onClick={() => owner !== m.id && send(m.id, { id: i.id })}
            >
              {m.name}
            </button>
          ))}
      </div>
      <h4>Due</h4>
      <input
        type="date"
        aria-label="Due"
        value={i.due ?? ''}
        disabled={disabled}
        onChange={(e) => send(owner, { id: i.id, due: e.target.value || null })}
      />
      <div className="dept-actions">
        <Button disabled={disabled} onClick={() => send(owner, { id: i.id, done: !done })}>
          {done ? 'Not done yet' : 'Mark done'}
        </Button>
        <Button
          variant="quiet"
          disabled={disabled || running}
          onClick={() => {
            send(owner, { id: i.id, remove: true });
            onGone();
          }}
        >
          Remove
        </Button>
      </div>
      <p className="dept-note">
        A run happens on your Mac with your AI sign-in. It writes its result here and never sends, posts or
        publishes anything.
      </p>
    </>
  );
}

/** FW-C-231: save a finished result as a new Writer's Block draft, as the person, when they press for it. */
function ToWritersBlock({ i }: { i: OfficeItem }) {
  const [state, setState] = useState<
    { kind: 'idle' | 'saving' } | { kind: 'saved' | 'failed'; text: string }
  >({
    kind: 'idle',
  });
  if (state.kind === 'saved')
    return (
      <p className="dept-note" role="status">
        Saved to Writer's Block as "{state.text}". <a href="/apps/writers-block">Open Writer's Block</a>
      </p>
    );
  return (
    <>
      <Button
        disabled={state.kind === 'saving'}
        onClick={() => {
          setState({ kind: 'saving' });
          saveToWritersBlock(i.result ?? '', i.name).then(
            (text) => setState({ kind: 'saved', text }),
            (e: unknown) =>
              setState({
                kind: 'failed',
                text: e instanceof Error ? e.message : 'Could not save it. Try again.',
              }),
          );
        }}
      >
        Open in Writer's Block
      </Button>
      {state.kind === 'failed' && (
        <p className="dept-msg" role="alert">
          {state.text}
        </p>
      )}
    </>
  );
}

const nameOf = (d: OfficeDepartment, id: string | null) =>
  d.members.find((m) => m.id === id)?.name ?? 'No owner yet';

export type Act = (fn: (queued: () => void) => Promise<unknown>) => void;

function Summary({ d }: { d: OfficeDepartment }) {
  return (
    <>
      <h3>{d.label}</h3>
      <dl className="dept-facts">
        <dt>Working now</dt>
        <dd>{d.working}</dd>
        <dt>Waiting on you</dt>
        <dd>{d.waiting}</dd>
        <dt>Done today</dt>
        <dd>{d.done_today}</dd>
        <dt>Open work</dt>
        <dd>{d.items.filter(open).length}</dd>
      </dl>
      <p className="dept-note">
        {d.hired
          ? 'Tap a person or a piece of work to change it.'
          : `Nobody is hired here yet. Tap ${d.lead?.title ?? 'the chief'} to hire.`}
      </p>
    </>
  );
}

function ItemPanel({
  b,
  d,
  i,
  act,
  disabled,
}: {
  b: OfficeBuilding;
  d: OfficeDepartment;
  i: OfficeItem;
  act: Act;
  disabled: boolean;
}) {
  if (i.kind === 'run')
    return (
      <>
        <h3>{i.name}</h3>
        <p>
          {WORD[i.status]}
          {i.started_at ? `, started ${clock(i.started_at)}` : ''}.
        </p>
        <a href={`/runs/${encodeURIComponent(i.id)}`}>Open the run</a>
      </>
    );
  const owner = seatOf(d, i);
  const dial = DIALS.find((x) => x.stop === i.dial);
  return (
    <>
      <h3>{i.name}</h3>
      <p className="dept-reason">
        <i className={`mark m-${i.status}`} aria-hidden="true" /> {WORD[i.status]}. {i.reason}
      </p>
      <h4>How much it does alone</h4>
      <fieldset className="segmented" aria-label="How much it does alone">
        {DIALS.map((x) =>
          x.stop === 'autopilot' && i.dial !== 'autopilot' ? (
            <a
              key={x.stop}
              className="dept-dial-link"
              href={`/flows/${encodeURIComponent(i.id)}`}
              title="Autopilot needs you to confirm its caps on the flow's page"
            >
              {x.label}
            </a>
          ) : (
            <label key={x.stop}>
              <input
                type="radio"
                name={`dial-${i.id}`}
                checked={i.dial === x.stop}
                disabled={disabled}
                onChange={() => act((q) => api.setDial(i.id, x.stop, undefined, q))}
              />
              {x.label}
            </label>
          ),
        )}
      </fieldset>
      {dial && <p className="dept-note">{dial.note}</p>}
      <h4>Owner</h4>
      <div className="dept-owners">
        {d.members
          .filter((m) => m.enabled)
          .map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={owner === m.id}
              disabled={disabled}
              onClick={() =>
                owner !== m.id && act((q) => api.setTeamMember(b.team, m.id, { assign_flow: i.id }, q))
              }
            >
              {m.name}
            </button>
          ))}
        {d.members.every((m) => !m.enabled) && (
          <p className="dept-note">Hire someone here to give them this work.</p>
        )}
      </div>
      <div className="dept-actions">
        {i.status === 'off' ? (
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => act((q) => api.flowControl(i.id, 'enable', q))}
          >
            Turn on
          </Button>
        ) : (
          <>
            {!busy(i) && (
              <Button disabled={disabled} onClick={() => act((q) => api.flowControl(i.id, 'run', q))}>
                Run now
              </Button>
            )}
            <Button
              variant="quiet"
              disabled={disabled}
              onClick={() => act((q) => api.flowControl(i.id, 'disable', q))}
            >
              Turn off
            </Button>
          </>
        )}
        {i.drafts_waiting + i.open_asks > 0 && <a href="/inbox">Review what waits on you</a>}
      </div>
    </>
  );
}

function PersonPanel({
  b,
  m,
  act,
  disabled,
  onCraft,
}: {
  b: OfficeBuilding;
  m: OfficeMember;
  act: Act;
  disabled: boolean;
  onCraft?: (() => void) | undefined;
}) {
  return (
    <>
      <h3>{m.name}</h3>
      <p>{m.title}</p>
      {m.enabled && <Rename key={`${b.team}-${m.id}-${m.name}`} b={b} m={m} act={act} disabled={disabled} />}
      {m.enabled && <PersonaCard m={m} {...(onCraft ? { onCraft } : {})} />}
      <h4>Who holds this seat</h4>
      <fieldset className="segmented office-holder" aria-label="Who holds this seat">
        {(Object.keys(HOLDER_WORD) as OfficeHolder[]).map((h) => (
          <label key={h}>
            <input
              type="radio"
              name={`holder-${m.id}`}
              checked={(m.holder ?? 'agent') === h}
              disabled={disabled}
              onChange={() => act((q) => api.setTeamMember(b.team, m.id, { holder: h }, q))}
            />
            <span>{HOLDER_WORD[h]}</span>
          </label>
        ))}
      </fieldset>
      <p className="dept-note">
        Changing who holds the seat never changes the job, its rules, caps or approvals.
      </p>
      {m.level !== 'ceo' && (
        <>
          <h4>Apps</h4>
          <fieldset className="dept-apps" aria-label="Apps this seat's work can go to">
            {(Object.keys(APP_WORD) as OfficeApp[]).map((a) => {
              const has = (m.apps ?? []).includes(a);
              const apps = has ? (m.apps ?? []).filter((x) => x !== a) : [...(m.apps ?? []), a];
              return (
                <label key={a}>
                  <input
                    type="checkbox"
                    checked={has}
                    disabled={disabled}
                    onChange={() => act((q) => api.setTeamMember(b.team, m.id, { seat: { apps } }, q))}
                  />{' '}
                  {APP_WORD[a]}
                </label>
              );
            })}
          </fieldset>
          <p className="dept-note">
            An app is where this seat's finished work can open. It never sends or publishes.
          </p>
        </>
      )}
      {(m.holder ?? 'agent') === 'agent' && <DutyEditor b={b} m={m} act={act} disabled={disabled} />}
      {m.level === 'ceo' && (m.holder ?? 'agent') === 'agent' && (
        <MorningBrief
          key={`${b.team}-${JSON.stringify(b.rollup)}`}
          b={b}
          m={m}
          act={act}
          disabled={disabled}
        />
      )}
      {m.level === 'ceo' && (m.holder ?? 'agent') === 'agent' && (
        <HandOut b={b} m={m} act={act} disabled={disabled} />
      )}
      {m.level === 'ceo' && (b.jobs ?? []).length > 0 && <Jobs b={b} m={m} />}
      {m.level === 'ceo' ? null : m.enabled ? (
        <Button
          variant="quiet"
          disabled={disabled}
          onClick={() => act((q) => api.setTeamMember(b.team, m.id, { enabled: false }, q))}
        >
          Switch off
        </Button>
      ) : (
        <div className="dept-actions">
          {onCraft && (
            <Button variant="primary" disabled={disabled} onClick={onCraft}>
              Hire with an interview
            </Button>
          )}
          <Button
            variant={onCraft ? 'quiet' : 'primary'}
            disabled={disabled}
            onClick={() => act((q) => api.setTeamMember(b.team, m.id, { enabled: true }, q))}
          >
            Hire
          </Button>
        </div>
      )}
      <p className="dept-note">
        {m.enabled
          ? 'Switching off holds the flows this seat owns until someone else owns them.'
          : 'Hiring turns the seat on. It never changes the job, its rules, caps or approvals.'}
      </p>
      <a href="/office?view=team">Name, voice and reporting line in the Team view</a>
    </>
  );
}

/** FW-C-233: the seat's daily duty: what it does every day, when, and what to keep in mind. */
function DutyEditor({
  b,
  m,
  act,
  disabled,
}: {
  b: OfficeBuilding;
  m: OfficeMember;
  act: Act;
  disabled: boolean;
}) {
  const d = m.duty ?? null;
  const [name, setName] = useState(d?.name ?? '');
  const [time, setTime] = useState(d?.time ?? '07:30');
  const [notes, setNotes] = useState(d?.notes ?? '');
  const changed = !d || name.trim() !== d.name || time !== d.time || notes.trim() !== (d.notes ?? '');
  const save = () =>
    act((q) =>
      api.setTeamMember(b.team, m.id, { duty: { name: name.trim(), time, notes: notes.trim() || null } }, q),
    );
  return (
    <section className="office-duty" aria-label="Daily duty">
      <h4>Daily duty</h4>
      <p className="dept-note">
        {d
          ? d.on
            ? `${dutyWhen(d)} at ${d.time}, ${m.name} does this and the result waits on you.${d.last_day ? ` Last done ${d.last_day}.` : ''}`
            : 'Paused. Nothing runs until you resume it.'
          : `Give ${m.name} work to do every day on its own. It reads your flows, AI spend and where people get stuck on the site, and never sends or spends.`}
      </p>
      <label>
        What to do each day
        <input
          value={name}
          maxLength={200}
          disabled={disabled}
          placeholder="For example, Check AI spend and subscriptions"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        At
        <input type="time" value={time} disabled={disabled} onChange={(e) => setTime(e.target.value)} />
      </label>
      <label>
        Notes to keep in mind
        <textarea
          value={notes}
          maxLength={4000}
          rows={4}
          disabled={disabled}
          placeholder="For example, our subscriptions and what each costs a month"
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <div className="office-duty-actions">
        <Button variant="primary" disabled={disabled || !name.trim() || !changed} onClick={save}>
          {d ? 'Save duty' : 'Start this duty'}
        </Button>
        {d && (
          <Button
            variant="quiet"
            disabled={disabled}
            onClick={() => act((q) => api.setTeamMember(b.team, m.id, { duty: { on: !d.on } }, q))}
          >
            {d.on ? 'Pause' : 'Resume'}
          </Button>
        )}
        {d && (
          <Button
            variant="quiet"
            disabled={disabled}
            onClick={() => act((q) => api.setTeamMember(b.team, m.id, { duty: { remove: true } }, q))}
          >
            Remove
          </Button>
        )}
      </div>
    </section>
  );
}

/** FW-C-235: the morning brief: the chiefs report on their departments, then the CEO writes the Owner one page. */
export function MorningBrief({
  b,
  m,
  act,
  disabled,
}: {
  b: OfficeBuilding;
  m: OfficeMember;
  act: Act;
  disabled: boolean;
}) {
  const r = b.rollup ?? null;
  const [chiefs, setChiefs] = useState(r?.chiefs_at ?? '08:00');
  const [ceo, setCeo] = useState(r?.ceo_at ?? '08:30');
  const on = r?.on === true;
  const moved = !r || chiefs !== r.chiefs_at || ceo !== r.ceo_at;
  const send = (rollup: { on?: boolean; chiefs_at?: string; ceo_at?: string }) =>
    act((q) => api.setTeamMember(b.team, m.id, { rollup }, q));
  return (
    <section className="office-duty" aria-label="Morning brief">
      <h4>Morning brief</h4>
      <p className="dept-note">
        {on
          ? `Every morning at ${r.chiefs_at} your chiefs report on their departments, and at ${r.ceo_at} ${m.name} reads their reports and writes you one page. Their reports close once the brief is written.${r.last_day ? ` Last brief ${r.last_day}.` : ''}`
          : `Hear from the whole office in one page. Each chief reports on what their people did, then ${m.name} sums it up: what got done, what is stuck, what needs you. Nothing is sent or spent.`}
      </p>
      <label>
        Chiefs report at
        <input type="time" value={chiefs} disabled={disabled} onChange={(e) => setChiefs(e.target.value)} />
      </label>
      <label>
        {m.name} writes the brief at
        <input type="time" value={ceo} disabled={disabled} onChange={(e) => setCeo(e.target.value)} />
      </label>
      {ceo <= chiefs && <p className="dept-note">The brief comes after the chiefs report.</p>}
      <div className="office-duty-actions">
        {(!on || moved) && (
          <Button
            variant="primary"
            disabled={disabled || ceo <= chiefs}
            onClick={() => send({ on: true, chiefs_at: chiefs, ceo_at: ceo })}
          >
            {on ? 'Save times' : 'Start the morning brief'}
          </Button>
        )}
        {on && (
          <Button variant="quiet" disabled={disabled} onClick={() => send({ on: false })}>
            Stop the morning brief
          </Button>
        )}
      </div>
    </section>
  );
}

const JOB_WORD: Record<OfficeJob['status'], string> = {
  working: 'The seats are on it.',
  reviewing: 'Reviewing every part.',
  answered: 'Answered. The answer waits on you in Leadership.',
  failed: 'The review failed. Each part waits on you as it is.',
};
const PART_WORD: Record<OfficeJob['parts'][number]['status'], string> = {
  next: 'to do',
  running: 'working',
  review: 'finished',
  failed: 'failed',
  done: 'read by the CEO',
};

/** FW-C-236: the CEO hands a direction to seats, then reviews every part before you read one answer. */
export function HandOut({
  b,
  m,
  act,
  disabled,
}: {
  b: OfficeBuilding;
  m: OfficeMember;
  act: Act;
  disabled: boolean;
}) {
  const seats = [...b.leadership, ...b.departments.flatMap((d) => d.members), ...(b.staff ?? [])].filter(
    (x, i, all) =>
      x.enabled && (x.holder ?? 'agent') === 'agent' && all.findIndex((y) => y.id === x.id) === i,
  );
  const blank = () => ({ role: seats[0]?.id ?? '', task: '' });
  const [direction, setDirection] = useState('');
  const [work, setWork] = useState([blank()]);
  const set = (i: number, patch: Partial<{ role: string; task: string }>) =>
    setWork(work.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const ready = direction.trim() && work.every((w) => w.role && w.task.trim());
  if (!seats.length) return null;
  return (
    <section className="office-duty" aria-label="Hand out work">
      <h4>Hand out work</h4>
      <p className="dept-note">
        {m.name} gives each seat its part. When every part is back, {m.name} reviews them, may send a weak one
        back once, and writes you one answer. Nothing is sent or spent.
      </p>
      <label>
        Direction
        <textarea
          value={direction}
          maxLength={500}
          rows={2}
          disabled={disabled}
          placeholder="For example, Plan the winter push"
          onChange={(e) => setDirection(e.target.value)}
        />
      </label>
      {work.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parts have no id until they are handed out
        <fieldset key={i} className="office-duty-actions" aria-label={`Part ${i + 1}`}>
          <select
            aria-label="Seat"
            value={w.role}
            disabled={disabled}
            onChange={(e) => set(i, { role: e.target.value })}
          >
            {seats.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}, {x.title}
              </option>
            ))}
          </select>
          <input
            aria-label="Their to-do"
            value={w.task}
            maxLength={200}
            disabled={disabled}
            onChange={(e) => set(i, { task: e.target.value })}
          />
        </fieldset>
      ))}
      <div className="office-duty-actions">
        {work.length < 5 && (
          <Button variant="quiet" disabled={disabled} onClick={() => setWork([...work, blank()])}>
            Add a part
          </Button>
        )}
        <Button
          variant="primary"
          disabled={disabled || !ready}
          onClick={() => {
            const dispatch = {
              direction: direction.trim(),
              work: work.map((w) => ({ role: w.role, task: w.task.trim() })),
            };
            act((q) => api.setTeamMember(b.team, m.id, { dispatch }, q));
            setDirection('');
            setWork([blank()]);
          }}
        >
          Hand it out
        </Button>
      </div>
    </section>
  );
}

/** FW-C-236: what the CEO handed out, where each part is, and whether the answer is ready. */
export function Jobs({ b, m }: { b: OfficeBuilding; m: OfficeMember }) {
  return (
    <section className="office-duty" aria-label="Work handed out">
      <h4>Work {m.name} handed out</h4>
      <ul>
        {(b.jobs ?? []).map((j) => (
          <li key={j.id}>
            <strong>{j.direction}</strong> {JOB_WORD[j.status]}
            {j.sent_back && ' One part was sent back once.'}
            <ul>
              {j.parts.map((p) => (
                <li key={`${j.id}-${p.role}`}>
                  {p.seat}: {p.task} ({PART_WORD[p.status]})
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** FW-C-234: rename a seat right where it is. An empty name goes back to the default; the job never changes. */
function Rename({
  b,
  m,
  act,
  disabled,
}: {
  b: OfficeBuilding;
  m: OfficeMember;
  act: Act;
  disabled: boolean;
}) {
  const [name, setName] = useState(m.name);
  const next = name.trim();
  return (
    <form
      className="office-rename"
      aria-label={`Rename ${m.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (next === m.name) return;
        act((q) => api.setTeamMember(b.team, m.id, { settings: { name: next || null } }, q));
      }}
    >
      <label>
        Name
        <input value={name} maxLength={40} disabled={disabled} onChange={(e) => setName(e.target.value)} />
      </label>
      <Button type="submit" variant="quiet" disabled={disabled || next === m.name}>
        Rename
      </Button>
    </form>
  );
}

const DAY_NAMES: Record<string, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** FW-C-279: "Every day", or "Every Friday" / "Every Monday and Thursday" for a weekly duty. */
export function dutyWhen(d: { days?: string[] | null }): string {
  const names = (d.days ?? []).map((x) => DAY_NAMES[x] ?? x);
  if (!names.length) return 'Every day';
  return `Every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}

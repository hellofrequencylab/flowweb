// FW-C-240: the business's standing goals (FW-C-239) on the Leadership bar. Start a goal for a seat, read the
// proposal each one has waiting, and Approve or Reject it with a reason (which starts the next pass), or stop and
// wake a goal. Every write is POST /v1/team/{team}/{role} { goal }. A goal proposes; it never sends or spends.
import { useState } from 'react';
import { api } from '../api/client';
import type { OfficeBuilding, OfficeGoal } from '../api/types';
import { Button } from '../ui-kit/Button';
import type { Act } from './Department';

const STATE: Record<OfficeGoal['status'], string> = {
  active: 'On it.',
  waiting: 'A proposal waits on you.',
  dormant: 'Asleep: three passes found nothing worth doing. It costs nothing until you wake it.',
  stopped: 'Stopped.',
};

function stateOf(g: OfficeGoal): string {
  if (g.status !== 'active') return STATE[g.status];
  if (g.running) return `Working on proposal ${g.pass}.`;
  if (g.next_at && Date.parse(g.next_at) > Date.now())
    return `Nothing worth doing last time. Tries again ${new Date(g.next_at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`;
  return 'Starts its next proposal shortly.';
}

export function Goals({ b, act, disabled }: { b: OfficeBuilding; act: Act; disabled: boolean }) {
  const goals = b.goals ?? [];
  const keeping = new Set(goals.filter((g) => g.status !== 'stopped').map((g) => g.role));
  const seats = [
    b.ceo,
    ...b.leadership,
    ...b.departments.flatMap((d) => d.members),
    ...(b.staff ?? []),
  ].filter(
    (x, i, all) =>
      x.enabled &&
      (x.holder ?? 'agent') === 'agent' &&
      !keeping.has(x.id) &&
      all.findIndex((y) => y.id === x.id) === i,
  );
  const [role, setRole] = useState('');
  const [text, setText] = useState('');
  const send = (seat: string, goal: NonNullable<Parameters<typeof api.setTeamMember>[2]['goal']>) =>
    act((q) => api.setTeamMember(b.team, seat, { goal }, q));
  const pick = role && seats.some((s) => s.id === role) ? role : (seats[0]?.id ?? '');
  return (
    <section className="office-duty" aria-label="Standing goals">
      <h4>Standing goals</h4>
      <p className="dept-note">
        A seat keeps a goal by making one proposal at a time. Each waits for your Approve or Reject, and your
        answer starts the next one. Nothing is sent or spent.
      </p>
      {goals.length === 0 && <p className="dept-note">No goals yet.</p>}
      <ul className="office-goals">
        {goals.map((g) => (
          <Goal key={g.id} g={g} send={send} disabled={disabled} />
        ))}
      </ul>
      {seats.length > 0 && (
        <fieldset className="office-duty-actions" aria-label="Start a goal">
          <select
            aria-label="Seat"
            value={pick}
            disabled={disabled}
            onChange={(e) => setRole(e.target.value)}
          >
            {seats.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}, {s.title}
              </option>
            ))}
          </select>
          <input
            aria-label="Goal"
            value={text}
            maxLength={300}
            disabled={disabled}
            placeholder="For example, Keep cutting signup drop-off"
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            variant="primary"
            disabled={disabled || !pick || !text.trim()}
            onClick={() => {
              send(pick, { goal: text.trim() });
              setText('');
            }}
          >
            Start the goal
          </Button>
        </fieldset>
      )}
    </section>
  );
}

function Goal({
  g,
  send,
  disabled,
}: {
  g: OfficeGoal;
  send: (seat: string, goal: NonNullable<Parameters<typeof api.setTeamMember>[2]['goal']>) => void;
  disabled: boolean;
}) {
  const [reason, setReason] = useState('');
  return (
    <li aria-label={`${g.seat}: ${g.goal}`}>
      <strong>
        {g.seat}: {g.goal}
      </strong>{' '}
      {stateOf(g)}
      {g.last_verdict && (
        <span className="dept-note">
          {' '}
          You {g.last_verdict.verdict} proposal {g.last_verdict.pass}
          {g.last_verdict.reason ? `: ${g.last_verdict.reason}` : '.'}
        </span>
      )}
      {g.status === 'waiting' && (
        <div className="office-goal-proposal">
          <p className="office-goal-text">{g.proposal ?? 'The proposal is on its to-do.'}</p>
          <label>
            Reason (it goes into the next proposal)
            <input
              value={reason}
              maxLength={500}
              disabled={disabled}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="office-duty-actions">
            <Button
              variant="primary"
              disabled={disabled}
              onClick={() => send(g.role, { id: g.id, verdict: 'approve', reason: reason.trim() || null })}
            >
              Approve
            </Button>
            <Button
              disabled={disabled}
              onClick={() => send(g.role, { id: g.id, verdict: 'reject', reason: reason.trim() || null })}
            >
              Reject
            </Button>
          </div>
        </div>
      )}
      <div className="office-duty-actions">
        {(g.status === 'dormant' || g.status === 'stopped') && (
          <Button variant="quiet" disabled={disabled} onClick={() => send(g.role, { id: g.id, wake: true })}>
            Wake it
          </Button>
        )}
        {g.status !== 'stopped' && (
          <Button variant="quiet" disabled={disabled} onClick={() => send(g.role, { id: g.id, stop: true })}>
            Stop it
          </Button>
        )}
      </div>
    </li>
  );
}

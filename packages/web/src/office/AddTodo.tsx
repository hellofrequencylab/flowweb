// FW-C-228: hand a to-do to a department from the Office. Leadership's direction box and the List view's add row
// are the same control: what needs doing, which hired department takes it (its lead holds it), and an optional
// due day. It lands in that department's Up next. A to-do never runs or sends anything on its own.
import { useState } from 'react';
import { api } from '../api/client';
import type { OfficeBuilding } from '../api/types';
import { Button } from '../ui-kit/Button';
import { leadershipOf } from './parts';

export function AddTodo({
  b,
  onChanged,
  variant,
}: {
  b: OfficeBuilding;
  onChanged: () => void;
  variant: 'direction' | 'list';
}) {
  // FW-C-229: the direction box can leave it with the CEO to decide; it waits in Leadership until handed on.
  const ceo = { ...leadershipOf(b), label: `${b.ceo.name} decides` };
  const targets = [
    ...(variant === 'direction' ? [ceo] : []),
    ...b.departments.filter((d) => d.hired && d.lead),
  ];
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const [to, setTo] = useState(targets[0]?.key ?? '');
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const target = targets.find((d) => d.key === to) ?? targets[0];
  if (!target?.lead) return null;
  const lead = target.lead;
  async function send() {
    const name = text.trim();
    if (!name || sending) return;
    setSending(true);
    setMsg('Saving…');
    try {
      await api.setTeamMember(b.team, lead.id, { task: { name, due: due || null } }, () =>
        setMsg('Queued for your FlowWeb daemon.'),
      );
      setMsg(
        target === ceo
          ? `With ${lead.name} in Leadership until it goes to a department.`
          : `Added to ${target.label}'s Up next, held by ${lead.name}.`,
      );
      setText('');
      setDue('');
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }
  const label = variant === 'direction' ? 'Tell the office what to do' : 'Add a to-do';
  return (
    <form
      className={`office-todo v-${variant}`}
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="office-todo-row">
        <label className="office-todo-text">
          <span className="visually-hidden">{label}</span>
          <input
            type="text"
            value={text}
            maxLength={200}
            placeholder={variant === 'direction' ? 'Tell the office what to do' : 'Add a to-do'}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {variant === 'list' && (
          <label className="office-todo-due">
            Due <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
        )}
        <Button type="submit" disabled={sending || !text.trim()}>
          {variant === 'direction' ? 'Send' : 'Add'}
        </Button>
      </div>
      <fieldset className="office-todo-to">
        <legend>{variant === 'direction' ? 'Send to' : 'Assign to'}</legend>
        {targets.map((d) => (
          <label key={d.key} className={`office-todo-chip hue-${d.key}`}>
            <input
              type="radio"
              name={`todo-to-${variant}`}
              checked={d.key === target.key}
              onChange={() => setTo(d.key)}
            />
            <span>{d === ceo ? d.label : `${d.label} · ${d.lead?.name}`}</span>
          </label>
        ))}
      </fieldset>
      {msg && (
        <p className="office-todo-msg" role="status">
          {msg}
        </p>
      )}
    </form>
  );
}

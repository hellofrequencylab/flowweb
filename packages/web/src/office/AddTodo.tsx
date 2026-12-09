// FW-C-228: hand a to-do to a department from the Office. Leadership's direction box and the List view's add row
// are the same control: what needs doing, which hired department takes it (its lead holds it), and an optional
// due day. It lands in that department's Up next. A to-do never runs or sends anything on its own.
// FW-C-232: "<CEO> decides" also asks the CEO (the console, as this team's CEO) to turn the direction into the
// changes that do it: each comes back as a card, and nothing changes until the person presses Make this change.
import { useState } from 'react';
import { ApiError, api, ownerWrite } from '../api/client';
import type { OfficeBuilding } from '../api/types';
import { Answer } from '../console/Answer';
import { ProposalCard } from '../console/Console';
import type { Proposal } from '../console/console-model';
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
  const [plan, setPlan] = useState<{ answer: string; proposals: Proposal[] } | null>(null);
  const [canChange, setCanChange] = useState(true);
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
      if (target === ceo) await askCeo(name);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }
  async function askCeo(direction: string) {
    setPlan(null);
    setMsg(`${lead.name} is working out what to do…`);
    try {
      const r = await api.askConsole({
        question: direction,
        page: { path: '/office', name: 'The office', heading: 'The office', text: '' },
        flow: null,
        history: [],
        office: b.team,
      });
      setCanChange(r.can_change !== false);
      setPlan({
        answer: String(r.answer ?? ''),
        proposals: (r.proposals ?? []).map((p) => ({ ...p, state: 'open' as const })),
      });
      setMsg('');
    } catch (e) {
      const why =
        e instanceof ApiError && e.status === 501
          ? `${lead.name} plans on flowweb.app.`
          : e instanceof Error
            ? e.message
            : 'Could not reach the CEO.';
      setMsg(`${why} The to-do waits with ${lead.name} in Leadership.`);
    }
  }
  const setProposal = (id: string, change: Partial<Proposal>) =>
    setPlan((p) => p && { ...p, proposals: p.proposals.map((x) => (x.id === id ? { ...x, ...change } : x)) });
  async function make(p: Proposal) {
    setProposal(p.id, { state: 'busy' });
    try {
      await ownerWrite<unknown>(p.method, p.path, p.method === 'POST' ? (p.body ?? {}) : undefined, () =>
        setProposal(p.id, { state: 'queued' }),
      );
      setProposal(p.id, { state: 'done' });
      onChanged();
    } catch (e) {
      setProposal(p.id, {
        state: 'failed',
        note: e instanceof Error ? e.message : 'That change did not go through.',
      });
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
      {plan && (
        <section className="office-plan" aria-label={`${lead.name}'s plan`}>
          <h4>{lead.name}</h4>
          <Answer text={plan.answer} />
          {plan.proposals.map((p) => (
            <ProposalCard
              key={p.id}
              p={p}
              canChange={canChange}
              onMake={() => void make(p)}
              onSkip={() => setProposal(p.id, { state: 'skipped' })}
            />
          ))}
          {plan.proposals.length > 0 && (
            <p className="office-todo-msg">
              Nothing changes until you press Make this change. Make them in order.
            </p>
          )}
        </section>
      )}
    </form>
  );
}

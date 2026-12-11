// FW-C-238: the CEO's two big controls sit on the Leadership bar of the floor, not only inside the CEO's seat
// panel: Morning brief (FW-C-235) and Hand out work (FW-C-236). Each opens in place. A CEO seat a person holds
// cannot run either, so the bar says so and offers the one press that gives the seat back to AI.
// FW-C-240: Goals opens the business's standing goals (FW-C-239) in place, whoever holds the CEO's seat.
import { useState } from 'react';
import { api } from '../api/client';
import type { OfficeBuilding } from '../api/types';
import { Button } from '../ui-kit/Button';
import { clock } from '../ui-kit/time';
import { HandOut, Jobs, MorningBrief } from './Department';
import { Goals } from './Goals';

type Open = 'brief' | 'work' | 'goals' | null;

export function CeoBar({ b, onChanged }: { b: OfficeBuilding; onChanged: () => void }) {
  const [open, setOpen] = useState<Open>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const m = b.ceo;
  async function act(fn: (queued: () => void) => Promise<unknown>) {
    if (busy) return;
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
  const ai = (m.holder ?? 'agent') === 'agent';
  const on = b.rollup?.on === true;
  const toggle = (o: Open) => setOpen(open === o ? null : o);
  // FW-C-240: what waits on the Owner from the business's standing goals.
  const waiting = (b.goals ?? []).filter((g) => g.status === 'waiting').length;
  return (
    <section className="office-ceo-bar" aria-label={`${m.name}'s controls`}>
      {!ai && (
        <>
          <p className="dept-note">
            A person holds {m.name}'s seat, so the morning brief and handing out work are off.
          </p>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => act((q) => api.setTeamMember(b.team, m.id, { holder: 'agent' }, q))}
          >
            Give {m.name}'s seat back to AI
          </Button>
        </>
      )}
      <div className="office-duty-actions">
        {ai && (
          <Button
            variant={open === 'brief' ? 'primary' : 'quiet'}
            aria-expanded={open === 'brief'}
            onClick={() => toggle('brief')}
          >
            {on ? `Morning brief, ${b.rollup?.ceo_at}` : 'Morning brief'}
          </Button>
        )}
        {ai && (
          <Button
            variant={open === 'work' ? 'primary' : 'quiet'}
            aria-expanded={open === 'work'}
            onClick={() => toggle('work')}
          >
            Hand out work
          </Button>
        )}
        <Button
          variant={open === 'goals' ? 'primary' : 'quiet'}
          aria-expanded={open === 'goals'}
          onClick={() => toggle('goals')}
        >
          {waiting ? `Goals, ${waiting} waiting on you` : 'Goals'}
        </Button>
      </div>
      {ai && open === 'brief' && (
        <MorningBrief key={`${b.team}-${JSON.stringify(b.rollup)}`} b={b} m={m} act={act} disabled={busy} />
      )}
      {ai && open === 'work' && <HandOut b={b} m={m} act={act} disabled={busy} />}
      {ai && open === 'work' && (b.jobs ?? []).length > 0 && <Jobs b={b} m={m} />}
      {open === 'goals' && <Goals b={b} act={act} disabled={busy} />}
      {msg && <p className="dept-note">{msg}</p>}
    </section>
  );
}

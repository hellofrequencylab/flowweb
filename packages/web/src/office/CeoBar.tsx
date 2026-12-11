// FW-C-238: the CEO's two big controls sit on the Leadership bar of the floor, not only inside the CEO's seat
// panel: Morning brief (FW-C-235) and Hand out work (FW-C-236). Each opens in place. A CEO seat a person holds
// cannot run either, so the bar says so and offers the one press that gives the seat back to AI.
import { useState } from 'react';
import { api } from '../api/client';
import type { OfficeBuilding } from '../api/types';
import { Button } from '../ui-kit/Button';
import { clock } from '../ui-kit/time';
import { HandOut, Jobs, MorningBrief } from './Department';

type Open = 'brief' | 'work' | null;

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
  if ((m.holder ?? 'agent') !== 'agent')
    return (
      <section className="office-ceo-bar" aria-label={`${m.name}'s controls`}>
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
        {msg && <p className="dept-note">{msg}</p>}
      </section>
    );
  const on = b.rollup?.on === true;
  const toggle = (o: Open) => setOpen(open === o ? null : o);
  return (
    <section className="office-ceo-bar" aria-label={`${m.name}'s controls`}>
      <div className="office-duty-actions">
        <Button
          variant={open === 'brief' ? 'primary' : 'quiet'}
          aria-expanded={open === 'brief'}
          onClick={() => toggle('brief')}
        >
          {on ? `Morning brief, ${b.rollup?.ceo_at}` : 'Morning brief'}
        </Button>
        <Button
          variant={open === 'work' ? 'primary' : 'quiet'}
          aria-expanded={open === 'work'}
          onClick={() => toggle('work')}
        >
          Hand out work
        </Button>
      </div>
      {open === 'brief' && (
        <MorningBrief key={`${b.team}-${JSON.stringify(b.rollup)}`} b={b} m={m} act={act} disabled={busy} />
      )}
      {open === 'work' && <HandOut b={b} m={m} act={act} disabled={busy} />}
      {open === 'work' && (b.jobs ?? []).length > 0 && <Jobs b={b} m={m} />}
      {msg && <p className="dept-note">{msg}</p>}
    </section>
  );
}

// FW-C-242: a seat's personality in its panel: the archetype and dial the Owner chose, a three-line taste of how it
// talks to the Owner (with its catchphrase and pet peeve), and what the Owner told it at hire. Owner-facing only;
// it never changes the job, its rules, caps or approvals. A seat with none says it is not onboarded yet.
import { ARCHETYPES, DIALS } from '@fw/contracts/persona';
import type { OfficeMember } from '../api/types';
import { Button } from '../ui-kit/Button';
import { preview } from './persona-lines';

/** The personality card in a seat's panel: what was crafted, how they sound, and the door to change it. */
export function PersonaCard({ m, onCraft }: { m: OfficeMember; onCraft?: () => void }) {
  const p = m.persona;
  const a = p && ARCHETYPES.find((x) => x.key === p.archetype);
  return (
    <section className="hire-card" aria-label={`${m.name}'s personality`}>
      <h4>Personality</h4>
      {p && a ? (
        <>
          <p>
            <strong>{a.label}</strong>, {DIALS.find((d) => d.key === p.dial)?.label ?? p.dial}. {a.gist}.
          </p>
          <Preview lines={preview(p)} />
          {(p.focus || p.avoid || p.success) && (
            <dl className="hire-told">
              {p.focus && <Told k="Get right" v={p.focus} />}
              {p.avoid && <Told k="Never" v={p.avoid} />}
              {p.success && <Told k="Working when" v={p.success} />}
            </dl>
          )}
        </>
      ) : (
        <p className="dept-note">Not onboarded yet: no personality, and no word from you on the job.</p>
      )}
      {onCraft && (
        <Button variant={p ? 'quiet' : 'primary'} onClick={onCraft}>
          {p ? 'Re-craft personality' : `Onboard ${m.name}`}
        </Button>
      )}
    </section>
  );
}

export const Told = ({ k, v }: { k: string; v: string }) => (
  <>
    <dt>{k}</dt>
    <dd>{v}</dd>
  </>
);

export function Preview({ lines }: { lines: [string, string, string] }) {
  return (
    <figure className="hire-preview" aria-label="Preview">
      {(['Morning', 'Done', 'Needs you'] as const).map((k, i) => (
        <p key={k}>
          <small>{k}</small> {lines[i]}
        </p>
      ))}
    </figure>
  );
}

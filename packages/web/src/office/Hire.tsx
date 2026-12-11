// FW-C-243: hiring is a moment, not a switch. The Owner picks the seat, tells the new hire what the job is (three
// interview questions), names them (Keep, Shuffle three, or Type), crafts the personality (12 archetypes, a
// Straight / House / Theatrical dial, an optional catchphrase and pet peeve, with a live three-line preview), then
// reads the first-day brief and hires them. The same flow re-crafts a seat already hired. A personality is for the
// Owner only and never changes the job, its rules, caps or approvals; fwd screens every name and line again.
import { ARCHETYPES, type ArchetypeKey, DIALS, type Dial, PERSONA_LIMITS } from '@fw/contracts/persona';
import { SCREEN_WORDS, screenName, screenText } from '@fw/contracts/screen';
import { useId, useState } from 'react';
import { api } from '../api/client';
import type { OfficeBuilding, OfficeMember, PersonaChange } from '../api/types';
import { Button } from '../ui-kit/Button';
import { Preview, Told } from './PersonaCard';
import { preview, shuffleNames } from './persona-lines';

/** Who is being hired: an existing seat, or a new Shared Staff seat (member null). */
export interface HireTarget {
  member: OfficeMember | null;
}

export const FIRST_DAY = 'First day: introduce yourself, say how you read this job, and plan your first week';

const slug = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** Every seat on the floor, the CEO first. */
export const seatsOf = (b: OfficeBuilding): OfficeMember[] => [
  b.ceo,
  ...b.departments.flatMap((d) => d.members),
  ...(b.staff ?? []),
];

export function HireFlow({
  b,
  target,
  onClose,
  onDone,
}: {
  b: OfficeBuilding;
  /** null: start by picking the seat. */
  target: HireTarget | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [picked, setPicked] = useState<HireTarget | null>(target);
  const m = picked?.member ?? null;
  const hiring = !m || !m.enabled;
  const steps = [...(target ? [] : ['Seat']), 'The job', 'Name', 'Personality', 'First day'];
  const [step, setStep] = useState(0);
  const at = steps[step];

  const [title, setTitle] = useState('');
  const p = m?.persona ?? null;
  const [focus, setFocus] = useState(p?.focus ?? '');
  const [avoid, setAvoid] = useState(p?.avoid ?? '');
  const [success, setSuccess] = useState(p?.success ?? '');
  const current = m && m.name !== m.title ? m.name : '';
  const [nameWay, setNameWay] = useState<'keep' | 'shuffle' | 'type'>(current ? 'keep' : 'shuffle');
  const [seed, setSeed] = useState(() => Date.now());
  const taken = seatsOf(b).map((x) => x.name);
  const three = shuffleNames(taken, seed);
  const [chosen, setChosen] = useState<string>('');
  const [typed, setTyped] = useState('');
  const name = (nameWay === 'keep' ? current : nameWay === 'type' ? typed : chosen || three[0] || '').trim();
  const nameHit = name ? screenName(name) : null;
  const [archetype, setArchetype] = useState<ArchetypeKey>(p?.archetype ?? m?.suggested ?? 'everyman');
  const [dial, setDial] = useState<Dial>(p?.dial ?? 'house');
  const [catchphrase, setCatchphrase] = useState(p?.catchphrase ?? '');
  const [peeve, setPeeve] = useState(p?.pet_peeve ?? '');
  const agent = (m?.holder ?? 'agent') === 'agent';
  const [firstDay, setFirstDay] = useState(hiring && agent);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const jobTitle = m ? m.title : title.trim();
  const textHit = [focus, avoid, success, catchphrase, peeve].some((t) => t.trim() && screenText(t));
  const blocked =
    at === 'Seat'
      ? !picked || (!picked.member && !slug(title))
      : at === 'Name'
        ? !name || Boolean(nameHit)
        : textHit;
  const shown = name || jobTitle;
  const a = ARCHETYPES.find((x) => x.key === archetype) ?? ARCHETYPES[0]!;
  const lines = preview({ archetype, dial, catchphrase, pet_peeve: peeve });

  async function hire() {
    if (busy) return;
    setBusy(true);
    setMsg('Saving…');
    const queued = () => setMsg('Queued for your FlowWeb daemon.');
    try {
      let role = m?.id ?? slug(title);
      if (!m) {
        const ids = new Set(seatsOf(b).map((x) => x.id));
        for (let n = 2; ids.has(role); n++) role = `${slug(title).slice(0, 36)}-${n}`;
        await api.setTeamMember(
          b.team,
          role,
          { title: title.trim(), enabled: true, reports_to: 'coo', seat: { room: 'staff' } },
          queued,
        );
      } else if (!m.enabled) await api.setTeamMember(b.team, role, { enabled: true }, queued);
      if (name !== (m?.name ?? '')) await api.setTeamMember(b.team, role, { settings: { name } }, queued);
      const t = (s: string) => s.trim() || null;
      const persona: PersonaChange = {
        archetype,
        dial,
        catchphrase: t(catchphrase),
        pet_peeve: t(peeve),
        focus: t(focus),
        avoid: t(avoid),
        success: t(success),
        ...(hiring ? { hired: true as const } : {}),
      };
      await api.setTeamMember(b.team, role, { persona }, queued);
      if (firstDay && agent)
        await api.setTeamMember(b.team, role, { task: { name: FIRST_DAY, run: true } }, queued);
      onDone();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const open = seatsOf(b).filter((x) => !x.enabled && x.level !== 'ceo');
  return (
    <div className="hire-scrim">
      <section
        className="hire"
        role="dialog"
        aria-modal="true"
        aria-label={hiring ? 'Hire' : `Re-craft ${shown}`}
      >
        <header className="hire-head">
          <h2>{hiring ? (jobTitle ? `Hiring for ${jobTitle}` : 'New hire') : `Re-craft ${shown}`}</h2>
          <ol className="hire-steps" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}>
                {s}
              </li>
            ))}
          </ol>
        </header>

        {at === 'Seat' && (
          <fieldset className="hire-seats" aria-label="Which seat">
            <legend>Which seat are you filling?</legend>
            {open.map((x) => (
              <label key={x.id}>
                <input
                  type="radio"
                  name="hire-seat"
                  checked={picked?.member?.id === x.id}
                  onChange={() => {
                    setPicked({ member: x });
                    setArchetype(x.persona?.archetype ?? x.suggested ?? 'everyman');
                  }}
                />{' '}
                {x.title}
              </label>
            ))}
            <label>
              <input
                type="radio"
                name="hire-seat"
                checked={picked !== null && !picked.member}
                onChange={() => setPicked({ member: null })}
              />{' '}
              A new seat in Shared Staff
            </label>
            {picked && !picked.member && (
              <label className="hire-field">
                Seat title
                <input
                  type="text"
                  value={title}
                  maxLength={80}
                  placeholder="For example, Copy Editor"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            )}
          </fieldset>
        )}

        {at === 'The job' && (
          <div className="hire-body">
            <p className="lede">
              A short interview for the {jobTitle || 'new seat'}. Your answers go into every brief this seat
              gets. They are notes on the job, not new permissions.
            </p>
            <Field
              label="What is the one thing they must get right?"
              v={focus}
              set={setFocus}
              max={PERSONA_LIMITS.focus}
            />
            <Field label="What should they never do?" v={avoid} set={setAvoid} max={PERSONA_LIMITS.avoid} />
            <Field
              label="How will you know in a month that it is working?"
              v={success}
              set={setSuccess}
              max={PERSONA_LIMITS.success}
            />
          </div>
        )}

        {at === 'Name' && (
          <div className="hire-body">
            <fieldset className="segmented" aria-label="How to name them">
              {(['keep', 'shuffle', 'type'] as const)
                .filter((w) => w !== 'keep' || current)
                .map((w) => (
                  <label key={w}>
                    <input
                      type="radio"
                      name="hire-name"
                      checked={nameWay === w}
                      onChange={() => setNameWay(w)}
                    />
                    <span>
                      {w === 'keep' ? `Keep ${current}` : w === 'shuffle' ? 'Shuffle' : 'Type a name'}
                    </span>
                  </label>
                ))}
            </fieldset>
            {nameWay === 'shuffle' && (
              <div className="hire-names">
                {three.map((n) => (
                  <Button
                    key={n}
                    variant={name === n ? 'primary' : 'quiet'}
                    aria-pressed={name === n}
                    onClick={() => setChosen(n)}
                  >
                    {n}
                  </Button>
                ))}
                <Button
                  variant="quiet"
                  onClick={() => {
                    setSeed(seed + 7919);
                    setChosen('');
                  }}
                >
                  Three more
                </Button>
              </div>
            )}
            {nameWay === 'type' && (
              <label className="hire-field">
                Name
                <input type="text" value={typed} maxLength={40} onChange={(e) => setTyped(e.target.value)} />
              </label>
            )}
            {nameHit && (
              <p className="hire-warn" role="alert">
                {SCREEN_WORDS[nameHit]}
              </p>
            )}
            <p className="dept-note">A name never changes the job, its rules, caps or approvals.</p>
          </div>
        )}

        {at === 'Personality' && (
          <div className="hire-body hire-split">
            <div>
              <fieldset className="hire-arch" aria-label="Archetype">
                {ARCHETYPES.map((x) => (
                  <label key={x.key} className={archetype === x.key ? 'on' : ''}>
                    <input
                      type="radio"
                      name="hire-arch"
                      checked={archetype === x.key}
                      onChange={() => setArchetype(x.key)}
                    />
                    <strong>{x.label}</strong>
                    <small>{x.gist}</small>
                  </label>
                ))}
              </fieldset>
              <fieldset className="segmented" aria-label="Dial">
                {DIALS.map((d) => (
                  <label key={d.key}>
                    <input
                      type="radio"
                      name="hire-dial"
                      checked={dial === d.key}
                      onChange={() => setDial(d.key)}
                    />
                    <span>{d.label}</span>
                  </label>
                ))}
              </fieldset>
              <p className="dept-note">{DIALS.find((d) => d.key === dial)?.note}</p>
              <Field
                label="Catchphrase (optional)"
                v={catchphrase}
                set={setCatchphrase}
                max={PERSONA_LIMITS.catchphrase}
                line
              />
              <Field
                label="Pet peeve (optional)"
                v={peeve}
                set={setPeeve}
                max={PERSONA_LIMITS.pet_peeve}
                line
              />
            </div>
            <div>
              <h4>
                How {shown} sounds to you: {a.label}
              </h4>
              <Preview lines={lines} />
              <p className="dept-note">Only you hear this voice. Customers get the brand voice.</p>
            </div>
          </div>
        )}
        {at !== 'Seat' && textHit && (
          <p className="hire-warn" role="alert">
            {SCREEN_WORDS.slur}
          </p>
        )}

        {at === 'First day' && (
          <div className="hire-body">
            <section className="hire-card" aria-label="First-day brief">
              <h4>First-day brief</h4>
              <p>
                <strong>{shown}</strong>, {jobTitle}. {a.label}, {DIALS.find((d) => d.key === dial)?.label}.
              </p>
              <Preview lines={lines} />
              <dl className="hire-told">
                <Told k="Get right" v={focus.trim() || 'Not said'} />
                <Told k="Never" v={avoid.trim() || 'Not said'} />
                <Told k="Working when" v={success.trim() || 'Not said'} />
              </dl>
              <p className="dept-note">
                Same job, rules, caps and approvals as any {jobTitle}. Nothing sends without your yes.
              </p>
            </section>
            {agent && (
              <label className="hire-check">
                <input type="checkbox" checked={firstDay} onChange={(e) => setFirstDay(e.target.checked)} />{' '}
                Have {shown} write you a first-day note now: who they are, how they read the job, and their
                first week
              </label>
            )}
          </div>
        )}

        <footer className="hire-foot">
          <Button variant="quiet" onClick={step ? () => setStep(step - 1) : onClose} disabled={busy}>
            {step ? 'Back' : 'Cancel'}
          </Button>
          {step > 0 && (
            <Button variant="quiet" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
          )}
          {at === 'First day' ? (
            <Button variant="primary" onClick={hire} disabled={busy || textHit || !name || Boolean(nameHit)}>
              {hiring ? `Hire ${shown}` : `Save ${shown}`}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setStep(step + 1)} disabled={blocked}>
              Next
            </Button>
          )}
          {msg && (
            <span className="dept-msg" role="status">
              {msg}
            </span>
          )}
        </footer>
      </section>
    </div>
  );
}

function Field({
  label,
  v,
  set,
  max,
  line,
}: {
  label: string;
  v: string;
  set: (s: string) => void;
  max: number;
  line?: boolean;
}) {
  const id = useId();
  return (
    <div className="hire-field">
      <label htmlFor={id}>{label}</label>
      {line ? (
        <input type="text" id={id} value={v} maxLength={max} onChange={(e) => set(e.target.value)} />
      ) : (
        <textarea id={id} value={v} maxLength={max} rows={2} onChange={(e) => set(e.target.value)} />
      )}
    </div>
  );
}

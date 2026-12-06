import { type FormEvent, useState } from 'react';
import type { Team, TeamMember, TeamMemberUpdate, TeamSetup } from '../api/types';
import { briefQuestions, mandateQuestions, personaQuestions, roleQuestions } from './setup-questions';

type Fields = Record<string, string>;
const TRAITS = ['warmth', 'formality', 'energy', 'directness', 'playfulness'] as const;
const AGE_RANGES = ['unspecified', '18–29', '30–44', '45–59', '60+'];
const PRESETS = {
  Neutral: ['3', '3', '3', '3', '2'],
  'Warm and grounded': ['5', '3', '2', '3', '2'],
  'Energetic and playful': ['4', '2', '5', '3', '5'],
  'Polished and measured': ['3', '5', '2', '4', '1'],
};
type Section = 'Business brief' | 'Role surveys' | 'Team vibe' | 'Rehearsal';
const SECTIONS: Section[] = ['Business brief', 'Role surveys', 'Team vibe', 'Rehearsal'];

function Answer({
  name,
  label,
  fields,
  max = 1500,
}: {
  name: string;
  label: string;
  fields: Fields;
  max?: number;
}) {
  return (
    <label>
      {label}
      <textarea name={name} rows={2} maxLength={max} defaultValue={fields[name] ?? ''} />
    </label>
  );
}

function styleFor(team: Team, setup: TeamSetup, role: TeamMember, key: string, includeSelf = true) {
  let current: string | null = includeSelf ? role.id : role.reports_to;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    const member = team.members.find((entry) => entry.id === current);
    const value = setup.profiles[current]?.[key];
    if (value) return { value, source: member?.title ?? 'Manager', role: current };
    current = member?.reports_to ?? null;
  }
  return {
    value:
      setup.mood[key] ??
      (key === 'age'
        ? 'unspecified'
        : (PRESETS.Neutral[TRAITS.indexOf(key as (typeof TRAITS)[number])] ?? '')),
    source: 'Business default',
    role: null,
  };
}

function sample(style: Fields) {
  const opening =
    Number(style.warmth) >= 4
      ? 'Thanks for the update.'
      : Number(style.formality) >= 4
        ? 'Here is the status.'
        : 'Team update.';
  const progress =
    Number(style.energy) >= 4
      ? 'Three tasks are done. One is left!'
      : 'Three tasks are complete. One is outstanding.';
  const request =
    Number(style.directness) >= 4
      ? 'Please confirm the delivery date today.'
      : 'Could you confirm the delivery date when you have a moment?';
  return [opening, progress, request, Number(style.playfulness) >= 4 ? 'Almost across the finish line.' : '']
    .filter(Boolean)
    .join(' ');
}

function changed(data: FormData, prior: Fields) {
  return Object.fromEntries(
    [...data].flatMap(([name, value]) => {
      const next = String(value).trim();
      return next === (prior[name] ?? '') ? [] : [[name, next || null]];
    }),
  );
}

export function TeamSetupPanel({
  team,
  setup,
  busy,
  save,
}: {
  team: Team;
  setup: TeamSetup;
  busy: boolean;
  save: (role: string, change: TeamMemberUpdate) => Promise<void>;
}) {
  const [section, setSection] = useState<Section | null>(null);
  const [roleKey, setRoleKey] = useState('ceo');
  const [notice, setNotice] = useState('');
  const active = team.members.filter((member) => member.enabled);
  const role = active.find((member) => member.id === roleKey) ?? active[0];
  const profile: Fields = role
    ? {
        ...setup.profiles[role.id],
        name: role.name === role.title ? '' : role.name,
        voice: role.voice ?? '',
      }
    : {};
  function submit(event: FormEvent<HTMLFormElement>, kind: 'brief' | 'profile', before: Fields) {
    event.preventDefault();
    const fields = changed(new FormData(event.currentTarget), before);
    setNotice(Object.keys(fields).length ? '' : 'No changes to save.');
    if (Object.keys(fields).length)
      void save(kind === 'profile' && role ? role.id : 'ceo', {
        setup: { kind, fields, revision: setup.revision },
      });
  }
  return (
    <section className="panel team-setup" aria-label={`Business setup for ${team.label}`}>
      <div className="team-actions">
        {SECTIONS.map((entry) => (
          <button
            key={entry}
            type="button"
            aria-expanded={section === entry}
            onClick={() => {
              setNotice('');
              setSection(section === entry ? null : entry);
            }}
          >
            {entry}
          </button>
        ))}
      </div>
      {notice && <p role="status">{notice}</p>}
      {section === 'Business brief' && (
        <form
          key={setup.revision}
          className="team-fields"
          onSubmit={(event) => submit(event, 'brief', setup.brief)}
        >
          <h2>Business brief</h2>
          {briefQuestions.slice(0, 4).map(([key, label]) => (
            <Answer key={key} name={key} label={label} fields={setup.brief} />
          ))}
          <details>
            <summary>Fine-tune your business brief</summary>
            {briefQuestions.slice(4).map(([key, label]) => (
              <Answer key={key} name={key} label={label} fields={setup.brief} />
            ))}
          </details>
          <button type="submit" disabled={busy}>
            Save business brief
          </button>
        </form>
      )}
      {section === 'Role surveys' &&
        (role ? (
          <div className="team-fields">
            <label>
              Team member
              <select value={role.id} onChange={(event) => setRoleKey(event.target.value)}>
                {active.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.title}
                  </option>
                ))}
              </select>
            </label>
            <form
              key={`${role.id}:${setup.revision}`}
              className="team-fields"
              onSubmit={(event) => submit(event, 'profile', profile)}
            >
              <h2>{role.title} survey</h2>
              <Answer name="name" label="What should we call this person?" fields={profile} max={40} />
              <Answer name="result" label="What first result should they own?" fields={profile} />
              <Answer name="voice" label="How should they work with you?" fields={profile} max={200} />
              <details>
                <summary>Identity and appearance</summary>
                <label>
                  Fictional age range
                  <select name="age" defaultValue={profile.age ?? ''}>
                    <option value="">
                      Inherit · {styleFor(team, setup, role, 'age', false).value} (
                      {styleFor(team, setup, role, 'age', false).source})
                    </option>
                    {AGE_RANGES.map((age) => (
                      <option key={age}>{age}</option>
                    ))}
                  </select>
                </label>
                {personaQuestions.slice(0, 7).map(([key, label]) =>
                  key === 'exactAge' ? (
                    <label key={key}>
                      {label}
                      <input type="number" name={key} min="18" max="120" defaultValue={profile[key]} />
                    </label>
                  ) : (
                    <Answer key={key} name={key} label={label} fields={profile} />
                  ),
                )}
              </details>
              <details>
                <summary>Personality and speech</summary>
                {TRAITS.map((key) => {
                  const inherited = styleFor(team, setup, role, key, false);
                  return (
                    <label key={key}>
                      <span className="team-setup-capitalize">{key}</span>
                      <select name={key} defaultValue={profile[key] ?? ''}>
                        <option value="">
                          Inherit · {inherited.value} ({inherited.source})
                        </option>
                        {[1, 2, 3, 4, 5].map((value) => (
                          <option key={value}>{value}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
                {personaQuestions.slice(7).map(([key, label]) => (
                  <Answer key={key} name={key} label={label} fields={profile} />
                ))}
              </details>
              <details>
                <summary>Mandate, authority, and evidence</summary>
                {mandateQuestions.map(([key, label]) => (
                  <Answer key={key} name={key} label={label} fields={profile} />
                ))}
              </details>
              <details>
                <summary>{role.title} questionnaire</summary>
                {(roleQuestions[role.id] ?? roleQuestions.manager ?? []).map((label, i) => (
                  <Answer key={label} label={label} name={`specific${i}`} fields={profile} />
                ))}
              </details>
              <button type="submit" disabled={busy}>
                Save role survey
              </button>
            </form>
          </div>
        ) : (
          <p>Turn on a team member to start their survey.</p>
        ))}
      {section === 'Team vibe' && (
        <MoodForm key={setup.revision} team={team} setup={setup} busy={busy} save={save} />
      )}
      {section === 'Rehearsal' && <Rehearsal team={team} setup={setup} />}
    </section>
  );
}

type SetupProps = Parameters<typeof TeamSetupPanel>[0];

function MoodForm({ team, setup, busy, save }: SetupProps) {
  const [draft, setDraft] = useState<Fields>(() => ({
    ...Object.fromEntries(TRAITS.map((key, i) => [key, PRESETS.Neutral[i] ?? '3'])),
    age: 'unspecified',
    art: '',
    ...setup.mood,
  }));
  const [include, setInclude] = useState<string[]>([]);
  const active = team.members.filter((member) => member.enabled);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData();
    for (const [key, value] of Object.entries(draft)) data.set(key, value);
    const fields = changed(data, include.length ? {} : setup.mood);
    if (Object.keys(fields).length)
      void save('ceo', { setup: { kind: 'mood', revision: setup.revision, fields, include } });
  }
  return (
    <form className="team-fields" onSubmit={submit}>
      <h2>Team vibe</h2>
      <label>
        Starting mood
        <select
          defaultValue=""
          onChange={(event) => {
            const values = PRESETS[event.target.value as keyof typeof PRESETS];
            if (values)
              setDraft((current) => ({
                ...current,
                ...Object.fromEntries(TRAITS.map((key, i) => [key, values[i] ?? '3'])),
              }));
          }}
        >
          <option value="">Choose a preset</option>
          {Object.keys(PRESETS).map((preset) => (
            <option key={preset}>{preset}</option>
          ))}
        </select>
      </label>
      <label>
        Default fictional age range
        <select value={draft.age} onChange={(event) => setDraft({ ...draft, age: event.target.value })}>
          {AGE_RANGES.map((age) => (
            <option key={age}>{age}</option>
          ))}
        </select>
      </label>
      <label>
        Art direction
        <input
          value={draft.art}
          maxLength={1500}
          onChange={(event) => setDraft({ ...draft, art: event.target.value })}
        />
      </label>
      {TRAITS.map((key) => (
        <label key={key}>
          <span className="team-setup-capitalize">{key}</span>
          <select value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}>
            {[1, 2, 3, 4, 5].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
      ))}
      <details>
        <summary>Also replace selected personal overrides</summary>
        <p>
          Custom settings stay in place unless selected. A selected exact fictional age can be replaced by the
          new range.
        </p>
        {active
          .filter(({ id }) => [...TRAITS, 'age', 'art', 'exactAge'].some((key) => setup.profiles[id]?.[key]))
          .map(({ id, title }) => (
            <label key={id} className="team-setup-check">
              <input
                type="checkbox"
                checked={include.includes(id)}
                onChange={(event) => {
                  setInclude((current) =>
                    event.target.checked ? [...current, id] : current.filter((entry) => entry !== id),
                  );
                }}
              />
              {title}
            </label>
          ))}
      </details>
      <div aria-live="polite">
        <p>
          Default fictional age: {setup.mood.age ?? 'unspecified'} → {draft.age}
        </p>
        {active.slice(0, 2).map((role) => {
          const before: Fields = {};
          const after: Fields = {};
          for (const key of TRAITS) {
            const effective = styleFor(team, setup, role, key);
            before[key] = effective.value;
            after[key] =
              (!effective.role || include.includes(effective.role) ? draft[key] : effective.value) ?? '';
          }
          return (
            <div key={role.id}>
              <strong>{role.title}</strong>
              <p>Before — {sample(before)}</p>
              <p>After — {sample(after)}</p>
            </div>
          );
        })}
      </div>
      <div className="team-actions">
        <button type="submit" disabled={busy}>
          Apply team vibe
        </button>
        {setup.can_undo && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void save('ceo', {
                setup: { kind: 'undo', revision: setup.revision },
              })
            }
          >
            Undo mood change
          </button>
        )}
      </div>
    </form>
  );
}

function Rehearsal({ team, setup }: { team: Team; setup: TeamSetup }) {
  const [caseload, setCaseload] = useState('');
  const objectives = {
    ceo: 'Check priority against the business goal and record the decision.',
    coo: 'Identify the workflow, source records, and next handoff.',
    cfo: 'Check any proposed spend against approved limits.',
  };
  return (
    <form
      className="team-fields"
      onSubmit={(event) => {
        event.preventDefault();
        setCaseload(String(new FormData(event.currentTarget).get('case') ?? '').trim());
      }}
    >
      <h2>Rehearsal</h2>
      <p>Preview a handoff using a sample case. This simulation takes no live action.</p>
      <label>
        Sample case
        <textarea name="case" required maxLength={1500} defaultValue={setup.brief.handoff} />
      </label>
      <button type="submit">Preview rehearsal</button>
      {caseload && (
        <div aria-live="polite">
          <p>{caseload}</p>
          <ol>
            {Object.entries(objectives).map(([id, fallback]) => {
              const role = team.members.find((entry) => entry.id === id && entry.enabled);
              return (
                <li key={id}>
                  {role
                    ? `${role.name}: ${setup.profiles[id]?.result ?? fallback}`
                    : `Assign coverage for ${id.toUpperCase()}.`}
                </li>
              );
            })}
          </ol>
          <p>Approval to confirm: {setup.brief.authority ?? 'Confirm who can approve any live action.'}</p>
        </div>
      )}
    </form>
  );
}

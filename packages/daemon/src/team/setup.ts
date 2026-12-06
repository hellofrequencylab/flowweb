import type { Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';

const KEY = 'team_setup';
const MOOD = ['warmth', 'formality', 'energy', 'directness', 'playfulness', 'age', 'art'];
const AGES = new Set(['unspecified', '18–29', '30–44', '45–59', '60+']);
const BRIEF = new Set([
  'offer',
  'goal',
  'handoff',
  'mood',
  'journey',
  'values',
  'sources',
  'authority',
  'updates',
  'brand',
]);
const PROFILE = new Set([
  ...MOOD,
  'name',
  'voice',
  'result',
  'pronunciation',
  'exactAge',
  'pronouns',
  'identity',
  'language',
  'visual',
  'visibility',
  'traits',
  'speech',
  'disagreement',
  'decisions',
  'checkins',
  'context',
  'scope',
  'success',
  'ownership',
  'sources',
  'limits',
  'coverage',
  'examples',
  'scenario',
  'specific0',
  'specific1',
  'specific2',
  'specific3',
]);
type Fields = Record<string, string>;
type Snapshot = { mood: Fields; profiles: Record<string, Fields> };
type Setup = Snapshot & { revision: number; brief: Fields; undo?: Snapshot };

export class TeamSetupError extends Error {}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stored(reader: Reader): Record<string, Setup> {
  const row = reader.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [KEY]);
  return row ? (JSON.parse(row.value) as Record<string, Setup>) : {};
}

const EMPTY: Setup = { revision: 0, brief: {}, mood: {}, profiles: {} };

export function setupView(reader: Reader, teams: string[]) {
  const all = stored(reader);
  return new Map(
    teams.map((key) => {
      const current = Object.hasOwn(all, key) ? all[key]! : EMPTY;
      return [
        key,
        {
          revision: current.revision,
          brief: current.brief,
          mood: current.mood,
          profiles: current.profiles,
          can_undo: current.undo !== undefined,
        },
      ];
    }),
  );
}

function fields(value: unknown, allowed: Set<string>, mood: boolean) {
  const input = record(value);
  if (!input || !Object.keys(input).length) throw new TeamSetupError('Send at least one setup field.');
  const patch: Record<string, string | null> = {};
  for (const [key, raw] of Object.entries(input)) {
    const limit = key === 'name' ? 40 : key === 'voice' ? 200 : 1500;
    if (!allowed.has(key) || (raw !== null && (typeof raw !== 'string' || raw.length > limit)))
      throw new TeamSetupError('Unknown or invalid setup field.');
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (mood && text && MOOD.includes(key)) {
      if (key === 'age' && !AGES.has(text)) throw new TeamSetupError('Choose a fictional age range.');
      if (key !== 'art' && key !== 'age' && !/^[1-5]$/.test(text))
        throw new TeamSetupError('Choose a mood value from 1 to 5.');
    }
    if (key === 'exactAge' && text && (!/^\d+$/.test(text) || Number(text) < 18 || Number(text) > 120))
      throw new TeamSetupError('Choose an adult fictional age from 18 to 120.');
    patch[key] = text || null;
  }
  return patch;
}

function applyPatch(current: Fields, patch: Record<string, string | null>): Fields {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

export function saveTeamSetup(
  writer: Writer,
  team: string,
  role: string,
  body: unknown,
  activeRoles: Set<string>,
  syncIdentity: (writer: Writer, patch: Record<string, string | null>) => void,
) {
  const input = record(body);
  if (!input || Object.keys(input).some((key) => !['kind', 'fields', 'include', 'revision'].includes(key)))
    throw new TeamSetupError('Send a valid setup change.');
  const { kind, revision } = input;
  if (kind !== 'brief' && kind !== 'profile' && kind !== 'mood' && kind !== 'undo')
    throw new TeamSetupError('Unknown setup action.');
  if (kind === 'profile' && !activeRoles.has(role)) throw new TeamSetupError('Choose an active role.');
  if (kind !== 'mood' && 'include' in input)
    throw new TeamSetupError('Select overrides only for mood changes.');
  const include = input.include ?? [];
  if (
    !Array.isArray(include) ||
    include.length > activeRoles.size ||
    include.some((id) => typeof id !== 'string' || !activeRoles.has(id))
  )
    throw new TeamSetupError('Choose active roles on this team.');
  if (kind === 'undo' && 'fields' in input) throw new TeamSetupError('Undo does not take new values.');
  const patch =
    kind === 'undo'
      ? {}
      : fields(
          input.fields,
          kind === 'brief' ? BRIEF : kind === 'profile' ? PROFILE : new Set(MOOD),
          kind !== 'brief',
        );

  return writer.transaction((tx) => {
    const all = stored(tx);
    const current = Object.hasOwn(all, team) ? all[team]! : EMPTY;
    if (revision !== current.revision) throw new TeamSetupError('Team setup changed. Refresh and try again.');
    const next: Setup = { ...current, revision: current.revision + 1 };
    if (kind === 'brief') next.brief = applyPatch(current.brief, patch);
    if (kind === 'profile') {
      const identity: Record<string, string | null> = {};
      const survey = { ...patch };
      for (const field of ['name', 'voice']) {
        if (!Object.hasOwn(survey, field)) continue;
        identity[field] = survey[field] ?? null;
        delete survey[field];
      }
      if (Object.keys(identity).length) syncIdentity(tx, identity);
      const before = Object.hasOwn(current.profiles, role) ? current.profiles[role]! : {};
      next.profiles = { ...current.profiles, [role]: applyPatch(before, survey) };
      delete next.undo;
    }
    if (kind === 'mood') {
      next.undo = { mood: current.mood, profiles: current.profiles };
      next.mood = applyPatch(current.mood, patch);
      next.profiles = { ...current.profiles };
      for (const id of new Set(include as string[])) {
        if (!Object.hasOwn(current.profiles, id)) continue;
        const profile = current.profiles[id]!;
        const replacement = Object.fromEntries(
          Object.entries(patch).filter(([key]) => Object.hasOwn(profile, key)),
        );
        if (Object.hasOwn(patch, 'age') && profile.exactAge) {
          replacement.exactAge = null;
          replacement.age = patch.age ?? null;
        }
        next.profiles[id] = applyPatch(profile, replacement);
      }
    }
    if (kind === 'undo') {
      if (!current.undo) throw new TeamSetupError('There is no mood change to undo.');
      next.mood = current.undo.mood;
      next.profiles = current.undo.profiles;
      delete next.undo;
    }

    const actor = ownerActor(tx);
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [KEY, JSON.stringify({ ...all, [team]: next }), 'Business and role setup', actor.id],
    );
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: actor.kind,
      actor_id: actor.id,
      idempotency_key: `${KEY}:${team}:${next.revision}`,
      payload: { setting: KEY, version: next.revision, team, change: kind },
    });
    return { changed: true };
  });
}

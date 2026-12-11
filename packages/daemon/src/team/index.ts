// The Owner's agent teams (FW-C-123): one 'main' team, whose CEO is the owner's primary agent
// (Kevin by default), plus one team per project brand with that business's own CEO. The roster is
// fixed code (roles.ts); settings('team') keeps only the Owner's renames and voices, per team.
// A member is working while one of its flows is on, a chief while one of its managers is, the CEO
// and COO always; everyone else is on the bench until their department opens.

import { SCREEN_WORDS, screenName, screenText } from '@fw/contracts/screen';
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { CEO_PRESETS, PERSONAL, ROLES, type Role } from './roles.ts';
import { saveTeamSetup, setupView, TeamSetupError } from './setup.ts';

export { ROLES } from './roles.ts';
export const TEAM_SETTINGS_KEY = 'team';
export const MAX_NAME = 40;
export const MAX_VOICE = 200;

/** FW-C-241: a seat's name may not be a slur or a real public figure; its voice and title may not hold a slur. */
function screen(field: string, value: string) {
  const hit = field === 'name' ? screenName(value) : screenText(value);
  if (hit) throw new TeamError('INVALID', SCREEN_WORDS[hit]);
}

type Override = { name?: string; voice?: string };
export interface TeamSettings {
  version: 1;
  teams: Record<string, Record<string, Override>>;
}

export interface Member extends Role {
  default_name: string;
  default_voice: string | null;
  status: 'working' | 'bench';
}
export interface Team {
  key: string;
  brand: string | null;
  label: string;
  members: Member[];
}

export class TeamError extends Error {
  readonly code: 'NOT_FOUND' | 'INVALID';
  constructor(code: 'NOT_FOUND' | 'INVALID', message: string) {
    super(message);
    this.code = code;
  }
}

const parse = (v: unknown): Record<string, unknown> | null => {
  if (typeof v !== 'string') return null;
  try {
    const o = JSON.parse(v);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
};
const setting = (r: Reader, key: string) =>
  parse(r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])?.value);

export function readTeamSettings(r: Reader): TeamSettings {
  const teams: TeamSettings['teams'] = {};
  const raw = (setting(r, TEAM_SETTINGS_KEY)?.teams ?? {}) as Record<string, Record<string, unknown>>;
  for (const [t, members] of Object.entries(raw)) {
    if (!members || typeof members !== 'object') continue;
    for (const [id, o] of Object.entries(members)) {
      const v = (o ?? {}) as Record<string, unknown>;
      const out: Override = {};
      if (typeof v.name === 'string') out.name = v.name;
      if (typeof v.voice === 'string') out.voice = v.voice;
      if (out.name === undefined && out.voice === undefined) continue;
      teams[t] = { ...(teams[t] ?? {}), [id]: out };
    }
  }
  return { version: 1, teams };
}

/** The distinct project brands, in the case first seen, sorted. */
export function brandsOf(r: Reader): string[] {
  const labels = setting(r, 'project_labels') ?? {};
  const seen = new Map<string, string>();
  for (const v of Object.values(labels)) {
    const b = (v as { brand?: unknown })?.brand;
    if (typeof b === 'string' && b.trim()) {
      const k = teamKeyOf(b);
      if (k && k !== 'main' && !seen.has(k)) seen.set(k, b.trim());
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Flows turned on and not archived; a copy (base--slug) counts as its base flow. */
export function enabledFlowsOf(r: Reader): string[] {
  const flows = (setting(r, 'supervisor')?.flows ?? {}) as Record<
    string,
    { enabled?: unknown; archived?: unknown }
  >;
  const on = new Set<string>();
  for (const [k, v] of Object.entries(flows))
    if (v?.enabled === true && v?.archived !== true) on.add(k.split('--')[0] as string);
  return [...on];
}

export const teamKeyOf = (brand: string) =>
  brand
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

function statuses(enabled: Set<string>): Map<string, 'working' | 'bench'> {
  const out = new Map<string, 'working' | 'bench'>();
  for (const r of ROLES) out.set(r.id, r.flows.some((f) => enabled.has(f)) ? 'working' : 'bench');
  out.set('ceo', 'working');
  out.set('coo', 'working');
  const anyOn = enabled.size > 0;
  for (const r of ROLES) {
    if (r.level === 'staff' || r.level === 'building')
      out.set(r.id, anyOn || r.level === 'building' ? 'working' : 'bench');
    if (r.level === 'exec' && r.id !== 'coo')
      out.set(
        r.id,
        ROLES.some((m) => m.reports_to === r.id && m.level === 'manager' && out.get(m.id) === 'working')
          ? 'working'
          : 'bench',
      );
  }
  return out;
}

export function teamView(
  settings: Partial<TeamSettings>,
  brands: string[],
  enabledFlows: string[] = [],
): { teams: Team[] } {
  const status = statuses(new Set(enabledFlows));
  const make = (key: string, brand: string | null): Team => {
    const over = settings.teams?.[key] ?? {};
    const members = ROLES.map((r): Member => {
      const base: Role = r.level === 'ceo' && brand ? { ...r, ...CEO_PRESETS[key] } : r;
      const o = over[r.id] ?? {};
      return {
        ...base,
        flows: [...base.flows],
        name: o.name ?? base.name,
        voice: o.voice ?? base.voice,
        default_name: base.name,
        default_voice: base.voice,
        status: status.get(r.id) ?? 'bench',
      };
    });
    return { key, brand, label: brand ?? 'Your team', members };
  };
  return { teams: [make('main', null), ...brands.map((b) => make(teamKeyOf(b), b))] };
}

/** The Owner renames an agent or changes its voice: a string sets it, null restores the default. */
function setLegacyMember(w: Writer, team: string, role: string, body: Record<string, unknown>) {
  const keys = new Set(['main', ...brandsOf(w).map(teamKeyOf)]);
  if (!keys.has(team)) throw new TeamError('NOT_FOUND', `no team named ${team}`);
  if (!ROLES.some((r) => r.id === role)) throw new TeamError('NOT_FOUND', `no agent named ${role}`);
  if (!PERSONAL.has(role))
    throw new TeamError('INVALID', `${role} is part of the building and has no name to change`);
  const change: { name?: string | null; voice?: string | null } = {};
  for (const [f, max] of [
    ['name', MAX_NAME],
    ['voice', MAX_VOICE],
  ] as const) {
    if (!(f in body)) continue;
    const v = body[f];
    if (v === null) change[f] = null;
    else if (typeof v === 'string' && v.trim() && v.trim().length <= max) {
      screen(f, v.trim());
      change[f] = v.trim();
    } else throw new TeamError('INVALID', `${f} must be text of 1 to ${max} characters, or null`);
  }
  if (!Object.keys(change).length) throw new TeamError('INVALID', 'send name or voice');

  return w.transaction((tx) => {
    const s = readTeamSettings(tx);
    const cur = { ...(s.teams[team]?.[role] ?? {}) };
    for (const [f, v] of Object.entries(change) as ['name' | 'voice', string | null][]) {
      if (v === null) delete cur[f];
      else cur[f] = v;
    }
    const before = JSON.stringify(s.teams[team]?.[role] ?? {});
    if (JSON.stringify(cur) === before) return { changed: false };
    s.teams[team] = s.teams[team] ?? {};
    const t = s.teams[team];
    if (cur.name === undefined && cur.voice === undefined) delete t[role];
    else t[role] = cur;
    let by: { kind: ActorKind; id: string };
    try {
      by = ownerActor(tx);
    } catch {
      by = { kind: 'system', id: 'fwd' };
    }
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [TEAM_SETTINGS_KEY, JSON.stringify(s), "The Owner's names and voices for their agent teams", by.id],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      TEAM_SETTINGS_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: by.kind,
      actor_id: by.id,
      idempotency_key: `${TEAM_SETTINGS_KEY}:${version}`,
      payload: { setting: TEAM_SETTINGS_KEY, version, team, role, ...change },
    });
    return { changed: true };
  });
}

const MEMBERSHIP_KEY = 'team_membership';
const MEMBER_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CORE = new Map([
  ['ceo', 'CEO'],
  ['coo', 'COO'],
  ['cfo', 'CFO'],
  ['cmo', 'CMO'],
  ['cro', 'CRO'],
  ['cco', 'CCO'],
  ['cto', 'CTO'],
]);
const DEFAULT_ENABLED = new Set(['ceo', 'coo', 'cfo']);

type Membership = {
  title?: string;
  enabled?: boolean;
  reports_to?: string | null;
  theme?: string | null;
};
type MembershipSettings = Record<string, Record<string, Membership>>;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const own = <T>(record: Record<string, T>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function membershipOf(r: Reader): MembershipSettings {
  return (object(setting(r, MEMBERSHIP_KEY)?.teams) ?? {}) as MembershipSettings;
}

function roster(store: MembershipSettings, key: string, overrides: TeamSettings['teams'][string]) {
  const members = own(store, key) ?? {};
  const ids = new Set([...CORE.keys(), ...Object.keys(members)]);
  return [...ids].map((id) => {
    const saved = own(members, id);
    const title = CORE.get(id) ?? saved?.title ?? id;
    const legacy = own(overrides, id);
    return {
      id,
      title,
      name: legacy?.name ?? title,
      voice: legacy?.voice ?? null,
      enabled: saved?.enabled ?? DEFAULT_ENABLED.has(id),
      reports_to: saved?.reports_to ?? null,
      theme: saved?.theme ?? null,
    };
  });
}

function membershipBrands(r: Reader): string[] {
  const labels = setting(r, 'project_labels') ?? {};
  const distinct = new Map<string, Set<string>>();
  for (const value of Object.values(labels)) {
    const brand = object(value)?.brand;
    if (typeof brand !== 'string' || !brand.trim()) continue;
    const key = teamKeyOf(brand);
    const names = distinct.get(key) ?? new Set<string>();
    names.add(brand.trim().toLowerCase());
    distinct.set(key, names);
  }
  return brandsOf(r).filter((brand) => distinct.get(teamKeyOf(brand))?.size === 1);
}

function setupKeys(r: Reader, brands: string[]) {
  const keys = new Map([['main', 'main']]);
  const valid = new Set(brands.map(teamKeyOf));
  const labels = setting(r, 'project_labels') ?? {};
  for (const [project, value] of Object.entries(labels)) {
    const brand = object(value)?.brand;
    const key = typeof brand === 'string' ? teamKeyOf(brand) : '';
    if (valid.has(key) && !keys.has(key)) keys.set(key, `project:${project}`);
  }
  return keys;
}

export function membershipView(r: Reader) {
  const store = membershipOf(r);
  const overrides = readTeamSettings(r).teams;
  const owners = setting(r, 'team_flow_ownership') ?? {};
  const brands = membershipBrands(r);
  const identities = setupKeys(r, brands);
  const setups = setupView(r, [...identities.values()]);
  const make = (key: string, brand: string | null) => ({
    key,
    brand,
    label: brand ?? 'Your team',
    setup: setups.get(identities.get(key) ?? key),
    members: roster(store, key, own(overrides, key) ?? {}).map((role) => ({
      ...role,
      flows: Object.entries(owners).flatMap(([flow, value]) => {
        const owner = object(value);
        return owner?.team === key && owner.role === role.id ? [flow] : [];
      }),
    })),
  });
  return {
    teams: [make('main', null), ...brands.map((brand) => make(teamKeyOf(brand), brand))],
  };
}

export function setTeamMember(w: Writer, team: string, role: string, body: Record<string, unknown>) {
  const identity = setupKeys(w, membershipBrands(w)).get(team);
  if (!identity || !MEMBER_KEY.test(role)) throw new TeamError('NOT_FOUND', 'Unknown team or role');
  if ('setup' in body) {
    if (Object.keys(body).length !== 1) throw new TeamError('INVALID', 'Send one setup change');
    const members = roster(membershipOf(w), team, {});
    const active = new Set(members.filter((member) => member.enabled).map((member) => member.id));
    try {
      return saveTeamSetup(w, identity, role, body.setup, active, (tx, patch) =>
        updateMembership(tx, team, role, { settings: patch }),
      );
    } catch (error) {
      if (error instanceof TeamSetupError) throw new TeamError('INVALID', error.message);
      throw error;
    }
  }
  const fields = ['title', 'enabled', 'reports_to', 'settings', 'name', 'voice'];
  if (!Object.keys(body).length || Object.keys(body).some((key) => !fields.includes(key)))
    throw new TeamError('INVALID', 'Send a supported member update');
  if (!['title', 'enabled', 'reports_to', 'settings'].some((key) => key in body)) {
    const members = own(membershipOf(w), team) ?? {};
    return CORE.has(role) || !Object.hasOwn(members, role)
      ? setLegacyMember(w, team, role, body)
      : updateMembership(w, team, role, { settings: body });
  }
  if ('name' in body || 'voice' in body)
    throw new TeamError('INVALID', 'Use the settings object for profile changes');
  return updateMembership(w, team, role, body);
}

function updateMembership(w: Writer, team: string, role: string, body: Record<string, unknown>) {
  return w.transaction((tx) => {
    const store = membershipOf(tx);
    const existing = own(store, team) ?? {};
    const previous = own(existing, role);
    const custom = !CORE.has(role);
    if (custom && !previous && !('title' in body)) throw new TeamError('NOT_FOUND', 'Unknown role');
    if (
      'title' in body &&
      (!custom || typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 80)
    )
      throw new TeamError('INVALID', 'Use a custom role title of 1 to 80 characters');
    if ('enabled' in body && typeof body.enabled !== 'boolean')
      throw new TeamError('INVALID', 'Enabled must be a boolean');
    if (
      'reports_to' in body &&
      body.reports_to !== null &&
      (typeof body.reports_to !== 'string' || !MEMBER_KEY.test(body.reports_to))
    )
      throw new TeamError('INVALID', 'Choose a role on this team or no manager');

    if (typeof body.title === 'string') screen('title', body.title.trim());
    const next: Membership = { ...previous };
    if (typeof body.title === 'string') next.title = body.title.trim();
    if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
    if ('reports_to' in body) next.reports_to = body.reports_to as string | null;
    const profiles = readTeamSettings(tx);
    const teamProfiles = own(profiles.teams, team) ?? {};
    const priorProfile = own(teamProfiles, role);
    const profile = { ...priorProfile };
    if ('settings' in body) {
      const settings = object(body.settings);
      if (
        !(next.enabled ?? DEFAULT_ENABLED.has(role)) ||
        !settings ||
        !Object.keys(settings).length ||
        Object.keys(settings).some((key) => !['name', 'voice', 'theme'].includes(key))
      )
        throw new TeamError('INVALID', 'Choose settings for an enabled role');
      for (const [field, limit] of [
        ['name', MAX_NAME],
        ['voice', MAX_VOICE],
        ['theme', 80],
      ] as const) {
        if (!(field in settings)) continue;
        const value = settings[field];
        if (value !== null && (typeof value !== 'string' || !value.trim() || value.trim().length > limit))
          throw new TeamError('INVALID', `${field} must be text of 1 to ${limit} characters, or null`);
        if (typeof value === 'string') screen(field, value.trim());
        if (field === 'theme') next.theme = typeof value === 'string' ? value.trim() : null;
        else if (typeof value === 'string') profile[field] = value.trim();
        else delete profile[field];
      }
    }

    const updated = { ...store, [team]: { ...existing, [role]: next } };
    const byId = new Map(roster(updated, team, teamProfiles).map((entry) => [entry.id, entry]));
    const visited = new Set([role]);
    let manager = next.reports_to;
    while (manager) {
      const entry = byId.get(manager);
      if (!entry || visited.has(manager))
        throw new TeamError('INVALID', 'Reporting lines must stay within the team without cycles');
      visited.add(manager);
      manager = entry.reports_to;
    }
    const membershipChanged = JSON.stringify(next) !== JSON.stringify(previous ?? {});
    const profileChanged = JSON.stringify(profile) !== JSON.stringify(priorProfile ?? {});
    if (!membershipChanged && !profileChanged) return { changed: false };

    let actor: { kind: ActorKind; id: string };
    try {
      actor = ownerActor(tx);
    } catch {
      actor = { kind: 'system', id: 'fwd' };
    }
    const write = (key: string, value: object) => {
      tx.run(
        `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
           updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        [key, JSON.stringify(value), 'Agent team configuration', actor.id],
      );
      const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
        key,
      ])!.version;
      tx.appendEvent({
        type: 'system.config_changed',
        actor_kind: actor.kind,
        actor_id: actor.id,
        idempotency_key: `${key}:${version}`,
        payload: { setting: key, version, team, role },
      });
    };
    if (membershipChanged) write(MEMBERSHIP_KEY, { teams: updated });
    if (profileChanged) {
      profiles.teams = { ...profiles.teams, [team]: { ...teamProfiles, [role]: profile } };
      write(TEAM_SETTINGS_KEY, profiles);
    }
    return { changed: true };
  });
}

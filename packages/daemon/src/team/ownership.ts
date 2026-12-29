import type { Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { membershipView, TeamError } from './index.ts';

export const FLOW_OWNERSHIP_KEY = 'team_flow_ownership';

export interface FlowOwner {
  team: string;
  role: string;
}

export function readFlowOwners(reader: Reader): Record<string, FlowOwner> {
  const row = reader.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [FLOW_OWNERSHIP_KEY]);
  if (!row) return {};
  const parsed: unknown = JSON.parse(row.value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Invalid flow ownership configuration');
  for (const owner of Object.values(parsed)) {
    if (!owner || typeof owner.team !== 'string' || typeof owner.role !== 'string')
      throw new Error('Invalid flow owner');
  }
  return parsed as Record<string, FlowOwner>;
}

/**
 * Why each flow is held for its owner. `flowKeys` are the flows being asked about. Every flow has a
 * responsible member who must be available (Aikido 1579651724):
 * - once any flow has an owner, the rule is in use, and a flow nobody was assigned is held;
 * - with no assignments at all, the Owner's own seat (the CEO on the main team) answers for every
 *   flow, so turning that seat off holds them all. It used to let every flow through.
 */
export function flowOwnerHolds(reader: Reader, flowKeys: readonly string[] = []) {
  const owners = readFlowOwners(reader);
  const holds = new Map<string, string>();
  const teams = new Map(membershipView(reader).teams.map((team) => [team.key, team]));
  if (Object.keys(owners).length === 0) {
    const ceo = teams.get('main')?.members.find((member) => member.id === 'ceo');
    if (!ceo?.enabled)
      for (const key of flowKeys)
        holds.set(key, 'Nobody is responsible for this flow: the CEO seat is off. Assign an owner first.');
    return holds;
  }
  for (const key of flowKeys)
    if (!Object.hasOwn(owners, key))
      holds.set(key, 'This flow has no responsible member yet. Assign one first.');
  for (const [key, owner] of Object.entries(owners)) {
    const role = teams.get(owner.team)?.members.find((member) => member.id === owner.role);
    if (!role) holds.set(key, 'This flow needs an available owner on its business team.');
    else if (!role.enabled) holds.set(key, `The assigned role (${role.title}) is off.`);
  }
  return holds;
}

export function assignFlowOwner(writer: Writer, key: string, owner: FlowOwner) {
  return writer.transaction((tx) => {
    const valid = membershipView(tx)
      .teams.find((team) => team.key === owner.team)
      ?.members.some((role) => role.id === owner.role);
    if (!valid) throw new TeamError('NOT_FOUND', 'Choose a role on the selected business team');
    const assignments = readFlowOwners(tx);
    const previous = Object.hasOwn(assignments, key) ? assignments[key] : undefined;
    if (previous?.team === owner.team && previous.role === owner.role) return { changed: false };
    const actor = ownerActor(tx);
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [
        FLOW_OWNERSHIP_KEY,
        JSON.stringify({ ...assignments, [key]: owner }),
        'Business flow ownership',
        actor.id,
      ],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      FLOW_OWNERSHIP_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: actor.kind,
      actor_id: actor.id,
      idempotency_key: `${FLOW_OWNERSHIP_KEY}:${version}`,
      payload: { setting: FLOW_OWNERSHIP_KEY, version, flow: key, ...owner },
    });
    return { changed: true };
  });
}

// FW-C-229: who holds a seat. A seat can be held by an AI agent (the default), a person in the room, a remote
// person or an outside firm. It is a label on the seat, kept in settings('office_seats') (no schema change, each
// change appends system.config_changed), and rides POST /v1/team/{team}/{role} { holder }. Changing who holds a
// seat never changes the job, its rules, caps or approvals: nothing else reads it.
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { TeamError } from '../team/index.ts';

export const SEATS_KEY = 'office_seats';
export const HOLDERS = ['agent', 'person', 'remote', 'firm'] as const;
export type Holder = (typeof HOLDERS)[number];

export function readHolders(r: Reader): Record<string, Record<string, Holder>> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SEATS_KEY])?.value;
  try {
    const teams = v ? (JSON.parse(v) as { teams?: unknown }).teams : null;
    return teams && typeof teams === 'object' && !Array.isArray(teams)
      ? (teams as Record<string, Record<string, Holder>>)
      : {};
  } catch {
    return {};
  }
}

export function setHolder(w: Writer, team: string, role: string, holder: unknown): { changed: boolean } {
  if (typeof holder !== 'string' || !(HOLDERS as readonly string[]).includes(holder))
    throw new TeamError('INVALID', 'A seat is held by an agent, a person, a remote person or a firm');
  return w.transaction((tx) => {
    const teams = readHolders(tx);
    const cur = teams[team]?.[role] ?? 'agent';
    if (cur === holder) return { changed: false };
    const mine = { ...(teams[team] ?? {}) };
    if (holder === 'agent') delete mine[role];
    else mine[role] = holder as Holder;
    const next = { ...teams, [team]: mine };
    let by: { kind: ActorKind; id: string };
    try {
      by = ownerActor(tx);
    } catch {
      by = { kind: 'system', id: 'fwd' };
    }
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [SEATS_KEY, JSON.stringify({ teams: next }), 'Who holds each seat in the Office', by.id],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      SEATS_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: by.kind,
      actor_id: by.id,
      idempotency_key: `${SEATS_KEY}:${version}`,
      payload: { setting: SEATS_KEY, version, team, role, holder },
    });
    return { changed: true };
  });
}

// FW-C-230: where a seat sits and which apps it may use. A seat the Owner adds to Shared Staff helps every
// office instead of one department; apps name the FlowWeb apps its work can go to (Writer's Block for now).
// Kept in settings('office_seat_info') beside the holders, and rides POST /v1/team/{team}/{role} { seat }.
// Like the holder, it never widens what an agent may do on its own: an app only offers a place for the
// Owner to open the seat's finished work.
export const SEAT_INFO_KEY = 'office_seat_info';
export const ROOMS = ['staff'] as const;
export const APPS = ['writers-block'] as const;
export type SeatInfo = { room?: (typeof ROOMS)[number]; apps?: (typeof APPS)[number][] };

export function readSeatInfo(r: Reader): Record<string, Record<string, SeatInfo>> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [SEAT_INFO_KEY])?.value;
  try {
    const teams = v ? (JSON.parse(v) as { teams?: unknown }).teams : null;
    return teams && typeof teams === 'object' && !Array.isArray(teams)
      ? (teams as Record<string, Record<string, SeatInfo>>)
      : {};
  } catch {
    return {};
  }
}

/** Sets { room?: 'staff' | null, apps?: string[] } for one seat. Throws TeamError INVALID on anything else. */
export function setSeatInfo(w: Writer, team: string, role: string, seat: unknown): { changed: boolean } {
  const s =
    seat && typeof seat === 'object' && !Array.isArray(seat) ? (seat as Record<string, unknown>) : null;
  const bad = () => new TeamError('INVALID', "Send a seat's room (staff or null) and its apps");
  if (!s || !Object.keys(s).length || Object.keys(s).some((k) => k !== 'room' && k !== 'apps')) throw bad();
  if ('room' in s && s.room !== null && !(ROOMS as readonly unknown[]).includes(s.room)) throw bad();
  if (
    'apps' in s &&
    (!Array.isArray(s.apps) ||
      s.apps.length > APPS.length ||
      s.apps.some((a) => !(APPS as readonly unknown[]).includes(a)))
  )
    throw bad();
  return w.transaction((tx) => {
    const teams = readSeatInfo(tx);
    const cur: SeatInfo = { ...(teams[team]?.[role] ?? {}) };
    const next: SeatInfo = { ...cur };
    if ('room' in s) {
      if (s.room === null) delete next.room;
      else next.room = s.room as SeatInfo['room'];
    }
    if ('apps' in s) {
      const apps = [...new Set(s.apps as SeatInfo['apps'])];
      if (apps.length) next.apps = apps;
      else delete next.apps;
    }
    if (JSON.stringify(next) === JSON.stringify(cur)) return { changed: false };
    const mine = { ...(teams[team] ?? {}) };
    if (Object.keys(next).length) mine[role] = next;
    else delete mine[role];
    let by: { kind: ActorKind; id: string };
    try {
      by = ownerActor(tx);
    } catch {
      by = { kind: 'system', id: 'fwd' };
    }
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [
        SEAT_INFO_KEY,
        JSON.stringify({ teams: { ...teams, [team]: mine } }),
        'Where each Office seat sits and which apps it may use',
        by.id,
      ],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      SEAT_INFO_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: by.kind,
      actor_id: by.id,
      idempotency_key: `${SEAT_INFO_KEY}:${version}`,
      payload: { setting: SEAT_INFO_KEY, version, team, role, ...next },
    });
    return { changed: true };
  });
}

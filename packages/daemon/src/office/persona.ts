// FW-C-241: the personality the Owner crafts for a seat when they hire it: one of 12 archetypes, a dial
// (Straight, House, Theatrical), an optional catchphrase and pet peeve, and a short hiring interview (what to get
// right, what never to do, how the Owner will know it works). Kept in settings('office_personas') (no schema
// change; each change appends system.config_changed) and rides POST /v1/team/{team}/{role} { persona }.
// A persona is owner-facing only: the seat's agent may let it colour its note to the Owner, never customer text,
// and it never changes the seat's job, rules, caps or approvals. Free text is screened for slurs.

import { ARCHETYPE_KEYS, DIALS, type Dial, PERSONA_LIMITS, type Persona } from '@fw/contracts/persona';
import { SCREEN_WORDS, screenText } from '@fw/contracts/screen';
import type { ActorKind, Reader, Writer } from '@fw/eventlog';
import { ownerActor } from '@fw/ledger';
import { TeamError } from '../team/index.ts';

export const PERSONAS_KEY = 'office_personas';
const TEXT = Object.keys(PERSONA_LIMITS) as (keyof typeof PERSONA_LIMITS)[];
const FIELDS = new Set(['archetype', 'dial', 'hired', ...TEXT]);

export function readPersonas(r: Reader): Record<string, Record<string, Persona>> {
  const v = r.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [PERSONAS_KEY])?.value;
  try {
    const teams = v ? (JSON.parse(v) as { teams?: unknown }).teams : null;
    return teams && typeof teams === 'object' && !Array.isArray(teams)
      ? (teams as Record<string, Record<string, Persona>>)
      : {};
  } catch {
    return {};
  }
}

function owner(tx: Writer): { kind: ActorKind; id: string } {
  try {
    return ownerActor(tx);
  } catch {
    return { kind: 'system', id: 'fwd' };
  }
}

/**
 * Set, change or clear a seat's persona. A first persona needs an archetype and a dial; later changes may send any
 * field. Text fields take a string or null. { hired: true } stamps the hire moment. null clears the persona.
 */
export function setPersona(w: Writer, team: string, role: string, change: unknown): { changed: boolean } {
  if (change !== null && (!change || typeof change !== 'object' || Array.isArray(change)))
    throw new TeamError('INVALID', 'Send one personality change');
  const c = (change ?? {}) as Record<string, unknown>;
  const keys = Object.keys(c);
  if (change !== null && (!keys.length || keys.some((k) => !FIELDS.has(k))))
    throw new TeamError(
      'INVALID',
      "Send a personality's archetype, dial, catchphrase, pet peeve or interview",
    );
  if ('archetype' in c && !(ARCHETYPE_KEYS as string[]).includes(String(c.archetype)))
    throw new TeamError('INVALID', 'Pick one of the 12 archetypes');
  if ('dial' in c && !DIALS.some((d) => d.key === c.dial))
    throw new TeamError('INVALID', 'The dial is straight, house or theatrical');
  if ('hired' in c && c.hired !== true) throw new TeamError('INVALID', 'hired is true or left out');
  const text: Partial<Record<(typeof TEXT)[number], string | null>> = {};
  for (const f of TEXT) {
    if (!(f in c)) continue;
    const v = c[f];
    if (v !== null && (typeof v !== 'string' || v.trim().length > PERSONA_LIMITS[f]))
      throw new TeamError(
        'INVALID',
        `${f.replace('_', ' ')} is text of up to ${PERSONA_LIMITS[f]} characters`,
      );
    const t = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    if (t && screenText(t)) throw new TeamError('INVALID', SCREEN_WORDS.slur);
    text[f] = t || null;
  }
  return w.transaction((tx) => {
    const teams = readPersonas(tx);
    const cur = teams[team]?.[role];
    const mine = { ...(teams[team] ?? {}) };
    if (change === null) {
      if (!cur) return { changed: false };
      delete mine[role];
    } else {
      if (!cur && (!('archetype' in c) || !('dial' in c)))
        throw new TeamError('INVALID', 'A new personality needs an archetype and a dial');
      const base: Persona = cur ?? {
        archetype: c.archetype as Persona['archetype'],
        dial: c.dial as Dial,
        catchphrase: null,
        pet_peeve: null,
        focus: null,
        avoid: null,
        success: null,
        hired_at: null,
      };
      const next: Persona = {
        ...base,
        ...('archetype' in c ? { archetype: c.archetype as Persona['archetype'] } : {}),
        ...('dial' in c ? { dial: c.dial as Dial } : {}),
        ...text,
        ...(c.hired === true ? { hired_at: new Date().toISOString() } : {}),
      };
      if (cur && JSON.stringify(cur) === JSON.stringify(next)) return { changed: false };
      mine[role] = next;
    }
    const by = owner(tx);
    tx.run(
      `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1,
         updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      [
        PERSONAS_KEY,
        JSON.stringify({ teams: { ...teams, [team]: mine } }),
        'The personality the Owner gave each Office seat (owner-facing only; never changes a rule)',
        by.id,
      ],
    );
    const version = tx.get<{ version: number }>('SELECT version FROM settings WHERE key = ?', [
      PERSONAS_KEY,
    ])!.version;
    tx.appendEvent({
      type: 'system.config_changed',
      actor_kind: by.kind,
      actor_id: by.id,
      idempotency_key: `${PERSONAS_KEY}:${version}`,
      payload: { setting: PERSONAS_KEY, version, team, role, cleared: change === null },
    });
    return { changed: true };
  });
}

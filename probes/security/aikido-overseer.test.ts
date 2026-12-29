// Probe for FW-C-260 (the Supervisor's draft and flow holds from the Aikido audit, 2026-12-28):
// `pnpm probe security/aikido-overseer`. Tier 0.
// Proves:
//   1. Editing a waiting draft runs the draft gate again: new words that break a hard rule make it
//      gate_blocked, and clean words keep it waiting (Aikido 1579651708).
//   2. Once any flow has a responsible member, a flow with none is held (1579651724).
//   3. An Owner-approved item still meets the owner hold, so approval does not send it (1579651712).
// The rewrite lock (1579651700) and the dropped model provenance (1579651786) are covered by
// flows/draft-rewrite and flows/draft-gate, which still pass.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { editDraft } from '../../packages/daemon/src/overseer/drafts.ts';
import { handOff, setFlowEnabled } from '../../packages/daemon/src/overseer/index.ts';
import { FLOW_OWNERSHIP_KEY, flowOwnerHolds } from '../../packages/daemon/src/team/ownership.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const FLOW = 'email-queue';

function store() {
  const home = tmp('fw-overseer-');
  const s = openStore({ path: join(home, 'fw.db'), lockPath: join(home, 'fwd.lock') });
  return { home, s, w: s.writer! };
}

function assign(w: NonNullable<ReturnType<typeof store>['w']>, owners: Record<string, unknown>) {
  w.run(
    `INSERT INTO settings(key, value, trust_tier, description, updated_by) VALUES (?, ?, 1, 'probe', 'owner')`,
    [FLOW_OWNERSHIP_KEY, JSON.stringify(owners)],
  );
}

describe('the Supervisor holds what it used to let through (FW-C-260)', () => {
  test('1. an edited waiting draft is checked again', () => {
    const fwHome = tmp('fw-drafts-');
    const dir = join(fwHome, 'flows', FLOW, 'drafts');
    mkdirSync(dir, { recursive: true });
    const write = (id: string) =>
      writeFileSync(
        join(dir, `${id}.json`),
        JSON.stringify({ flow: FLOW, id, lead_id: 'lead-1', channel: 'email', subject: 'Hello', body: 'Hi there, good to meet you.', status: 'waiting_for_owner', created_at: new Date().toISOString() }),
      );
    write('d-dash');
    write('d-clean');
    const bad = editDraft({ repoRoot: root, fwHome, flow: FLOW, id: 'd-dash', body: 'Hi there \u2014 good to meet you.' });
    expect(bad.status).toBe('gate_blocked');
    const stored = JSON.parse(readFileSync(join(dir, 'd-dash.json'), 'utf8'));
    expect(stored.gate.blocks.map((b: { code: string }) => b.code)).toContain('dash');
    const ok = editDraft({ repoRoot: root, fwHome, flow: FLOW, id: 'd-clean', body: 'Hi there, lovely to meet you.' });
    expect(ok.status).toBe('waiting_for_owner');
  });

  test('2. with owners in use, a flow nobody was assigned is held', () => {
    const { s, w } = store();
    try {
      assign(w, { 'paid-ads': { team: 'nope', role: 'nope' } });
      const holds = flowOwnerHolds(w, [FLOW, 'paid-ads']);
      expect(holds.get(FLOW)).toMatch(/no responsible member/);
      // Control: with no assignments at all the owner rule is off.
      const fresh = store();
      try {
        expect(flowOwnerHolds(fresh.w, [FLOW]).size).toBe(0);
      } finally {
        fresh.s.close();
      }
    } finally {
      s.close();
    }
  });

  test('3. an approved item on a held flow is not handed off', () => {
    const { home, s, w } = store();
    try {
      setFlowEnabled(w, root, FLOW, true);
      assign(w, { 'paid-ads': { team: 'nope', role: 'nope' } });
      const r = handOff({
        writer: w,
        repoRoot: root,
        fwHome: home,
        flow: FLOW,
        item: { id: 'item-1', channel: 'email', body: 'Hi' },
        approved: true,
      });
      expect(r.outcome).toBe('held');
      expect(r.reason).toMatch(/^owner_hold:/);
    } finally {
      s.close();
    }
  });
});

// Probe for FW-C-268 (the owner rule with no assignments, Aikido 1579651724 retest):
// `pnpm probe security/aikido-flow-owner`. Tier 0.
// Proves: every flow has a responsible member who must be available. On an install that has not
// assigned any flow, the Owner's own seat (the CEO on the main team) answers for all of them, so
// turning that seat off holds every flow, and an Owner-approved item on such a flow is not handed off.
// Control: with the CEO seat on and no assignments, nothing is held.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { handOff, setFlowEnabled } from '../../packages/daemon/src/overseer/index.ts';
import { setTeamMember } from '../../packages/daemon/src/team/index.ts';
import { flowOwnerHolds } from '../../packages/daemon/src/team/ownership.ts';
import { openStore } from '../../packages/eventlog/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const FLOW = 'email-queue';

function store() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fw-owner-')));
  const s = openStore({ path: join(home, 'fw.db'), lockPath: join(home, 'fwd.lock') });
  return { home, s, w: s.writer! };
}

describe('no flow runs without an available responsible member (FW-C-268)', () => {
  test('with no assignments, the CEO seat off holds every flow', () => {
    const { s, w } = store();
    try {
      expect(flowOwnerHolds(w, [FLOW]).size, 'control: CEO on, nothing held').toBe(0);
      setTeamMember(w, 'main', 'ceo', { enabled: false });
      expect(flowOwnerHolds(w, [FLOW, 'paid-ads']).get(FLOW)).toMatch(/Nobody is responsible/);
      expect(flowOwnerHolds(w, [FLOW, 'paid-ads']).has('paid-ads')).toBe(true);
    } finally {
      s.close();
    }
  });

  test('an approved item on such a flow is not handed off', () => {
    const { home, s, w } = store();
    try {
      setFlowEnabled(w, root, FLOW, true);
      setTeamMember(w, 'main', 'ceo', { enabled: false });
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

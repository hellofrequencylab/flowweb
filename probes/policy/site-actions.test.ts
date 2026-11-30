// Probe for FW-C-175 (core policy lets FlowWeb publish a client site, and only that, through an
// approval for the exact copy): `pnpm probe policy/site-actions`. Tier 0.
// Surfaces: loadPolicy and decide from packages/policy/src/index.ts, reading
// contracts-core/core-policy.yaml (the policy fwd loads when no Owner copy overrides it).
// Proves:
//   1. An agent writing to a site playground or preview copy is allowed in the sandbox, like code.
//   2. Writing to the live site is denied for everyone, and so is deleting anything on a site.
//   3. Making a site copy live, and putting the previous release back, are asked at L3 (an approval),
//      never allowed outright and never above L3.
//   4. Every other publish is still denied, and so are deploys, mail and spending.
//   5. A verifier still cannot write to a site copy (maker-checker).
//   6. Approvals from flowweb.app are declared for site publishing only: owner or admin, a passkey or
//      authenticator code, bound to the exact copy and content, single use, short-lived, no
//      self-approval, never an agent. Merges stay on the Owner's machine.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { decide, loadPolicy } from '../../packages/policy/src/index.ts';

const root = join(import.meta.dirname, '..', '..');
const path = join(root, 'contracts-core', 'core-policy.yaml');
// The YAML parser the policy package itself uses (probes have no dependencies of their own).
const { parse } = createRequire(join(root, 'packages', 'policy', 'package.json'))('yaml') as {
  parse: (s: string) => any;
};
const policy = loadPolicy(path);
const raw = parse(readFileSync(path, 'utf8'));

const copy = { kind: 'site_copy', copy_role: 'copy' };
const live = { kind: 'site_copy', copy_role: 'live' };

describe('FW-C-175 site actions in the core policy', () => {
  test('1. an agent may write to a site copy in the sandbox', () => {
    const d = decide(policy, {
      action: 'code_write_sandbox',
      role: 'worker',
      environment: 'sandbox',
      context: { tool: 'site.write', target: copy },
    });
    expect(d.effect).toBe('allow');
    expect(d.tier).toBe('L2');
  });

  test('2. the live site is never written and nothing is deleted', () => {
    for (const role of ['worker', 'chief_of_staff', undefined]) {
      for (const environment of ['sandbox', 'staging', 'production']) {
        const w = decide(policy, {
          action: 'code_write_sandbox',
          role,
          environment,
          context: { tool: 'site.write', target: live },
        });
        expect(w.effect, `${role} ${environment}`).toBe('deny');
        expect(w.rule_id).toBe('pol_0030');
        const del = decide(policy, {
          action: 'code_write_sandbox',
          role,
          environment,
          context: { tool: 'site.delete', target: copy },
        });
        expect(del.effect).toBe('deny');
      }
    }
  });

  test('3. publishing a site copy and undoing to the last release need an L3 approval', () => {
    for (const kind of ['site_copy', 'site_release']) {
      for (const role of ['worker', undefined]) {
        const d = decide(policy, {
          action: 'publish_external',
          role,
          environment: 'production',
          context: { target: { kind } },
        });
        expect(d.effect, kind).toBe('ask');
        expect(d.tier).toBe('L3');
      }
      for (const environment of ['sandbox', 'staging']) {
        const d = decide(policy, { action: 'publish_external', environment, context: { target: { kind } } });
        expect(d.effect).toBe('deny');
      }
    }
    expect(policy.matrix.publish_external.production.cap).toBe('L3');
  });

  test('4. every other outward action is still denied', () => {
    for (const target of [{}, { kind: 'announcement' }, { kind: 'changelog' }]) {
      const d = decide(policy, { action: 'publish_external', environment: 'production', context: { target } });
      expect(d.effect).toBe('deny');
      expect(d.rule_id).toBe('pol_0900');
    }
    for (const action of ['deploy_production', 'outbound_email_external', 'spend_money', 'prod_db_migration'])
      expect(decide(policy, { action, environment: 'production', context: { target: copy } }).effect).toBe('deny');
  });

  test('5. a verifier cannot write to a site copy', () => {
    const d = decide(policy, {
      action: 'code_write_sandbox',
      role: 'verifier',
      environment: 'sandbox',
      context: { tool: 'site.write', target: { ...copy, workspace_owner: 'maker' } },
    });
    expect(d.effect).toBe('deny');
  });

  test('6. approvals from flowweb.app are site-publish only, stepped up and bound', () => {
    const a = raw.approvals;
    expect(a.methods_allowed).toEqual(expect.arrayContaining(['passkey', 'totp']));
    const r = a.remote;
    expect(r).toBeTruthy();
    expect(r.action_classes).toEqual(['publish_external']);
    expect([...r.target_kinds].sort()).toEqual(['site_copy', 'site_release']);
    expect([...r.approver_roles].sort()).toEqual(['admin', 'owner']);
    expect(r.approver_roles).not.toContain('helper');
    expect(r.approver_roles).not.toContain('viewer');
    expect(r.proposer_roles).toContain('helper');
    expect(r.proposer_roles).not.toContain('viewer');
    expect(r.step_up_methods.length).toBeGreaterThan(0);
    for (const m of r.step_up_methods) expect(['passkey', 'totp', 'hardware_key']).toContain(m);
    expect(r.bind).toEqual(expect.arrayContaining(['copy_id', 'content_hash']));
    expect(r.single_use).toBe(true);
    expect(r.no_self_approval).toBe(true);
    expect(r.agents_may_approve).toBe(false);
    expect(r.on_timeout).toBe('deny');
    expect(r.ttl_minutes).toBeGreaterThan(0);
    expect(r.ttl_minutes).toBeLessThanOrEqual(a.default_ttl_minutes);
    expect(a.no_self_approval).toBe(true);
    expect(a.session).toBe('loopback_only_with_pairing_code');
    expect(raw.global.max_global_tier).toBe('L3');
  });
});

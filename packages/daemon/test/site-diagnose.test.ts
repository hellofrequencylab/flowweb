import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanProposal,
  decideSiteProposal,
  listProposals,
  type SiteProposal,
  saveProposal,
} from '../src/flows/site-diagnose.ts';

describe('cleanProposal', () => {
  it('keeps a usable proposal and drops paths that leave the site', () => {
    const p = cleanProposal({
      title: 'Guard the pages list',
      fix: 'Check Array.isArray before includes.',
      files: ['site/lib/pages.ts', '../outside.txt', '/etc/passwd', 'app\\\\x.ts', 42],
      confidence: 'certain',
    });
    expect(p?.files).toEqual(['lib/pages.ts']);
    expect(p?.confidence).toBe('low');
  });
  it('refuses a proposal with no title or no fix', () => {
    expect(cleanProposal({ title: 'x' })).toBeNull();
    expect(cleanProposal({ fix: 'x' })).toBeNull();
    expect(cleanProposal('x')).toBeNull();
  });
});

describe('decideSiteProposal', () => {
  const base: SiteProposal = {
    id: 'prp_a',
    finding_id: 'error-a',
    title: 't',
    problem: '',
    cause: '',
    fix: 'f',
    files: [],
    metric: '',
    expect: '',
    risk: '',
    confidence: 'low',
    state: 'waiting',
    created_at: '2026-12-08T00:00:00.000Z',
    baseline: {},
  };
  it('decides a waiting proposal once', () => {
    const home = mkdtempSync(join(tmpdir(), 'fw-site-'));
    saveProposal(home, base);
    expect(decideSiteProposal(home, 'prp_a', 'approve').state).toBe('approved');
    expect(() => decideSiteProposal(home, 'prp_a', 'decline')).toThrow(/already approved/);
    expect(listProposals(home)[0]?.decided_by).toBe('owner');
  });
});

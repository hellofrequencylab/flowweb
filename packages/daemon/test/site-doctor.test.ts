// FW-C-185: fw site doctor checks a connection end to end, reading only.

import { createFakeSite, SITE_PLATFORMS } from '@fw/adapters';
import type { SiteConnection } from '@fw/ledger';
import { describe, expect, test } from 'vitest';
import { siteDoctor } from '../src/runtime/site-doctor.ts';
import { openConnectedSite } from '../src/runtime/site-open.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const conn = (over: Partial<SiteConnection> = {}): SiteConnection => ({
  platform: 'fake',
  site: 'example.test',
  credential: 'crd_example',
  repo_url: 'https://github.com/example/site',
  owned_paths: ['templates/*.json'],
  connected_at: '2026-11-30T00:00:00Z',
  ...over,
});
const project = (connection: SiteConnection | null) => ({ project_id: 'p1', slug: 'shop', connection });
const fake = () =>
  createFakeSite({ files: { 'templates/index.json': enc('{}'), 'layout/theme.liquid': enc('<html>') } });

const statuses = (r: { checks: { name: string; status: string }[] }) =>
  Object.fromEntries(r.checks.map((c) => [c.name, c.status]));

describe('site doctor', () => {
  test('a project with no site fails with the next step', async () => {
    const r = await siteDoctor(project(null), { home: '/nonexistent' });
    expect(r.ok).toBe(false);
    expect(r.checks[0]!.detail).toMatch(/fw site connect shop/);
  });

  test('a healthy connection passes every check', async () => {
    const r = await siteDoctor(project(conn()), { home: '/nonexistent', platform: fake() });
    expect(r.ok).toBe(true);
    expect(statuses(r)).toEqual({
      connection: 'pass',
      repository: 'pass',
      reach: 'pass',
      live: 'pass',
      owned: 'pass',
    });
  });

  test('missing owned files and no repository warn, not fail', async () => {
    const r = await siteDoctor(project(conn({ repo_url: null, owned_paths: ['sections/*.json'] })), {
      home: '/nonexistent',
      platform: fake(),
    });
    expect(r.ok).toBe(true);
    expect(statuses(r)).toMatchObject({ repository: 'warn', owned: 'warn' });
  });

  test('an unknown platform and an unresolvable handle fail', async () => {
    const unknown = await siteDoctor(project(conn({ platform: 'nosuch' })), { home: '/nonexistent' });
    expect(statuses(unknown).adapter).toBe('fail');
    const r = await siteDoctor(project(conn({ platform: SITE_PLATFORMS[0]! })), {
      home: '/nonexistent',
    });
    expect(statuses(r).credential).toBe('fail');
    expect(r.ok).toBe(false);
  });
});

describe('openConnectedSite', () => {
  test('wraps the platform in the guard with the client-owned paths', async () => {
    const { site } = openConnectedSite(conn(), { home: '/nonexistent', platform: fake() });
    const live = await site.liveCopy();
    await expect(site.writeFiles(live.id, new Map([['a.txt', enc('x')]]))).rejects.toThrow(/live/i);
    expect(site.isOwned('templates/index.json')).toBe(true);
    expect(site.isOwned('layout/theme.liquid')).toBe(false);
  });

  test('an unresolvable handle throws before any platform is opened', () => {
    expect(() => openConnectedSite(conn({ platform: SITE_PLATFORMS[0]! }), { home: '/nonexistent' })).toThrow(
      /crd_example/,
    );
  });
});

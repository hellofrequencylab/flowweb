// FW-C-176: a project's site connection, kept in settings('site_connections'), one project.updated
// event per change, a credential handle and never a secret.
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { connectSite, readSites, siteOf } from '../src/projects/sites.ts';
import { fileStore, row, syncInto, tempDir, writeRows } from './helpers.ts';

const dir = tempDir();
const store = fileStore(dir);
const projectId = syncInto(store, writeRows(join(dir, 'rows'), [row('FW-C-942')])).project_id!;
const w = store.writer!;
const events = () =>
  w.all<{ payload: string }>("SELECT payload FROM events WHERE type = 'project.updated' AND project_id = ?", [
    projectId,
  ]);
const input = {
  platform: 'Acme',
  site: 'Example.myshopify.com',
  credential: 'crd_examplestore',
  repo_url: 'https://github.com/example/theme',
  owned_paths: ['templates/*.json', 'config/settings_data.json', 'templates/*.json'],
};

describe('site connections', () => {
  test('a project starts with no site', () => {
    expect(siteOf(w, 'test-project').connection).toBeNull();
  });

  test('connecting stores a normalised connection and writes one event', () => {
    const r = connectSite(w, 'test-project', input);
    expect(r.changed).toBe(true);
    expect(r.connection).toMatchObject({
      platform: 'acme',
      site: 'example.myshopify.com',
      credential: 'crd_examplestore',
      owned_paths: ['config/settings_data.json', 'templates/*.json'],
    });
    expect(readSites(w)[projectId]).toEqual(r.connection);
    expect(events()).toHaveLength(1);
    expect(JSON.parse(events()[0]!.payload).changed_fields).toEqual(['site']);
  });

  test('the same connection again changes nothing', () => {
    const r = connectSite(w, 'test-project', input);
    expect(r.changed).toBe(false);
    expect(events()).toHaveLength(1);
  });

  test('a secret, a bad path or a bad address is refused and nothing is written', () => {
    for (const bad of [
      { ...input, credential: 'the store password itself' },
      { ...input, owned_paths: ['../escape'] },
      { ...input, owned_paths: ['/etc/passwd'] },
      { ...input, site: 'not a site' },
      { ...input, repo_url: 'file:///tmp/x' },
      { ...input, repo_url: 'https://someone@github.com/example/theme' },
    ])
      expect(() => connectSite(w, 'test-project', bad)).toThrow(/credential|owned path|site|repo/);
    expect(events()).toHaveLength(1);
  });

  test('an unknown project is refused', () => {
    expect(() => connectSite(w, 'nope', input)).toThrow(/no project/);
  });
});

import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LocalBareHost } from '../src/edge-git/local-bare-host.ts';
import { git } from '../src/runtime/exec.ts';
import { catchLiveEdits, diffLiveAgainstRecord, type LiveEditEvent } from '../src/runtime/site-live-edits.ts';
import { initRepo, tempDir } from './git-fixtures.ts';

const files = (o: Record<string, string>) =>
  new Map(Object.entries(o).map(([p, v]) => [p, new TextEncoder().encode(v)]));

describe('diffLiveAgainstRecord', () => {
  test('sorts edits into changed, added and removed', () => {
    const record = files({ 'a/1': 'x', 'a/2': 'y', 'a/3': 'z', 'README.md': 'r', '.github/ci.yml': 'c' });
    const live = files({ 'a/1': 'x', 'a/2': 'Y', 'b/4': 'n' });
    expect(diffLiveAgainstRecord(record, live)).toEqual({
      changed: ['a/2'],
      added: ['b/4'],
      removed: ['a/3'],
    });
  });

  test('a file is removed only inside a folder the live site has', () => {
    const record = files({ 'README.md': 'r', 'docs/x.md': 'd', 'a/1': 'x' });
    expect(diffLiveAgainstRecord(record, files({ 'a/1': 'x' })).removed).toEqual([]);
  });
});

describe('catchLiveEdits', () => {
  let tmp: ReturnType<typeof tempDir>;
  let host: LocalBareHost;
  let repo: string;
  let events: LiveEditEvent[];
  const run = (live: Record<string, string>, extra: { root?: string } = {}) =>
    catchLiveEdits({
      live: files(live),
      siteName: 'Test Site',
      repoDir: repo,
      base: 'main',
      host,
      onEvent: (e) => events.push(e),
      ...extra,
    });

  beforeEach(async () => {
    tmp = tempDir();
    events = [];
    host = await LocalBareHost.init(join(tmp.path, 'remote.git'));
    ({ repo } = await initRepo(join(tmp.path, 'work'), {
      'README.md': 'hello\n',
      'theme/layout/a.liquid': 'a1',
      'layout/a.liquid': 'a1',
    }));
    await host.pushBranch({ cwd: repo, branch: 'main' });
  });
  afterEach(() => tmp.cleanup());

  test('a closed pull request is not raised again for the same live edits', async () => {
    const first = await run({ 'layout/a.liquid': 'a2' });
    await host.close(first.pr!.number);
    const again = await run({ 'layout/a.liquid': 'a2' });
    expect(again).toMatchObject({ opened: false, pr: { number: first.pr!.number } });
    expect(events.at(-1)?.type).toBe('site.live_edit.known');
    expect(await host.listPullRequests()).toHaveLength(1);
  });

  test('a branch that was pushed but never got its pull request gets one on the next run', async () => {
    const failing = Object.create(host) as LocalBareHost;
    failing.openPullRequest = async () => {
      throw new Error('host down');
    };
    await expect(
      catchLiveEdits({
        live: files({ 'layout/a.liquid': 'a2' }),
        siteName: 'Test Site',
        repoDir: repo,
        base: 'main',
        host: failing,
      }),
    ).rejects.toThrow('host down');
    const r = await run({ 'layout/a.liquid': 'a2' });
    expect(r.opened).toBe(true);
    expect(await git(host.barePath, ['show', `${r.branch}:layout/a.liquid`])).toBe('a2');
  });

  test('root keeps the comparison inside one folder of the repository', async () => {
    expect((await run({ 'layout/a.liquid': 'a1' }, { root: 'theme' })).branch).toBeNull();
    const r = await run({ 'layout/a.liquid': 'a2' }, { root: 'theme' });
    expect(await git(host.barePath, ['show', `${r.branch}:theme/layout/a.liquid`])).toBe('a2');
    expect(await git(host.barePath, ['show', `${r.branch}:layout/a.liquid`])).toBe('a1');
    await expect(run({}, { root: '../out' })).rejects.toThrow(/unsafe site folder/);
  });

  test('the checkout keeps no temporary worktree or branch', async () => {
    await run({ 'layout/a.liquid': 'a2' });
    expect(await git(repo, ['branch', '--list', 'live-edits/*'])).toBe('');
    expect((await git(repo, ['worktree', 'list'])).split('\n')).toHaveLength(1);
  });
});

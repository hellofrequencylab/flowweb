// FW-C-179: catch edits made straight on the live site and bring them into the record.
//
// A client's people can still change the live site in the platform's own editor. This compares the
// live files with the site's repository (the record) and, when they differ, opens one pull request
// that holds the live version of every differing file: the client's version wins, and a person
// reviews it. It only reads the live files it is handed (a fresh read or a daily snapshot); it never
// writes to the site. A branch is named by the live content, so the same edits are raised once.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type SiteFiles, siteContentHash } from '@fw/adapters';
import { assertBranchName, type GitHost, type PullRequestRef } from '../edge-git/port.ts';
import { inside } from '../fs-inside.ts';
import { git } from './exec.ts';

export interface LiveEdits {
  /** In the record and on the live site, with different content. */
  changed: string[];
  /** On the live site only. */
  added: string[];
  /** In the record only, inside a folder the live site has. */
  removed: string[];
}

export interface LiveEditEvent {
  type: 'site.live_edit.none' | 'site.live_edit.caught' | 'site.live_edit.known' | 'site.live_edit.skipped';
  site: string;
  detail: string;
  pr_url?: string;
}

export interface CatchLiveEditsInput {
  /** The live site's files, as read just now or from today's snapshot. */
  live: SiteFiles;
  /** Plain name of the site, for the branch, the pull request and events. */
  siteName: string;
  /** A checkout of the site's repository. Its working files are not touched. */
  repoDir: string;
  /** The branch that is the record, e.g. main. */
  base: string;
  host: GitHost;
  /** Folder inside the repository that holds the site's files. Default: the repository root. */
  root?: string;
  /** Git remote to fetch the record from when the checkout is behind. Default origin. */
  remote?: string;
  onEvent?: (e: LiveEditEvent) => void;
}

export interface CatchLiveEditsResult {
  edits: LiveEdits;
  /** Null when the live site matches the record. */
  branch: string | null;
  pr: Pick<PullRequestRef, 'number' | 'url'> | null;
  /** True when this call opened the pull request; false when there was nothing new to raise. */
  opened: boolean;
  /** Live paths left out because they are not safe file paths. */
  skipped: string[];
}

/** A branch or remote name git will not read as an option: no leading dash, no spaces or control characters. */
const SAFE_REF = /^[A-Za-z0-9_.][A-Za-z0-9_./-]{0,199}$/;

/** Leading and trailing slashes removed with a plain loop (a regex here is slow on long runs of slashes). */
function trimSlashes(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s[a] === '/') a++;
  while (b > a && s[b - 1] === '/') b--;
  return s.slice(a, b);
}

const BAD_PATH = /(^|\/)\.\.?(\/|$)|^\/|\/$|\\|\0|(^|\/)\.git(\/|$)/;
const COMMIT_AS = [
  '-c',
  'user.name=FlowWeb',
  '-c',
  'user.email=flowweb@localhost',
  '-c',
  'commit.gpgsign=false',
];
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const top = (path: string) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : null);

/**
 * What differs between the record and the live site, from the live site's side. A file missing from
 * the live site counts as removed only inside a top-level folder the live site has, so a README or
 * a workflow folder that was never part of the site is left alone.
 */
export function diffLiveAgainstRecord(record: SiteFiles, live: SiteFiles): LiveEdits {
  const liveFolders = new Set([...live.keys()].map(top).filter((t) => t !== null));
  const edits: LiveEdits = { changed: [], added: [], removed: [] };
  for (const [path, body] of live) {
    const ours = record.get(path);
    if (!ours) edits.added.push(path);
    else if (!same(ours, body)) edits.changed.push(path);
  }
  for (const path of record.keys()) {
    const folder = top(path);
    if (!live.has(path) && folder !== null && liveFolders.has(folder)) edits.removed.push(path);
  }
  for (const list of Object.values(edits)) list.sort();
  return edits;
}

function readTree(dir: string, prefix = '', out: SiteFiles = new Map()): SiteFiles {
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const st = lstatSync(join(dir, name));
    if (st.isDirectory()) readTree(join(dir, name), `${prefix}${name}/`, out);
    else if (st.isFile()) out.set(`${prefix}${name}`, new Uint8Array(readFileSync(join(dir, name))));
  }
  return out;
}

const list = (title: string, paths: string[]) =>
  paths.length ? `\n**${title}**\n${paths.map((p) => `- \`${p}\``).join('\n')}\n` : '';

export async function catchLiveEdits(input: CatchLiveEditsInput): Promise<CatchLiveEditsResult> {
  const { siteName, repoDir, base, host } = input;
  const emit = (type: LiveEditEvent['type'], detail: string, pr_url?: string) =>
    input.onEvent?.({ type, site: siteName, detail, ...(pr_url ? { pr_url } : {}) });
  const slug =
    siteName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'site';
  const root = trimSlashes(input.root ?? '');
  if (root && BAD_PATH.test(root)) throw new Error(`unsafe site folder: ${root}`);

  const skipped = [...input.live.keys()].filter((p) => !p || BAD_PATH.test(p)).sort();
  const live: SiteFiles = new Map([...input.live].filter(([p]) => !skipped.includes(p)));
  if (skipped.length)
    emit(
      'site.live_edit.skipped',
      `left out ${skipped.length} live file(s) with unsafe paths: ${skipped.join(', ')}`,
    );

  // Values that reach git's argument list are checked first, so none can be read as an option.
  const remote = input.remote ?? 'origin';
  if (!SAFE_REF.test(base)) throw new Error(`unsafe record branch name: ${base}`);
  if (!SAFE_REF.test(remote)) throw new Error(`unsafe git remote name: ${remote}`);
  const baseSha = await host.getHeadSha(base);
  if (!baseSha) throw new Error(`the record branch ${base} does not exist on the git host`);
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(baseSha))
    throw new Error(`the git host answered an odd commit id for ${base}`);
  const have = await git(repoDir, ['cat-file', '-e', `${baseSha}^{commit}`]).then(
    () => true,
    () => false,
  );
  if (!have) await git(repoDir, ['fetch', '--quiet', remote, base]);

  const tmp = mkdtempSync(join(tmpdir(), 'fw-live-edits-'));
  const tree = join(tmp, 'tree');
  const siteDir = root ? join(tree, root) : tree;
  let localBranch: string | null = null;
  try {
    await git(repoDir, ['worktree', 'add', '--quiet', '--detach', tree, baseSha]);
    mkdirSync(siteDir, { recursive: true });
    const edits = diffLiveAgainstRecord(readTree(siteDir), live);
    const count = edits.changed.length + edits.added.length + edits.removed.length;
    if (count === 0) {
      emit('site.live_edit.none', `the live site matches ${base}`);
      return { edits, branch: null, pr: null, opened: false, skipped };
    }

    // Named by what the live site holds and what the record held, so one question is asked once.
    const branch = `live-edits/${slug}/${siteContentHash(live).slice(0, 12)}-${baseSha.slice(0, 7)}`;
    assertBranchName(branch);
    const prs = await host.listPullRequests();
    const existing = prs.find((p) => p.head === branch);
    if (existing) {
      emit(
        'site.live_edit.known',
        `these live edits were already raised in #${existing.number}`,
        existing.url,
      );
      return { edits, branch, pr: { number: existing.number, url: existing.url }, opened: false, skipped };
    }

    if (!(await host.getHeadSha(branch))) {
      localBranch = branch;
      await git(tree, ['checkout', '--quiet', '-B', branch]);
      for (const path of [...edits.changed, ...edits.added]) {
        const target = inside(siteDir, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, live.get(path)!);
      }
      for (const path of edits.removed) rmSync(join(siteDir, path));
      await git(tree, ['-c', 'core.autocrlf=false', 'add', '-A', '--', root || '.']);
      await git(tree, [
        ...COMMIT_AS,
        'commit',
        '--quiet',
        '-m',
        `Bring ${count} live site edit(s) on ${siteName} into the record`,
      ]);
      await host.pushBranch({ cwd: tree, branch });
    }

    const earlier = prs.filter((p) => p.state === 'open' && p.head.startsWith(`live-edits/${slug}/`));
    const body = [
      `Someone changed **${siteName}** straight on the live site. This brings those edits into the record so the next release does not undo them.`,
      '',
      'For every file below, the live site wins: this pull request holds the live version exactly. Nothing on the live site was touched.',
      list('Changed on the live site', edits.changed),
      list('Added on the live site', edits.added),
      list('Removed on the live site', edits.removed),
      earlier.length
        ? `\nThis replaces ${earlier.map((p) => `#${p.number}`).join(', ')}, which held an earlier state of the live site.`
        : '',
      '\nMerge to accept the live edits into the record. If this is closed without merging, the same edits are not raised again, and the record stays different from the live site.',
    ].join('\n');
    const pr = await host.openPullRequest({
      title: `Live site edits on ${siteName}: ${count} file${count === 1 ? '' : 's'} changed outside FlowWeb`,
      body,
      head: branch,
      base,
    });
    for (const old of earlier)
      await host.commentOnPr(
        old.number,
        `The live site changed again. #${pr.number} holds its current state and replaces this one.`,
      );
    emit('site.live_edit.caught', `${count} live edit(s) on ${siteName} raised in #${pr.number}`, pr.url);
    return { edits, branch, pr: { number: pr.number, url: pr.url }, opened: true, skipped };
  } finally {
    // Only the temporary checkout is cleaned up here; a leftover is harmless and the next run makes its own.
    await git(repoDir, ['worktree', 'remove', '--force', tree]).catch(() => {});
    if (localBranch) await git(repoDir, ['branch', '-D', '--quiet', localBranch]).catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
  }
}

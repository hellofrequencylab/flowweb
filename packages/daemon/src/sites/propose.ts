// FW-C-180: Propose. A person's playground changes become three things that all name the same content:
// a pull request on the site's repository (the record), a preview copy on the platform (live plus the
// changes, so a reviewer sees exactly what would go live), and an approval ask bound to that preview's
// content hash. Nothing here publishes: making the preview live is a separate, approved step.
//
// Order matters. Checks run first and the commit is built locally, so a refusal leaves nothing behind.
// Only then is the preview copy made, and the branch pushed last. Client-owned files are never
// proposed, and a file missing from the playground is kept, because nothing on a site is ever deleted.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type GuardedSite, type SiteFiles, siteContentHash } from '@fw/adapters';
import { hasSecretShape } from '@fw/eventlog';
import type { GitHost } from '../edge-git/port.ts';
import { writeJsonAtomic } from '../flows/neighborhood-admin.ts';
import { execOk, gitEnv } from '../runtime/exec.ts';
import { parsePlaygroundName, playgroundKey } from './playground.ts';

export type ProposeErrorCode =
  | 'PROPOSE_ROLE'
  | 'PROPOSE_BAD_INPUT'
  | 'PROPOSE_NOT_A_COPY'
  | 'PROPOSE_NOT_YOURS'
  | 'PROPOSE_NOTHING'
  | 'PROPOSE_LIVE_MOVED'
  | 'PROPOSE_CHECKS_FAILED'
  | 'PROPOSE_HANDOFF_FAILED';

export class ProposeError extends Error {
  readonly code: ProposeErrorCode;
  readonly checks: SiteCheckResult[];
  constructor(code: ProposeErrorCode, message: string, checks: SiteCheckResult[] = []) {
    super(message);
    this.name = 'ProposeError';
    this.code = code;
    this.checks = checks;
  }
}

export interface SiteCheckResult {
  check: string;
  ok: boolean;
  detail: string;
}
/** An automatic check over the files a proposal would change. Deterministic code, never a prompt. */
export type SiteCheck = (changed: SiteFiles) => SiteCheckResult | Promise<SiteCheckResult>;

export interface SiteProposer {
  id: string;
  name: string;
  role: string;
}

/** The approval ask. Bound to the site, the preview copy and its content; any later write makes it stale. */
export interface SiteApprovalAsk {
  id: string;
  action_class: 'publish_external';
  environment: 'production';
  tier: 'L3';
  subject: { kind: 'site_copy'; ref: string };
  bind: { site_id: string; copy_id: string; content_hash: string };
  /** sitePayloadHash(bind). */
  payload_hash: string;
  head_sha: string;
  step_up: { required: true; methods: string[] };
  requested_at: string;
  expires_at: string;
  default_on_timeout: 'deny';
  single_use: true;
  no_self_approval: true;
  proposer_id: string;
  status: 'pending';
}

export interface SiteProposal {
  id: string;
  site_id: string;
  title: string;
  note: string;
  proposer: SiteProposer;
  playground_copy_id: string;
  preview: { copy_id: string; name: string; preview_url: string | null; content_hash: string };
  pr: { number: number; url: string; head_sha: string; branch: string };
  files: { path: string; change: 'added' | 'changed' }[];
  /** Client-owned files that differ in the playground. Never proposed; live keeps its own version. */
  skipped_owned: string[];
  /** Files live has and the playground does not. Kept as they are: nothing is deleted. */
  kept_from_live: string[];
  checks: SiteCheckResult[];
  created_at: string;
  approval: SiteApprovalAsk;
}

export interface ProposeEvent {
  type: 'site.proposed' | 'site.propose_refused';
  site_id: string;
  proposer_id: string;
  code?: ProposeErrorCode;
  detail: string;
}

export interface ProposeInput {
  site: GuardedSite;
  site_id: string;
  /** The playground copy as it is now. Look it up at propose time: a reset can move a person to a new copy. */
  playground_copy_id: string;
  proposer: SiteProposer;
  title: string;
  note?: string;
  /** The site's repository: a checkout to build the commit in, the branch to propose against, and its host. */
  repo: { cwd: string; base?: string; host: GitHost };
  fwHome: string;
  /** liveBaseHash(site) from when the playground was made or last reset. Given, a moved live site is refused. */
  expected_live_hash?: string;
  checks?: SiteCheck[];
  onEvent?: (e: ProposeEvent) => void;
  now?: () => Date;
}

// Kept in step with approvals.remote in the core policy: who may propose, and how long an ask stays open.
const PROPOSER_ROLES = ['owner', 'admin', 'helper'];
const TTL_MINUTES = 60;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const same = (a: Uint8Array, b: Uint8Array | undefined) => !!b && Buffer.compare(a, b) === 0;
const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString('hex')}`;

/** sha256 of the three bound fields in a fixed order; the approver's response must carry the same hash. */
export function sitePayloadHash(bind: SiteApprovalAsk['bind']): string {
  const canonical = JSON.stringify({
    content_hash: bind.content_hash,
    copy_id: bind.copy_id,
    site_id: bind.site_id,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Hash of the live site's files that FlowWeb may change (client-owned files move without us and are left out). */
export async function liveBaseHash(site: GuardedSite): Promise<string> {
  const files = await site.readFiles((await site.liveCopy()).id);
  return siteContentHash(new Map([...files].filter(([p]) => !site.isOwned(p))));
}

/** Built-in check: a changed file must not hold anything shaped like a key or token. */
export const noSecretsCheck: SiteCheck = (changed) => {
  const hit = [...changed].filter(([, b]) => hasSecretShape(Buffer.from(b).toString('utf8'))).map(([p]) => p);
  return {
    check: 'no keys or tokens in the changed files',
    ok: hit.length === 0,
    detail: hit.length ? `looks like a secret in: ${hit.join(', ')}` : '',
  };
};

const proposalsDir = (fwHome: string, siteId: string) => join(fwHome, 'sites', siteId, 'proposals');

/** Every proposal for a site, newest first. */
export function listProposals(fwHome: string, siteId: string): SiteProposal[] {
  const dir = proposalsDir(fwHome, siteId);
  if (!ID.test(siteId) || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as SiteProposal)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export const readProposal = (fwHome: string, siteId: string, id: string): SiteProposal | null =>
  listProposals(fwHome, siteId).find((p) => p.id === id) ?? null;

/** Commits `files` on top of `base` as a new branch, through a scratch index: the checkout is not touched. */
async function commitOnBranch(
  cwd: string,
  base: string,
  branch: string,
  files: SiteFiles,
  who: SiteProposer,
  title: string,
) {
  const scratch = mkdtempSync(join(tmpdir(), 'fw-propose-'));
  // The person's id may be an email address; the commit carries a short hash of it instead.
  const key = createHash('sha256').update(who.id).digest('hex').slice(0, 10);
  const author = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: `member-${key}@flowweb.invalid` };
  const committer = { GIT_COMMITTER_NAME: 'FlowWeb', GIT_COMMITTER_EMAIL: 'propose@flowweb.invalid' };
  const env = { ...gitEnv(), ...author, ...committer, GIT_INDEX_FILE: join(scratch, 'index') };
  const run = async (args: string[]) => (await execOk('git', args, { cwd, env })).trim();
  try {
    const baseSha = await run(['rev-parse', '--verify', `${base}^{commit}`]);
    await run(['read-tree', baseSha]);
    let n = 0;
    for (const [path, body] of files) {
      const tmp = join(scratch, `blob-${n++}`);
      writeFileSync(tmp, body);
      const blob = await run(['hash-object', '-w', '--no-filters', tmp]);
      await run(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
    }
    const message = `${title}\n\nProposed by ${who.name}.`;
    const commit = await run(['commit-tree', await run(['write-tree']), '-p', baseSha, '-m', message]);
    await run(['update-ref', `refs/heads/${branch}`, commit]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function proposeSiteChange(input: ProposeInput): Promise<SiteProposal> {
  const { site, site_id, repo } = input;
  // The id is compared with the approver's to refuse self-approval, so it is kept in one form.
  const proposer = {
    ...input.proposer,
    id: String(input.proposer?.id ?? '')
      .trim()
      .toLowerCase(),
  };
  const now = (input.now ?? (() => new Date()))();
  const title = (input.title ?? '').trim();
  const refuse = (code: ProposeErrorCode, detail: string, checks: SiteCheckResult[] = []): never => {
    input.onEvent?.({ type: 'site.propose_refused', site_id, proposer_id: proposer.id, code, detail });
    throw new ProposeError(code, detail, checks);
  };

  const person = /^[^\s\0]{1,200}$/.test(proposer.id);
  if (!ID.test(site_id) || !person || !title || title.length > 120)
    refuse('PROPOSE_BAD_INPUT', 'a proposal needs a site, a person and a title of up to 120 characters');
  if (!PROPOSER_ROLES.includes(proposer.role))
    refuse('PROPOSE_ROLE', `a ${proposer.role} cannot propose changes to the site`);

  const live = await site.liveCopy();
  const playground = (await site.listCopies()).find((c) => c.id === input.playground_copy_id);
  if (playground?.role !== 'copy')
    refuse('PROPOSE_NOT_A_COPY', 'only a playground copy can be proposed, never the live site');
  // 🔴 ONLY YOUR OWN PLAYGROUND (Aikido 1579651745). Any copy id was taken, so someone allowed to
  // propose could put another member's private, unfinished playground up as their own proposal. A
  // playground's name carries its person's key, and it must be the proposer's. A copy without that
  // marker is no one's playground (the Owner made it on the machine) and is proposed as before.
  const pg = parsePlaygroundName(playground!.name);
  const raw = String(input.proposer?.id ?? '').trim();
  if (pg && pg.person_key !== playgroundKey(proposer.id) && pg.person_key !== playgroundKey(raw))
    refuse('PROPOSE_NOT_YOURS', 'only your own playground can be proposed');
  if (input.expected_live_hash && input.expected_live_hash !== (await liveBaseHash(site)))
    refuse(
      'PROPOSE_LIVE_MOVED',
      'the live site changed after this playground was last reset; proposing now would undo that change. Reset the playground and redo the edit',
    );

  const liveFiles = await site.readFiles(live.id);
  const mine = await site.readFiles(input.playground_copy_id);
  const differs = [...mine].filter(([p, b]) => !same(b, liveFiles.get(p)));
  const changed: SiteFiles = new Map(differs.filter(([p]) => !site.isOwned(p)));
  const skipped_owned = differs
    .map(([p]) => p)
    .filter((p) => site.isOwned(p))
    .sort();
  const kept_from_live = [...liveFiles.keys()].filter((p) => !mine.has(p)).sort();
  if (changed.size === 0) refuse('PROPOSE_NOTHING', 'this playground has no changes to propose');

  const checks: SiteCheckResult[] = [];
  for (const check of [noSecretsCheck, ...(input.checks ?? [])]) checks.push(await check(changed));
  const failed = checks.filter((c) => !c.ok);
  if (failed.length)
    refuse(
      'PROPOSE_CHECKS_FAILED',
      `not proposed: ${failed.map((c) => c.detail || c.check).join('; ')}`,
      checks,
    );

  const id = newId('prp');
  const branch = `propose/${id}`;
  const files = [...changed.keys()].sort().map((path) => ({
    path,
    change: liveFiles.has(path) ? ('changed' as const) : ('added' as const),
  }));
  const base = repo.base ?? 'main';
  await commitOnBranch(repo.cwd, base, branch, changed, proposer, title);

  const copy = await site.createCopy(`Preview: ${title}`.slice(0, 50), live.id);
  await site.writeFiles(copy.id, changed);
  const content_hash = await site.contentHash(copy.id);
  const bind = { site_id, copy_id: copy.id, content_hash };

  let pr: SiteProposal['pr'];
  try {
    await repo.host.pushBranch({ cwd: repo.cwd, branch });
    const body = [
      `${proposer.name} proposes: ${title}`,
      input.note?.trim() ?? '',
      `Preview: ${copy.preview_url ?? `copy ${copy.id} on ${site.platform}`}`,
      `Content hash of the preview: \`${content_hash}\``,
      `Files (${files.length}):\n${files.map((f) => `- ${f.change} \`${f.path}\``).join('\n')}`,
      'Nothing is live yet. The preview goes live only when someone with the right role approves this exact content; merging this pull request alone publishes nothing.',
    ];
    const opened = await repo.host.openPullRequest({
      title,
      body: body.filter(Boolean).join('\n\n'),
      head: branch,
      base,
    });
    pr = { number: opened.number, url: opened.url, head_sha: opened.head_sha, branch };
  } catch (e) {
    return refuse(
      'PROPOSE_HANDOFF_FAILED',
      `preview copy ${copy.id} was made but the pull request was not opened: ${(e as Error).message}`,
    );
  }

  const proposal: SiteProposal = {
    id,
    site_id,
    title,
    note: input.note?.trim() ?? '',
    proposer: { id: proposer.id, name: proposer.name, role: proposer.role },
    playground_copy_id: input.playground_copy_id,
    preview: { copy_id: copy.id, name: copy.name, preview_url: copy.preview_url, content_hash },
    pr,
    files,
    skipped_owned,
    kept_from_live,
    checks,
    created_at: now.toISOString(),
    approval: {
      id: newId('apr'),
      action_class: 'publish_external',
      environment: 'production',
      tier: 'L3',
      subject: { kind: 'site_copy', ref: copy.id },
      bind,
      payload_hash: sitePayloadHash(bind),
      head_sha: pr.head_sha,
      step_up: { required: true, methods: ['passkey', 'totp'] },
      requested_at: now.toISOString(),
      expires_at: new Date(now.getTime() + TTL_MINUTES * 60_000).toISOString(),
      default_on_timeout: 'deny',
      single_use: true,
      no_self_approval: true,
      proposer_id: proposer.id,
      status: 'pending',
    },
  };
  writeJsonAtomic(join(proposalsDir(input.fwHome, site_id), `${id}.json`), proposal);
  input.onEvent?.({
    type: 'site.proposed',
    site_id,
    proposer_id: proposer.id,
    detail: `${title}: ${files.length} file(s), preview ${copy.id}, pull request ${pr.url}`,
  });
  return proposal;
}

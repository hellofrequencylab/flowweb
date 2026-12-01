// FW-C-181: publish and undo for a client site, the only two ways a site copy becomes live. Both go
// through goLive, which holds what the core policy sets (pol_0130, pol_0135, approvals.remote):
//   1. The policy must still ask for an approval at L3 for this kind of publish, or nothing happens.
//   2. The approval must come from flowweb.app, from an owner or admin, with a second factor, for this
//      site, this copy and this exact content, inside its 60 minutes, and never from the proposer.
//   3. An approval works once. Its id is kept in the release record, so a restart forgets nothing.
//   4. One at a time: a slot file per site serializes publishes, as the merge slot does for merges.
//      A slot older than its time limit was left by a crash and is taken over.
//   5. Every release is kept in $FW_HOME/sites/<site>/releases.jsonl, append-only and hash-chained; a
//      record that does not verify stops publishing. Whatever is live is recorded before it is
//      replaced, so a change made outside FlowWeb, or a publish cut short by a crash, is kept too.
// guardSite then checks the grant again against the copy as it is at that moment. Every refusal and
// every release is reported through onEvent before the call returns or throws.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { GuardedSite } from '@fw/adapters';
import { canonicalJson, sha256Hex } from '@fw/eventlog';
import { decide, type Policy } from '@fw/policy';

/** The decision flowweb.app records when an owner or admin approves a publish or an undo. */
export type SiteApproval = { action: 'publish' | 'undo' } & Record<
  | ('id' | 'surface' | 'site_id' | 'copy_id' | 'content_hash' | 'approver' | 'approver_role' | 'method')
  | ('step_up_at' | 'approved_at' | 'expires_at'),
  string
>;

/** One line of the release record. `baseline` is the live site as FlowWeb found it before a publish. */
export type Release = { seq: number; kind: 'baseline' | 'publish' | 'undo' } & Record<
  'id' | 'site_id' | 'copy_id' | 'content_hash' | 'prev_hash' | 'hash',
  string
> &
  // `restores` is, for an undo, the release that was put back. All are null on a baseline.
  Record<
    'published_at' | 'proposed_by' | 'approved_by' | 'method' | 'approval_id' | 'restores',
    string | null
  >;

type Why = 'POLICY' | 'APPROVAL' | 'SELF_APPROVAL' | 'APPROVAL_EXPIRED' | 'APPROVAL_USED' | 'LIVE_EDITS';
export type ReleaseErrorCode = `RELEASE_${Why | 'BUSY' | 'LOG' | 'NOT_FOUND' | 'CURRENT'}`;

/** A refusal. The message says what was refused and why, in plain words. */
export class ReleaseError extends Error {
  readonly code: ReleaseErrorCode;
  constructor(code: ReleaseErrorCode, message: string) {
    super(message);
    this.name = 'ReleaseError';
    this.code = code;
  }
}

export interface ReleaseEvent {
  type: 'site.release.refused' | 'site.release.published';
  site_id: string;
  approval_id: string | null;
  code?: ReleaseErrorCode;
  release_id?: string;
  detail: string;
}

export interface ReleaseContext {
  /** $FW_HOME. */
  home: string;
  site_id: string;
  site: GuardedSite;
  policy: Policy;
  /** The policy's approvals.remote block, as parsed. Absent or incomplete means nothing publishes. */
  remote: unknown;
  /** Where the site's live-edits pull requests are. Needed only when a live edit was raised. */
  gitHost?: { listPullRequests(): Promise<{ head: string; state: string }[]> };
  now?: () => Date;
  onEvent?: (e: ReleaseEvent) => void;
  /** How long a publish may hold the slot before it counts as crashed. Default 10 minutes. */
  slotTtlMs?: number;
}

/** What Propose hands over: the preview copy, its content when proposed, and who proposed it. */
export type ProposedCopy = Record<'copy_id' | 'content_hash' | 'proposed_by', string>;

type Entry = Omit<Release, 'seq' | 'id' | 'site_id' | 'prev_hash' | 'hash'>;

const SITE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ZERO = '0'.repeat(64);
const NOBODY = {
  published_at: null,
  proposed_by: null,
  approved_by: null,
  method: null,
  approval_id: null,
  restores: null,
};
const dirOf = (home: string, siteId: string) => join(home, 'sites', siteId);
const logOf = (home: string, siteId: string) => join(dirOf(home, siteId), 'releases.jsonl');
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function readLog(home: string, siteId: string): Release[] {
  if (!SITE_ID.test(siteId)) throw new ReleaseError('RELEASE_NOT_FOUND', `not a site id: ${siteId}`);
  const out: Release[] = [];
  if (!existsSync(logOf(home, siteId))) return out;
  for (const line of readFileSync(logOf(home, siteId), 'utf8').split('\n').filter(Boolean)) {
    let ok = false;
    try {
      const { hash, ...rest } = JSON.parse(line) as Release;
      ok =
        rest.seq === out.length + 1 &&
        rest.prev_hash === (out.at(-1)?.hash ?? ZERO) &&
        hash === sha256Hex(canonicalJson(rest));
      if (ok) out.push({ ...rest, hash });
    } catch {}
    if (!ok)
      throw new ReleaseError(
        'RELEASE_LOG',
        `the release record for ${siteId} does not verify at line ${out.length + 1}; restore it from a backup before publishing`,
      );
  }
  return out;
}

function append(home: string, log: Release[], siteId: string, entry: Entry): Release {
  const seq = log.length + 1;
  const id = `rel_${String(seq).padStart(4, '0')}`;
  const rest = { seq, id, site_id: siteId, ...entry, prev_hash: log.at(-1)?.hash ?? ZERO };
  const release: Release = { ...rest, hash: sha256Hex(canonicalJson(rest)) };
  appendFileSync(logOf(home, siteId), `${JSON.stringify(release)}\n`);
  log.push(release);
  return release;
}

/** Every release of a site, oldest first, verified. `current` marks the one FlowWeb last made live. */
export function listReleases(home: string, siteId: string): (Release & { current: boolean })[] {
  const log = readLog(home, siteId);
  return log.map((r, i) => ({ ...r, current: i === log.length - 1 }));
}

/** Makes an approved preview copy live. */
export function publishProposal(
  ctx: ReleaseContext,
  proposal: ProposedCopy,
  approval: SiteApproval,
): Promise<Release> {
  return goLive(ctx, 'publish', proposal, null, approval);
}

/** Puts a kept release back live (undo). The approval names that release's copy and content. */
export async function restoreRelease(
  ctx: ReleaseContext,
  releaseId: string,
  approval: SiteApproval,
): Promise<Release> {
  const refuse = refuser(ctx, approval);
  const log = load(ctx, refuse);
  const release = log.find((r) => r.id === releaseId);
  if (!release) return refuse('RELEASE_NOT_FOUND', `${ctx.site_id} has no release ${releaseId}`);
  if (release === log.at(-1)) refuse('RELEASE_CURRENT', `${releaseId} is the release that is live now`);
  return goLive(ctx, 'undo', release, release.id, approval);
}

const refuser =
  (ctx: ReleaseContext, approval: SiteApproval) =>
  (code: ReleaseErrorCode, detail: string): never => {
    ctx.onEvent?.({
      type: 'site.release.refused',
      site_id: ctx.site_id,
      approval_id: typeof approval?.id === 'string' ? approval.id : null,
      code,
      detail,
    });
    throw new ReleaseError(code, detail);
  };

/** The verified record; a record that does not verify is a reported refusal. */
function load(ctx: ReleaseContext, refuse: (code: ReleaseErrorCode, detail: string) => never): Release[] {
  try {
    return readLog(ctx.home, ctx.site_id);
  } catch (e) {
    return refuse(e instanceof ReleaseError ? e.code : 'RELEASE_LOG', (e as Error).message);
  }
}

/**
 * FW-C-210: an edit a client made straight on the live site is raised as a pull request by the daily
 * live-edit catch. If that pull request was closed without merging, the edit is on the live site and
 * nowhere in the record, and a publish could overwrite it for good. So a publish waits. It reads the
 * newest daily record ($FW_HOME/sites/<site>/live-edits/<day>.json): no record or `none` is clear; a
 * raised pull request must be open or merged on the git host. Anything it cannot check is a refusal.
 */
async function liveEditsGate(ctx: ReleaseContext, refuse: ReturnType<typeof refuser>): Promise<void> {
  const dir = join(dirOf(ctx.home, ctx.site_id), 'live-edits');
  const days = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)) : [];
  const newest = days.sort().at(-1);
  if (!newest) return;
  let state: string | undefined;
  let pr = 'a pull request';
  try {
    const rec = JSON.parse(readFileSync(join(dir, newest), 'utf8')) as Record<string, unknown>;
    if (rec.outcome === 'none') return;
    if (typeof rec.pr_url === 'string') pr = rec.pr_url;
    state = (await ctx.gitHost?.listPullRequests())?.find((p) => p.head === rec.branch)?.state;
  } catch {}
  if (state === 'open' || state === 'merged') return;
  refuse(
    'RELEASE_LIVE_EDITS',
    state === 'closed'
      ? `edits made on the live site were raised as ${pr} and closed without merging; publishing could overwrite them. Merge them into the record first`
      : `could not check whether the live-site edits raised as ${pr} were merged; publishing waits until that can be checked`,
  );
}

async function goLive(
  ctx: ReleaseContext,
  action: 'publish' | 'undo',
  target: { copy_id: string; content_hash: string; proposed_by?: string | null },
  restores: string | null,
  a: SiteApproval,
): Promise<Release> {
  const refuse = refuser(ctx, a);
  const now = (ctx.now ?? (() => new Date()))().getTime();
  const kind = action === 'publish' ? 'site_copy' : 'site_release';

  // 1. The policy decides whether this may be asked for at all.
  const d = decide(ctx.policy, {
    action: 'publish_external',
    environment: 'production',
    context: { target: { kind } },
  });
  if (d.effect !== 'ask' || d.tier !== 'L3')
    refuse('RELEASE_POLICY', `the policy does not allow a site ${action} (${d.effect}: ${d.reason})`);
  const r = (ctx.remote && typeof ctx.remote === 'object' ? ctx.remote : {}) as Record<string, unknown>;
  const ttlMs = Number(r.ttl_minutes) * 60_000;
  const roles = list(r.approver_roles);
  const methods = list(r.step_up_methods);
  const declared =
    typeof r.surface === 'string' &&
    roles.length > 0 &&
    methods.length > 0 &&
    ttlMs > 0 &&
    list(r.action_classes).includes('publish_external') &&
    list(r.target_kinds).includes(kind) &&
    ['site_id', 'copy_id', 'content_hash'].every((b) => list(r.bind).includes(b)) &&
    r.single_use === true &&
    r.no_self_approval === true &&
    r.on_timeout === 'deny' &&
    r.agents_may_approve === false;
  if (!declared)
    refuse('RELEASE_POLICY', 'the policy does not declare approvals from flowweb.app for site publishing');

  // 2. The approval must be the one the policy describes, for exactly this.
  const text = (v: unknown) => typeof v === 'string' && v.length > 0;
  const bad = (why: string) => refuse('RELEASE_APPROVAL', `the approval was refused: ${why}`);
  if (!a || ![a.id, a.approver, a.approver_role, a.method, a.approved_at, a.expires_at].every(text))
    bad('it is incomplete');
  if (a.surface !== r.surface) bad(`it must come from ${r.surface}`);
  if (a.action !== action) bad(`it approves ${a.action === 'undo' ? 'an undo' : 'a publish'}, not this`);
  if (!roles.includes(a.approver_role)) bad(`only ${roles.join(' or ')} may approve, not ${a.approver_role}`);
  const steppedUp = Date.parse(a.step_up_at);
  const approved = Date.parse(a.approved_at);
  if (!methods.includes(a.method) || !(steppedUp <= approved) || approved - steppedUp > ttlMs)
    bad(`it needs a second factor (${methods.join(' or ')})`);
  if (a.site_id !== ctx.site_id || a.copy_id !== target.copy_id || a.content_hash !== target.content_hash)
    bad('it is for a different site, copy or content');
  if (action === 'publish') {
    if (!text(target.proposed_by)) bad('the proposal does not say who proposed it');
    if (same(a.approver, target.proposed_by!))
      refuse('RELEASE_SELF_APPROVAL', `${a.approver} proposed this change and cannot approve it`);
  }
  const expires = Math.min(Date.parse(a.expires_at), approved + ttlMs);
  if (!(approved <= now)) bad('it is dated in the future');
  if (!(now < expires)) refuse('RELEASE_APPROVAL_EXPIRED', 'the approval has expired; ask again');

  if (action === 'publish') await liveEditsGate(ctx, refuse);

  const entry: Entry = {
    kind: action,
    copy_id: target.copy_id,
    content_hash: target.content_hash,
    published_at: new Date(now).toISOString(),
    proposed_by: target.proposed_by ?? null,
    approved_by: a.approver,
    method: a.method,
    approval_id: a.id,
    restores,
  };

  // 3 and 4. One at a time, and once per approval.
  const dir = dirOf(ctx.home, ctx.site_id);
  const slotFile = join(dir, 'publish-slot.json');
  if (!SITE_ID.test(ctx.site_id)) refuse('RELEASE_NOT_FOUND', `not a site id: ${ctx.site_id}`);
  mkdirSync(dir, { recursive: true });
  const slot = JSON.stringify({ approval_id: a.id, expires_at: now + (ctx.slotTtlMs ?? 600_000) });
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(slotFile, slot, { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let heldUntil = Number.POSITIVE_INFINITY;
    try {
      heldUntil = Number(JSON.parse(readFileSync(slotFile, 'utf8')).expires_at);
    } catch {}
    if (attempt > 0 || !(now >= heldUntil))
      refuse('RELEASE_BUSY', `another publish is running on ${ctx.site_id}; try again when it finishes`);
    rmSync(slotFile, { force: true }); // left by a publish that crashed; what it did is recorded below
  }

  try {
    const log = load(ctx, refuse);
    if (log.some((x) => x.approval_id === a.id))
      refuse('RELEASE_APPROVAL_USED', `approval ${a.id} was already used once`);

    // 5. Keep what is live now before anything replaces it, so an undo can always return to it.
    const live = await ctx.site.liveCopy();
    const liveHash = await ctx.site.contentHash(live.id);
    const last = log.at(-1);
    if (!last || last.copy_id !== live.id || last.content_hash !== liveHash)
      append(ctx.home, log, ctx.site_id, {
        ...NOBODY,
        kind: 'baseline',
        copy_id: live.id,
        content_hash: liveHash,
      });

    await ctx.site.publish(target.copy_id, {
      grant_id: a.id,
      copy_id: target.copy_id,
      content_hash: target.content_hash,
      expires_at: new Date(expires).toISOString(),
    });
    const release = append(ctx.home, log, ctx.site_id, entry);
    ctx.onEvent?.({
      type: 'site.release.published',
      site_id: ctx.site_id,
      approval_id: a.id,
      release_id: release.id,
      detail:
        action === 'undo'
          ? `${restores} is live again as ${release.id}, approved by ${a.approver}`
          : `${release.id} is live, approved by ${a.approver}`,
    });
    return release;
  } finally {
    rmSync(slotFile, { force: true });
  }
}

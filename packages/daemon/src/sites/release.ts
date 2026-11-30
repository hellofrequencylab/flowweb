// FW-C-181: publish and undo for a client site. The only two ways a site copy becomes live.
//
// A publish makes an approved preview copy live. An undo puts a kept release back. Both go through
// goLive, which holds the rules the core policy sets (contracts-core/core-policy.yaml, pol_0130,
// pol_0135 and approvals.remote) so no caller can skip them:
//
//   1. The policy must still ask for an approval at L3 for this kind of publish. Anything else refuses.
//   2. The approval must come from flowweb.app, from an owner or admin, with a second factor, for this
//      site, this copy and this exact content, inside its 60 minutes, and never from the proposer.
//   3. An approval works once. Its id is kept in the release record on disk, so a restart forgets nothing.
//   4. One at a time: a slot file per site serializes publishes, like the merge slot serializes merges.
//      A slot left by a crash is settled against the platform before the next publish starts.
//   5. Every release is kept. The record ($FW_HOME/sites/<site>/releases.jsonl) is append-only and
//      hash-chained; a record that does not verify stops publishing. Nothing is removed from the
//      platform: the port has no delete and guardSite keeps the old live copy.
//
// guardSite then checks the grant again against the copy as it is at that moment. Every refusal and
// every release is reported through onEvent before the call returns or throws.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GuardedSite } from '@fw/adapters';
import { canonicalJson, sha256Hex } from '@fw/eventlog';
import { decide, type Policy } from '@fw/policy';

/** The decision flowweb.app records when an owner or admin approves a publish or an undo. */
export interface SiteApproval {
  id: string;
  surface: string;
  action: 'publish' | 'undo';
  site_id: string;
  copy_id: string;
  content_hash: string;
  approver: string;
  approver_role: string;
  method: string;
  step_up_at: string;
  approved_at: string;
  expires_at: string;
}

/** One line of the release record. `baseline` is the live site as FlowWeb found it before a publish. */
export interface Release {
  seq: number;
  id: string;
  site_id: string;
  kind: 'baseline' | 'publish' | 'undo';
  copy_id: string;
  content_hash: string;
  published_at: string | null;
  proposed_by: string | null;
  approved_by: string | null;
  method: string | null;
  approval_id: string | null;
  /** For an undo: the release that was put back. */
  restores: string | null;
  /** True when the line was written after a crash, from the slot the publish left behind. */
  recovered: boolean;
  prev_hash: string;
  hash: string;
}

export type ReleaseErrorCode =
  | 'RELEASE_POLICY'
  | 'RELEASE_APPROVAL'
  | 'RELEASE_SELF_APPROVAL'
  | 'RELEASE_APPROVAL_EXPIRED'
  | 'RELEASE_APPROVAL_USED'
  | 'RELEASE_BUSY'
  | 'RELEASE_LOG'
  | 'RELEASE_NOT_FOUND'
  | 'RELEASE_CURRENT';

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
  type: 'site.release.refused' | 'site.release.published' | 'site.release.recovered';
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
  now?: () => Date;
  onEvent?: (e: ReleaseEvent) => void;
  /** How long a publish may hold the slot before it counts as crashed. Default 10 minutes. */
  slotTtlMs?: number;
}

/** What Propose hands over: the preview copy, its content when proposed, and who proposed it. */
export interface ProposedCopy {
  copy_id: string;
  content_hash: string;
  proposed_by: string;
}

type Entry = Omit<Release, 'seq' | 'id' | 'site_id' | 'prev_hash' | 'hash'>;
interface Slot {
  entry: Entry;
  expires_at: string;
}

const SITE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ZERO = '0'.repeat(64);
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
  let log: Release[] = [];
  try {
    log = readLog(ctx.home, ctx.site_id);
  } catch (e) {
    refuse((e as ReleaseError).code, (e as Error).message);
  }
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
    recovered: false,
  };

  // 3 and 4. One at a time, and once per approval.
  const dir = dirOf(ctx.home, ctx.site_id);
  const slotFile = join(dir, 'publish-slot.json');
  if (!SITE_ID.test(ctx.site_id)) refuse('RELEASE_NOT_FOUND', `not a site id: ${ctx.site_id}`);
  mkdirSync(dir, { recursive: true });
  const slot: Slot = { entry, expires_at: new Date(now + (ctx.slotTtlMs ?? 600_000)).toISOString() };
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(slotFile, JSON.stringify(slot), { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let held: Slot | null = null;
    try {
      held = JSON.parse(readFileSync(slotFile, 'utf8')) as Slot;
    } catch {}
    if (attempt > 0 || !held || now < Date.parse(held.expires_at))
      refuse('RELEASE_BUSY', `another publish is running on ${ctx.site_id}; try again when it finishes`);
    // The earlier publish never finished. If its copy is live, it happened: keep the release.
    try {
      const log = readLog(ctx.home, ctx.site_id);
      const went = (await ctx.site.liveCopy()).id === held!.entry.copy_id;
      if (went && !log.some((x) => x.approval_id === held!.entry.approval_id)) {
        const rel = append(ctx.home, log, ctx.site_id, { ...held!.entry, recovered: true });
        ctx.onEvent?.({
          type: 'site.release.recovered',
          site_id: ctx.site_id,
          approval_id: rel.approval_id,
          release_id: rel.id,
          detail: `${rel.id} was live but not recorded after an interrupted publish; recorded now`,
        });
      }
    } catch (e) {
      if (e instanceof ReleaseError) refuse(e.code, e.message);
      throw e;
    }
    rmSync(slotFile, { force: true });
  }

  try {
    let log: Release[] = [];
    try {
      log = readLog(ctx.home, ctx.site_id);
    } catch (e) {
      refuse((e as ReleaseError).code, (e as Error).message);
    }
    if (log.some((x) => x.approval_id === a.id))
      refuse('RELEASE_APPROVAL_USED', `approval ${a.id} was already used once`);

    // 5. Keep what is live now before anything replaces it, so an undo can always return to it.
    const live = await ctx.site.liveCopy();
    const liveHash = await ctx.site.contentHash(live.id);
    const last = log.at(-1);
    if (!last || last.copy_id !== live.id || last.content_hash !== liveHash)
      append(ctx.home, log, ctx.site_id, {
        ...entry,
        kind: 'baseline',
        copy_id: live.id,
        content_hash: liveHash,
        published_at: null,
        proposed_by: null,
        approved_by: null,
        method: null,
        approval_id: null,
        restores: null,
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

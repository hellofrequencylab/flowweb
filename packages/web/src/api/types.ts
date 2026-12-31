/**
 * View models the web UI reads from fwd's local API (/api/v1).
 *
 * These are the shapes the screens need. Where a field mirrors a contract in
 * packages/contracts/json-schema (decision-card, evidence-bundle, ledger-row,
 * run-result, approval-response, event-envelope), it keeps that contract's
 * name and enum values. When FW-C-018 generates the typed client from
 * openapi.json, this file is replaced by the generated types and any
 * difference is a bug in one or the other. See API.md.
 *
 * Rule: every response carries `data_as_of` (when fwd read it from the
 * database). The UI never shows a value without knowing its age.
 */

import type { ArchetypeKey, Persona } from '@fw/contracts/persona';

export type Iso = string; // RFC 3339 timestamp
export type Sha256 = string;
export type GitSha = string;
export type Vendor = 'anthropic' | 'openai' | 'google' | 'local' | 'other';

export interface Envelope {
  data_as_of: Iso;
}

/* ---------- session ---------- */

export interface Session {
  paired_at: Iso;
  device_label?: string | null;
}

/** Hosted mirror only: machines pushing to the live site. */
export interface MachineList extends Envelope {
  machines: import('./wire').WMachine[];
}

/* ---------- status (the strip, banners, global state) ---------- */

export type KillState = 'ready' | 'stopping' | 'stopped';
export type SandboxEgress = 'enforced' | 'best_effort' | 'none';

export interface Status extends Envelope {
  kill_switch: {
    state: KillState;
    engaged_at?: Iso;
    engaged_by?: 'owner' | 'system';
    runs_halted?: number;
    runs_to_halt?: number;
    keys_revoked?: boolean;
  };
  cards_open: number;
  running_runs: number;
  oldest_card_created_at?: Iso;
  /** Missing when fwd does not report it yet: shown as Unknown, never as $0. */
  spend_today?: SpendToday;
  breaker?: { tripped: boolean; reason?: string };
  paused_by_budget?: boolean;
  /** null means not measured yet (no run has recorded a level): neutral, not a problem. */
  sandbox_egress: SandboxEgress | null;
  integrity: Integrity;
  /** Last event sequence number fwd has written. */
  last_seq: number;
  version: string;
  /** FW-C-071: undefined from an older fwd; treated as no sender. */
  sender?: SenderStatus;
}

/**
 * FW-C-071: whether a sender on the Owner's Mac reads the outbox. installed means it ran in the last 24
 * hours; last_pass_at is when it last ran, or null if it never has.
 */
export interface SenderStatus {
  installed: boolean;
  last_pass_at: Iso | null;
}

export interface SpendToday {
  usd: number;
  cap_usd: number;
  vendors_reporting: string[];
  /** Unknown when fwd does not say how many vendors are configured. */
  vendors_configured?: string[];
  forecast_usd?: number;
  estimated: boolean;
}

export interface Integrity {
  ok: boolean;
  verified_up_to_seq: number;
  checked_at: Iso;
  failed_at_seq?: number | null;
}

/* ---------- Console ---------- */

export interface DawnLog extends Envelope {
  /** null when no digest exists yet, or it failed its own check: the screen shows live counts, labelled. */
  digest: {
    id: string;
    produced_at: Iso;
    since: Iso;
    self_check_ok: boolean;
    failed_query_ids: string[];
    headline: string;
  } | null;
  since: Iso;
  rows_done: LandedRow[];
  rows_watching: LandedRow[];
  runs: { succeeded: number; failed: number; halted: number; total: number };
}

export interface LandedRow {
  row_id: string; // human id, e.g. "FW-C-019"
  ledger_row_id: string; // lr_...
  title: string;
  merged_sha: GitSha;
  probe_result_id?: string;
  probe_status: ProbeStatus;
  probe_at?: Iso;
}

/* ---------- Sign-offs ---------- */

export type CardVariant = 'approve' | 'choose' | 'answer' | 'review' | 'unblock';
export type Urgency = 'now' | 'today' | 'this_week' | 'whenever';
export type AutonomyTier = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

/** Lifecycle of a card as fwd sees it. */
export type CardState =
  | 'open'
  | 'approving' // response posted, waiting for fwd to confirm
  | 'approved'
  | 'denied'
  | 'answered'
  | 'snoozed'
  | 'expired'
  | 'withdrawn'
  | 'stale'; // head moved after the card was raised

export interface CardSummary {
  id: string;
  variant: CardVariant;
  title: string;
  project_name?: string;
  row_id?: string;
  created_at: Iso;
  deadline_at?: Iso;
  urgency: Urgency;
  state: CardState;
}

export interface CardList extends Envelope {
  cards: CardSummary[];
}

interface CardBase {
  id: string;
  variant: CardVariant;
  state: CardState;
  title: string;
  ask: string;
  urgency: Urgency;
  /** From the routing policy; null until fwd reports it (C1). */
  autonomy_tier: string | null;
  project_id: string | null;
  project_name?: string;
  row_id?: string;
  asked_by?: 'verifier' | 'chief_of_staff' | 'worker' | 'system';
  created_at: Iso;
  deadline_at?: Iso;
  default_on_timeout: string;
  evidence_bundle_id?: string;
  /** Which policy rule sent this to the Owner; null until fwd reports it (C1). */
  why: { rule_id: string; text: string } | null;
  resolution?: {
    at: Iso;
    by: 'owner' | 'system';
    decision: string;
    reason?: string;
  };
  snoozed_until?: Iso;
}

export interface ApproveCard extends CardBase {
  variant: 'approve';
  approval_id: string;
  headline: string;
  payload_preview: {
    format: 'diff' | 'text' | 'email' | 'sql' | 'invite';
    excerpt?: string;
    full_ref: string;
    payload_hash: Sha256;
  };
  head_sha: GitSha | null;
  expires_at?: Iso;
  /** The PR head fwd sees now. Differs from head_sha when the agent pushed again. */
  current_head_sha?: GitSha;
  head_observed_at?: Iso;
  pr?: { url: string; number: number };
  replacement_card_id?: string;
  risk: {
    blast_radius: string;
    reversible: boolean;
    rollback_tested?: boolean;
    scan_status: 'green' | 'warn';
  };
  cost_usd?: number | null;
  files?: DiffFileStat[];
  merge_slot?: { held: boolean; expires_at?: Iso | null } | null;
  /** FW-C-291: asked by a program on this machine through the asks folder. A plain yes or no, no diff. */
  outside?: boolean;
}

export interface ChooseCard extends CardBase {
  variant: 'choose';
  options: {
    id: string;
    label: string;
    consequence: string;
    cost_usd?: number;
    reversible?: boolean;
  }[];
  recommended_option: string;
  recommendation_reason: string;
}

export interface AnswerCard extends CardBase {
  variant: 'answer';
  question: string;
  answer_type: 'text' | 'number' | 'date' | 'yes_no' | 'choice';
  constraints?: { min?: number; max?: number; max_length?: number; choices?: string[] };
  suggested_answer?: string;
  basis_gap?: string;
}

export interface ReviewCard extends CardBase {
  variant: 'review';
  artifact: { kind: string; ref: string; title?: string };
  verifier_summary?: string;
}

export interface UnblockCard extends CardBase {
  variant: 'unblock';
  blocker: { kind: string; description: string; since: Iso };
  suggested_actions: { id: string; label: string; consequence?: string }[];
}

export type DecisionCard = ApproveCard | ChooseCard | AnswerCard | ReviewCard | UnblockCard;

export interface CardDetail extends Envelope {
  card: DecisionCard;
}

export interface DiffFileStat {
  path: string;
  added: number;
  removed: number;
}

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skipped' | 'pending';
export interface CheckSummary {
  name: string;
  kind: string;
  status: CheckStatus;
}

export type ReasonCode = 'wrong_approach' | 'not_now' | 'too_risky' | 'needs_test' | 'other';

/** POST /api/v1/cards/:id/respond. Mirrors approval-response.json for approve cards. */
export type CardResponse =
  | { decision: 'approved'; payload_hash: Sha256; head_sha: GitSha }
  | { decision: 'denied'; payload_hash?: Sha256; reason_code: ReasonCode; comment?: string }
  | { decision: 'changes_requested'; comment: string }
  | { decision: 'chosen'; option_id: string }
  | { decision: 'answered'; answer: string | null; used_default?: boolean; dont_know?: boolean }
  | { decision: 'action'; action_id: string }
  | { decision: 'snoozed'; until: Iso };

/* ---------- Evidence ---------- */

export interface Evidence extends Envelope {
  bundle_id: string;
  bundle_hash: Sha256;
  payload_hash: Sha256;
  diff_hash?: Sha256;
  subject: { kind: string; ref: string; sha?: GitSha | null };
  captured_by: 'ci_sandbox' | 'kernel';
  scan_red: boolean;
  checks: {
    name: string;
    kind: string;
    status: Exclude<CheckStatus, 'pending'>;
    ran_at: Iso;
    summary?: string;
    artifact_ref?: string;
  }[];
  independent_check?: {
    vendor: string;
    verdict: 'concur' | 'concerns' | 'reject';
    summary?: string;
    findings_ref?: string;
    same_vendor_review: boolean;
  };
  blast_radius: {
    summary: string;
    affected: string[];
    reversible: boolean;
    rollback_plan: string;
    rollback_tested: boolean;
  };
  files: DiffFileStat[];
  tests_removed_or_skipped: string[];
  probe: { exit_code: number; tail: string; duration_ms: number; output_ref?: string } | null;
  cost: { usd?: number; input_tokens?: number; output_tokens?: number; estimated: boolean };
  sandbox?: { level: SandboxEgress; controls: string[] };
  adapter?: { name: string; version: string };
  screenshots: { ref: string; viewport: string; label: string }[];
  not_verified: string[];
}

export interface ParsedDiff extends Envelope {
  /** sha256 of the raw bytes, computed in the browser. */
  sha256: Sha256;
  files: DiffFile[];
}

export interface DiffFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** n is the line's position in the raw diff, a stable key. */
  hunks: { header: string; n: number; lines: { n: number; op: '+' | '-' | ' '; text: string }[] }[];
}

/* ---------- Projects, ledger ---------- */

export interface Project {
  id: string;
  name: string;
  repo: string | null;
  status: 'active' | 'paused' | 'archived';
  /** Business or brand the project belongs to, e.g. "Frequency"; null when unlabelled. */
  brand: string | null;
  /** marketing | product | ops | sales | support | finance | other; null when unlabelled. */
  category: string | null;
  /** FW-C-087: the five brief answers, or null when there is no brief yet. */
  brief?: ProjectBriefAnswers | null;
  rows_open?: number;
  rows_in_progress?: number;
  rows_waiting_on_owner?: number;
  last_run_at?: Iso | null;
}

export interface ProjectList extends Envelope {
  projects: Project[];
}

/** Mirrors ledger-row.json status enum, plus the UI split of watching vs done. */
export type RowStatus =
  | 'open'
  | 'ready'
  | 'claimed'
  | 'running'
  | 'verifying'
  | 'awaiting_approval'
  | 'merging'
  | 'watching'
  | 'done'
  | 'blocked'
  | 'parked'
  | 'regressed';

export type ProbeStatus = 'never' | 'pass' | 'fail' | 'error';

export interface RowSummary {
  ledger_row_id: string;
  row_id: string;
  title: string;
  status: RowStatus;
  blocked_reason?: string | null;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  lane: string;
  depends_on: string[];
  last_probe: {
    status: ProbeStatus;
    at?: Iso | null;
    target_kind?: 'branch' | 'merged' | 'deployed' | 'external' | null;
  };
  last_run_id?: string | null;
  evidence_bundle_id?: string | null;
  updated_at: Iso;
}

export interface RowList extends Envelope {
  rows: RowSummary[];
}

export interface RowDetail extends Envelope {
  row: RowSummary & {
    description?: string;
    size: string;
    probe: {
      kind: string;
      measures: string;
      command: string;
      runs_against: string;
      content_hash: Sha256;
    };
    last_probe_detail?: {
      status: ProbeStatus;
      sha?: GitSha | null;
      at?: Iso | null;
      output_ref?: string | null;
    };
    premise?: { retested_at: Iso; still_valid: boolean | null };
    acceptance?: { text: string; last_result: ProbeStatus; at?: Iso | null }[];
    merged_sha?: GitSha | null;
  };
  evidence: { id: string; created_at: Iso; scan_red: boolean }[];
  runs: RunSummary[];
}

/* ---------- Runs ---------- */

export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'paused'
  | 'checking'
  | 'finished_unchecked'
  | 'artifact_verified'
  | 'claimed_unverified'
  | 'failed'
  | 'timed_out'
  | 'halted'
  | 'cancelled';

export interface RunSummary {
  run_id: string;
  row_id?: string;
  role?: 'worker' | 'verifier' | 'chief_of_staff' | 'program_lead';
  vendor: Vendor;
  adapter: string;
  status: RunStatus;
  started_at?: Iso;
  ended_at?: Iso;
  /** Last heartbeat from the agent process. "running" is only shown while this is fresh. */
  heartbeat_at?: Iso | null;
  cost_usd: number;
  cost_estimated: boolean;
  sandbox: SandboxEgress;
}

export interface RunList extends Envelope {
  runs: RunSummary[];
}

/**
 * FW-C-075: work a flow did, which fwd records as a status report rather than a run: one flow cycle
 * (kind run) or one daily digest (kind daily).
 */
export interface FlowRun {
  id: string;
  kind: 'cycle' | 'digest';
  /** The flow's key, for example neighborhood-activation; "digest" for the digest. */
  flow: string;
  outcome: 'drafted' | 'dry' | 'failed' | 'published' | 'unknown';
  drafts: number;
  /** Leads found by the hunts that ran inside this cycle. */
  found: number;
  engine?: string;
  reason?: string;
  started_at: Iso;
  ended_at: Iso;
}

export interface FlowRunList extends Envelope {
  flow_runs: FlowRun[];
}

export interface RunDetail extends Envelope {
  run: RunSummary & {
    exit_code?: number | null;
    failure_class?: string | null;
    input_tokens: number;
    output_tokens: number;
    turns: number;
    tool_version?: string | null;
    model?: string;
    branch?: string | null;
    summary?: string;
  };
  artifacts_verified: { kind: string; ref: string; sha?: string | null; verified_at?: string | null }[];
  artifacts_claimed: { id: string; kind?: string; claim: string; ref?: string }[];
  verifier?: {
    verdict: 'concur' | 'concerns' | 'reject';
    vendor: string;
    summary: string;
    same_vendor_review: boolean;
  } | null;
}

export interface RunSteps extends Envelope {
  steps: {
    id: string;
    seq: number;
    kind: string;
    label: string;
    at: Iso;
    ended_at?: Iso | null;
    excerpt?: string;
    blocked_by_policy?: string | null;
    external_text: boolean;
    cost_usd: number;
  }[];
}

export interface EventList extends Envelope {
  events: EventItem[];
}

/* ---------- Spend ---------- */

export interface Spend extends Envelope {
  today?: SpendToday;
  by_day: { day: string; usd: number }[];
  by_project: { key: string; label: string; usd: number }[];
  by_vendor: { key: string; label: string; usd: number }[];
  refused: { seq: number; at: Iso; type: string; summary: string }[];
  breaker?: {
    tripped: boolean;
    reason?: string | null;
    daily_usd: number | null;
    velocity_usd_per_hour: number | null;
  };
}

/* ---------- Flows ---------- */

export interface FlowSaturation {
  score: number;
  coverage: number;
  cadence: number;
  response: number;
}

export interface FlowArea {
  id: string;
  name: string;
  km_from_seed: number;
  population: number;
  saturation: FlowSaturation;
  signals: { targets_known: number; targets_reached: number; touches_28d: number; new_members_28d: number };
  awaiting_owner: number;
}

export type FlowDecision =
  | { kind: 'paused_budget'; summary: string }
  | { kind: 'propose_expansion'; ring: number; area_ids: string[]; summary: string }
  | { kind: 'keep_working'; summary: string }
  | { kind: 'all_saturated'; summary: string };

export interface Flow extends Envelope {
  key: string;
  name: string;
  enabled: boolean;
  tier: string;
  gate_on: string[];
  offer: { name: string; url: string; pitch: string; call_to_action: string; placeholder?: boolean };
  engine: { label: string; fallback: string; runs_on: string };
  channels: { key: string; label: string; action_class: string; placeholder?: boolean }[];
  placeholders: ('offer' | 'starting_area' | 'channels')[];
  thresholds: {
    threshold: number;
    hold_cycles: number;
    max_active_areas: number;
    ring_width_km: number;
    touches_per_target_28d: number;
    new_members_per_10k_28d: number;
  };
  open_ring: number;
  cycles_at_threshold: number;
  rings: { ring: number; open: boolean; average: number; areas: FlowArea[] }[];
  decision: FlowDecision;
  plan: { area_id: string; reason: string }[];
  steps: { key: string; label: string; outward: boolean }[];
  budget: {
    period: string;
    max_usd: number | null;
    max_turns: number | null;
    spent_usd: number;
    used_turns: number;
    since: string;
  };
  awaiting_owner_total: number;
}

export type ActivationMeasures = {
  hosts_active_28d: number;
  events_next_14d: number;
  sub_areas_covered_14d: number;
  wam: number;
};

export type LeadKind = 'host' | 'venue' | 'builder' | 'resident';
export type LeadStage = 'invite' | 'watch' | 'post_only' | 'capped' | 'blocked' | 'drop';
export type SendVia = 'founder_email' | 'frequency';

export interface ActivationTerritory {
  id: string;
  name: string;
  order: number;
  status: 'active' | 'upkeep' | 'waiting';
  borders: string[];
  population: number;
  sub_areas: { id: string; name: string; population: number }[];
  targets: ActivationMeasures;
  /** null when fwd has no metrics for the region: Unknown, never zero. */
  measures: ActivationMeasures | null;
  progress: number | null;
  qualifies: boolean | null;
  weeks_at_threshold: number;
  weeks_below: number;
  leads: Record<LeadKind, number>;
}

export interface ActivationLead {
  id: string;
  name: string;
  kind: LeadKind;
  territory_id: string;
  sub_area: string | null;
  channel: string | null;
  source: string;
  url: string;
  fit: number;
  timing: number;
  stage: LeadStage;
  reason: string;
  send_via: SendVia | null;
  funnel: { path: string; persona: string; url: string } | null;
}

export type ActivationDecision =
  | { kind: 'paused_budget'; summary: string }
  | { kind: 'keep_working'; summary: string }
  | { kind: 'propose_expansion'; territory_id: string; summary: string }
  | { kind: 'all_active'; summary: string };

export interface ActivationFlow extends Envelope {
  key: string;
  name: string;
  enabled: boolean;
  tier: string;
  gate_on: string[];
  offer: { name: string; url: string; pitch?: string; call_to_action?: string; placeholder?: boolean };
  engine: { label: string; fallback: string; runs_on: string };
  sources: { key: string; label: string; finds: string; reach: string; action_class: string }[];
  funnels: Record<LeadKind, { path: string; persona: string; placeholder?: boolean }>;
  send_routes: Record<SendVia, { label: string; one_to_one?: boolean; needs?: string[]; adds?: string[] }>;
  placeholders: string[];
  thresholds: { hold_weeks: number; upkeep_relapse_weeks: number; [k: string]: number };
  opened: string[];
  territories: ActivationTerritory[];
  leads: ActivationLead[];
  pipeline: Record<LeadStage, number>;
  decision: ActivationDecision;
  plan: { sub_areas: { territory_id: string; sub_area: string; reason: string }[]; invites: string[] };
  steps: { key: string; label: string; outward: boolean }[];
  budget: Flow['budget'];
  awaiting_owner_total: number;
}

/** A cycle's draft waiting in $FW_HOME/flows/<key>/drafts/ (GET /v1/supervisor/flows/{key}/drafts). */
export interface FlowDraft {
  id: string;
  fire_id: string | null;
  lead_id: string | null;
  channel: string | null;
  subject: string | null;
  body: string;
  status: string;
  held?: string;
  created_at: string | null;
  approved_at?: string;
  rejected_at?: string;
  edited_at?: string;
  /** FW-C-054: what the Owner says happened after they sent it by hand. */
  tag?: string;
  sent_at?: string;
  replied_at?: string;
  declined_at?: string;
  /** FW-C-102/113: the facts check. blocks stop the draft (status gate_blocked); warns only flag it. */
  gate?: { at?: string; blocks?: GateNote[]; warns?: GateNote[]; facts_from?: string };
  /** FW-C-113: a queue email's preheader line. */
  preheader?: string;
  /** Who the draft is for, as fwd names it (a queue email names its opted-in list). */
  name?: string;
  /** FW-C-065: the address an email draft goes to. */
  to?: string;
  /** FW-C-170: the public page the contact was found on. */
  source_url?: string;
  /** FW-C-171: the contact form, profile or message page a draft with no email address goes through. */
  contact_url?: string;
}

export interface GateNote {
  code: string;
  detail: string;
}

export interface FlowDrafts extends Envelope {
  drafts: FlowDraft[];
}

/** FW-C-151: the only list audience FlowWeb may stage for Email Studio. */
export interface EmailQueueDraftInput {
  asset: string;
  subject: string;
  preheader?: string;
  body: string;
  audience: 'subscribed_members';
}

/** FW-C-151: a stored email template and the local facts gate result. */
export interface EmailQueueDraftStageResult {
  draft: {
    flow: 'email-queue';
    id: string;
    kind: 'list_email';
    asset: string;
    fire_id: null;
    lead_id: string;
    channel: 'email';
    send_via: 'email_studio';
    audience: 'subscribed_members';
    name: string;
    tag: string;
    subject: string;
    preheader?: string;
    body: string;
    status: 'waiting_for_owner' | 'gate_blocked';
    created_at: Iso;
    gate: {
      at: Iso;
      blocks: GateNote[];
      warns: GateNote[];
      facts_from: string;
    };
  };
}

/** FW-C-105: one action on the Today list, as GET /v1/flows/{key}/today answers it. */
/** FW-C-255: open Aikido findings; null when Aikido is not set up or does not answer. */
export interface SecurityFindings extends Envelope {
  open: number;
  critical: number;
  high: number;
  top: { id: number | string; title: string; severity: string; url: string }[];
  checked_at: string;
}

export interface TodayAction {
  id: string;
  kind: 'cold' | 'sequence' | 'warm' | 'venue' | 'approve_lead' | 'show_up';
  draft_id: string | null;
  lead_id: string | null;
  name: string;
  niche: string | null;
  town: string | null;
  source_url: string | null;
  route: 'email' | 'dm' | 'form' | 'platform' | null;
  open_url: string | null;
  to: string | null;
  subject: string | null;
  body: string | null;
  words: number | null;
  score: number | null;
  created_at: string | null;
}

/** FW-C-105: the morning's ranked list, cut at the day's size. */
export interface TodayList extends Envelope {
  flow: string;
  size: number;
  ranked_by: 'score' | 'age';
  actions: TodayAction[];
  skips?: Record<string, number>;
}

/** FW-C-072: one value of a review dimension (a source, hunt, funnel, sub-area or message angle). */
export interface ReviewValue {
  value: string;
  name: string;
  sent: number;
  replied: number;
  signups: number;
  reply_rate: number | null;
  signup_rate: number | null;
}

export interface ReviewDimension {
  key: 'source' | 'hunt' | 'funnel' | 'sub_area' | 'angle';
  label: string;
  /** False when no sent draft carries this dimension yet. */
  tracked: boolean;
  /** How many values have at least min_sent sent. */
  judged: number;
  best: ReviewValue | null;
  worst: ReviewValue | null;
}

/** FW-C-072: what's working, from the flow's latest weekly review. */
export interface ReviewSummary extends Envelope {
  flow: string;
  state: 'none' | 'thin' | 'ready';
  at: string | null;
  week: string | null;
  min_sent: number;
  sample_ok: boolean;
  totals: Omit<ReviewValue, 'value' | 'name'>;
  dimensions: ReviewDimension[];
  learnings: string[];
}

/** FW-C-168: one thing the weekly review proposes, for the Owner to accept or decline. */
export interface ReviewProposal {
  id: string;
  kind: 'pause' | 'move';
  text: string;
  evidence: {
    pooled_rate: number | null;
    hunts: { name: string; sent: number; responded: number; from: number | null; to: number | null }[];
  };
  state: 'open' | 'accepted' | 'declined';
}
export interface ReviewProposals extends Envelope {
  flow: string;
  proposals: ReviewProposal[];
}

/* ---------- Settings / policy ---------- */

export interface PolicyFile extends Envelope {
  path: string;
  commit: GitSha;
  sha256: Sha256;
  text: string;
}

/* ---------- Events ---------- */

export interface EventItem {
  seq: number;
  ts: Iso;
  type: string;
  actor: string;
  summary: string;
}

/** Resources a live event can invalidate. Derived from the event type in live.tsx. */
export type Topic = 'status' | 'cards' | 'dawn' | 'rows' | 'runs' | 'spend';

/** GET /v1/supervisor (FW-C-033): every shipped flow, ready or held by exactly one named gate. */
export type SupervisorGate =
  | 'kill_switch'
  | 'supervisor_paused'
  | 'flow_disabled'
  | 'no_engine'
  | 'dial_unapproved'
  | 'cap_required'
  | 'budget'
  | 'open_asks'
  | 'dormant'
  | 'stalled'
  | 'wip'
  | 'not_due'
  | 'machine_busy';

/** FW-C-035: Draft only drafts; Copilot acts after your OK; Autopilot hands off to a sender outside Core. */
export type SupervisorDial = 'draft' | 'copilot' | 'autopilot';

/** FW-C-063: a flow's morning run. time and days are null when the cron is not a simple daily one. */
export interface FlowSchedule {
  time: string | null;
  days: 'daily' | 'weekdays' | null;
  cron: string;
  timezone: string;
}

/** FW-C-063: how many new people a flow reaches a day. */
export interface FlowIntensitySetting {
  per_day: number;
  auto: boolean;
  min: number;
  max: number;
}
export interface FlowIntensity extends FlowIntensitySetting {
  today: { per_day: number; why: string };
}

export interface SupervisorFlow {
  key: string;
  name: string;
  /** FW-C-096: the flow this one was rolled into; the site hides it. */
  merged_into?: string | null;
  /** FW-C-116: the name the flow ships with (name may be the Owner's), the Owner's note, and archived. */
  default_name?: string;
  note?: string | null;
  archived?: boolean;
  /** FW-C-121: the shipped flow this one is a copy of, or null. */
  copy_of?: string | null;
  enabled: boolean;
  dial: SupervisorDial;
  tier: string;
  state: 'ready' | 'held' | 'running';
  gate: SupervisorGate | null;
  reason: string;
  open_asks: number;
  budget: {
    max_usd: number | null;
    max_turns: number | null;
    period: string;
    spent_usd: number | null;
    used_turns: number | null;
  } | null;
  /** FW-C-063: when the flow's stream fires. Missing from a fwd older than FW-C-063. */
  schedule?: FlowSchedule | null;
  /** FW-C-063: new people a day, and today's number after Adjust from replies. */
  intensity?: FlowIntensity;
  /** FW-C-086: the AI account the flow's runs use; chosen when picked in Settings. Missing from an older fwd. */
  ai?: { adapter: 'claude' | 'codex'; auth?: 'signin' | 'api_key'; chosen: boolean } | null;
}

/** FW-C-087: the five questions a project brief answers. */
export interface ProjectBriefAnswers {
  what: string;
  who: string;
  voice: string;
  never: string;
  done: string;
}

/** FW-C-086: the four AI accounts a flow can use. */
export type FlowAiAccount = 'claude_plan' | 'anthropic_key' | 'chatgpt_plan' | 'openai_key';

export interface Supervisor extends Envelope {
  kill_switch: boolean;
  paused: boolean;
  max_concurrent: number;
  running: number;
  gates: SupervisorGate[];
  flows: SupervisorFlow[];
  next: string[];
  /** FW-C-071: undefined from an older fwd; treated as no sender. */
  sender?: SenderStatus;
  /** FW-C-118: what decides links to Frequency's funnel pages; undefined from an older fwd. */
  funnels_live?: FunnelsLive;
}

/** FW-C-118: the funnel links switch. live is null when each flow's own config decides. */
export interface FunnelsLive {
  live: boolean | null;
  source: 'setting' | 'env' | 'config';
  setting: boolean | null;
  env_off: boolean;
}

/** FW-C-039: GET /v1/setup. Every step is read from real state; a step not done names its fix. */
export type SetupStepId = 'machine' | 'sign_ins' | 'project' | 'brief' | 'flow' | 'live_site';

export interface SetupStep {
  id: SetupStepId;
  title: string;
  required: boolean;
  done: boolean;
  detail: string;
  fix: string | null;
}

export interface Setup extends Envelope {
  ready: boolean;
  next: SetupStepId | null;
  fwd: 'up' | 'down';
  steps: SetupStep[];
  checked_at: string;
}

/** FW-C-095: the email sender's settings Settings may change. Never a password. */
export interface SenderValues {
  mailboxes: { key: string; address: string; name: string }[];
  postal: string;
  daily_cap: number;
  per_pass: number;
  hours: { start: number; end: number; days: number[] };
}

/** FW-C-094: GET /v1/connections. Presence only: no secret value is ever in it. */
export interface ConnectionPart {
  ready: boolean;
  fix: string[];
}

export interface Connections extends Envelope {
  email: ConnectionPart & {
    settings: boolean;
    /** FW-C-095: what the settings form starts from, or null with no settings file. */
    values: SenderValues | null;
    mailboxes: { address: string; password: boolean }[];
    postal: boolean;
    claim_url: string | null;
    claim_secret: boolean;
    last_pass_at: string | null;
    running: boolean;
  };
  frequency: ConnectionPart & { site: string | null; outcomes_secret: boolean };
  ga4: ConnectionPart & {
    property_id: string | null;
    credential: string | null;
    key: boolean;
    last_pull: { ok: boolean; at: string; error?: string } | null;
  };
}

/* ---------------- paid ads flow (FW-C-048) ---------------- */

export interface AdsFigures {
  days: number;
  spend_usd: number;
  impressions: number;
  clicks: number;
  subscriptions: number;
  ctr: number | null;
  cost_per_click_usd: number | null;
  cost_per_subscription_usd: number | null;
}

/** FW-C-293: GET /v1/flows/wiki-pages. On a machine without a wiki writer only `configured: false` comes. */
export interface WikiPageRow {
  id: string;
  title: string;
  section: string;
  safety: boolean;
  state: 'held' | 'ready';
  problems: string[];
  notes: string[];
  score: number;
  round: number;
  made: string | null;
  checksum: string;
  /** Stands for everything the page shows; an answer has to name it. */
  seal: string;
  /** FW-C-294: a correction was made from a text that is in the wiki. */
  kind: 'new' | 'correction';
  answer: 'yes' | 'no' | null;
}
export interface WikiTitle {
  id: string;
  title: string;
  from: string[];
  pages: number;
}
export interface WikiPages extends Envelope {
  configured: boolean;
  status: {
    at: string;
    state: 'working' | 'waiting' | 'paused';
    why: string;
    now: string;
    minutes_today: number;
    counts: { pages: number; written: number; approved: number; waiting: number; held: number };
  } | null;
  paused: boolean;
  stopped: boolean;
  pages: WikiPageRow[];
  unreadable: number;
  titles: WikiTitle[];
}
export interface WikiPage extends WikiPageRow, Envelope {
  body: string;
  sources: {
    n: number;
    kind: 'web' | 'shelf' | 'refused';
    url: string;
    title: string;
    publisher: string;
    licence: string;
    official: boolean;
    fetched: string | null;
  }[];
  sources_cut: number;
  base: string | null;
  changes: { old: string; new: string; url: string }[];
  checks: {
    sentences: number;
    one_source: number;
    clashes: number;
    traps_sent: number;
    traps_caught: number;
  };
}

export type AdsNextMove =
  | { kind: 'waiting_for_data'; why: string }
  | { kind: 'learning'; why: string; days_left: number }
  | { kind: 'check_tracking'; why: string }
  | { kind: 'over_target'; why: string }
  | { kind: 'on_target'; why: string };

export interface AdsFlow extends Envelope {
  key: string;
  name: string;
  enabled: boolean;
  campaign: { name: string; platform: string; goal: string; landing_url?: string };
  source: { kind: string; how: string };
  target_cost_per_subscription_usd: number;
  target_is_placeholder: boolean;
  learning_days: number;
  first_day: string | null;
  last_day: string | null;
  totals: AdsFigures;
  last_7_days: AdsFigures;
  next_move: AdsNextMove;
  /** FW-C-058: the automatic Google Analytics pull, null when the config names none. */
  pull: {
    property_id: string;
    every_hours: number;
    last: { ok: boolean; at: string; days?: number; error?: string } | null;
  } | null;
}

/** FW-C-123: one agent on a team, with its personality card. Building roles have no card (nulls). */
export type TeamLevel = 'ceo' | 'exec' | 'manager' | 'staff' | 'contractor' | 'building';
export interface TeamMember {
  id: string;
  level: TeamLevel;
  department: string | null;
  title: string;
  name: string;
  default_name: string;
  archetype: string | null;
  voice: string | null;
  default_voice: string | null;
  says: string | null;
  cares_about: string | null;
  judged_on: string | null;
  never: string | null;
  escalates: string | null;
  tier: 'top' | 'mid' | 'small' | 'theirs' | 'none';
  face: string | null;
  reports_to: string | null;
  flows: string[];
  status: 'working' | 'bench';
  enabled?: boolean;
  theme?: string | null;
}

export interface TeamSetup {
  revision: number;
  brief: Record<string, string>;
  mood: Record<string, string>;
  profiles: Record<string, Record<string, string>>;
  can_undo: boolean;
}

export interface TeamSetupUpdate {
  kind: 'brief' | 'profile' | 'mood' | 'undo';
  revision: number;
  fields?: Record<string, string | null>;
  include?: string[];
}

export interface TeamMemberUpdate {
  setup?: TeamSetupUpdate;
  assign_flow?: string;
  /** FW-C-229: who holds the seat. */
  holder?: OfficeHolder;
  /** FW-C-230: put the seat in Shared Staff (or take it out) and choose the apps its work can go to. */
  seat?: { room?: 'staff' | null; apps?: OfficeApp[] };
  /** FW-C-228: add a to-do for this seat ({ name, due? }), or move, finish or remove one ({ id, ... }). */
  task?: { id?: string; name?: string; due?: string | null; done?: boolean; remove?: true; run?: true };
  /** FW-C-233: set, pause or remove the seat's daily duty. */
  duty?:
    | { name?: string; time?: string; days?: Weekday[] | null; on?: boolean; notes?: string | null }
    | { remove: true };
  /** FW-C-235: the morning brief, on the CEO's seat: chiefs report at chiefs_at, the CEO writes one page at ceo_at. */
  rollup?: { on?: boolean; chiefs_at?: string; ceo_at?: string };
  /** FW-C-236: the CEO hands a direction to seats, then reviews every part before the Owner reads one answer. */
  dispatch?: { direction: string; work: { role: string; task: string }[] };
  /** FW-C-239: a seat's standing goal: start one, the Owner's verdict, stop or wake. */
  goal?:
    | { goal: string }
    | { id: string; verdict: 'approve' | 'reject'; reason?: string | null }
    | { id: string; stop: true }
    | { id: string; wake: true };
  /** FW-C-241: the seat's personality, crafted at hire; null clears it. */
  persona?: PersonaChange | null;
  name?: string | null;
  voice?: string | null;
  enabled?: boolean;
  title?: string;
  reports_to?: string | null;
  settings?: { name?: string | null; voice?: string | null; theme?: string | null };
}

/** FW-C-123: the main team (the owner's CEO) and one per business brand. */
export interface Team {
  key: string;
  brand: string | null;
  label: string;
  members: TeamMember[];
  setup?: TeamSetup;
}

export interface Teams extends Envelope {
  teams: Team[];
}

/* ---------- office (FW-C-222) ---------- */

/** What a piece of work is doing now, in the Office's words. */
export type OfficeItemStatus = 'running' | 'checking' | 'waiting' | 'next' | 'held' | 'off' | 'done';
export type OfficeDepartmentKey = 'marketing' | 'sales' | 'operations' | 'customers' | 'finance' | 'build';

export interface OfficeItem {
  id: string;
  kind: 'flow' | 'run' | 'task';
  name: string;
  owner: string | null;
  status: OfficeItemStatus;
  gate: string | null;
  reason: string;
  dial: SupervisorDial | null;
  running: number;
  checking: number;
  drafts_waiting: number;
  open_asks: number;
  done_today: number;
  failed_today: number;
  schedule: { time: string | null; days: string | null } | null;
  started_at: Iso | null;
  /** FW-C-228: a to-do's due day (YYYY-MM-DD). */
  due?: string | null;
  /** FW-C-231: a to-do's last run, and what the seat's agent wrote while it waits on the Owner. */
  run?: 'running' | 'review' | 'failed' | 'stopped' | null;
  result?: string | null;
}

export type OfficeHolder = 'agent' | 'person' | 'remote' | 'firm';

export interface OfficeMember {
  id: string;
  name: string;
  title: string;
  /** FW-C-230: 'staff' is a seat the Owner added to Shared Staff. */
  level: 'ceo' | 'exec' | 'manager' | 'staff';
  enabled: boolean;
  reports_to: string | null;
  /** FW-C-229: who holds the seat (default an AI agent). */
  holder?: OfficeHolder;
  /** FW-C-230: the FlowWeb apps this seat's work can go to. */
  apps?: OfficeApp[];
  /** FW-C-233: the work this seat does every day on its own. */
  duty?: OfficeDuty | null;
  /** FW-C-241: the personality the Owner crafted at hire, or null; owner-facing only. */
  persona?: Persona | null;
  /** FW-C-241: the archetype the roster suggests, where the hire flow starts. */
  suggested?: ArchetypeKey | null;
}

/** FW-C-241: a change to a seat's personality: a first one needs archetype and dial; { hired: true } stamps the hire. */
export type PersonaChange = Partial<Omit<Persona, 'hired_at'>> & { hired?: true };

/** FW-C-233: a seat's daily duty: at `time` each day its agent does `name` and the result waits on the Owner. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface OfficeDuty {
  name: string;
  time: string;
  on: boolean;
  /** FW-C-279: the weekdays it runs on, or null (or absent) for every day. */
  days?: Weekday[] | null;
  notes: string | null;
  last_day: string | null;
}

/** FW-C-230: the apps a seat's work can go to. */
export type OfficeApp = 'writers-block';

export interface OfficeDepartment {
  key: OfficeDepartmentKey;
  label: string;
  lead: OfficeMember | null;
  hired: boolean;
  members: OfficeMember[];
  items: OfficeItem[];
  working: number;
  waiting: number;
  done_today: number;
}

export interface OfficeBuilding {
  team: string;
  label: string;
  brand: string | null;
  ceo: OfficeMember;
  leadership: OfficeMember[];
  departments: OfficeDepartment[];
  working_now: number;
  waiting_on_you: number;
  done_today: number;
  /** FW-C-229: to-dos the CEO holds, shown in Leadership. */
  ceo_items?: OfficeItem[];
  /** FW-C-230: seats the Owner added to Shared Staff, and their to-dos. */
  staff?: OfficeMember[];
  staff_items?: OfficeItem[];
  /** FW-C-235: the morning brief, or null when it was never set. */
  rollup?: { on: boolean; chiefs_at: string; ceo_at: string; last_day: string | null } | null;
  /** FW-C-236: work the CEO handed out: open jobs, and those answered or failed today. */
  jobs?: OfficeJob[];
  /** FW-C-239: standing goals the business's seats keep. */
  goals?: OfficeGoal[];
}

export interface OfficeGoal {
  id: string;
  role: string;
  seat: string;
  goal: string;
  status: 'active' | 'waiting' | 'dormant' | 'stopped';
  pass: number;
  empty: number;
  proposal: string | null;
  running: boolean;
  next_at: string | null;
  last_verdict: { pass: number; verdict: 'approved' | 'rejected'; reason: string | null } | null;
}

export interface OfficeJob {
  id: string;
  direction: string;
  status: 'working' | 'reviewing' | 'answered' | 'failed';
  created_at: string;
  sent_back: boolean;
  parts: {
    role: string;
    seat: string;
    task: string;
    status: 'running' | 'review' | 'failed' | 'done' | 'next';
  }[];
  review: string | null;
}

/** GET /v1/office: who is working now, where, and what waits on the Owner. */
export interface Office extends Envelope {
  seats: { max: number; used: number };
  build_runs: number;
  kill_switch: boolean;
  paused: boolean;
  waiting_on_you: number;
  open_cards: number;
  buildings: OfficeBuilding[];
  pool: { id: string; name: string; title: string }[];
  building: { id: string; name: string; title: string }[];
}

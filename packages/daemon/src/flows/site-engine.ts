// FW-C-221: one way to run the site-improvement flow's engine, shared by diagnosis (FW-C-220) and build.
// The engine is the flow's own (Settings account, else the config, else routing), its spend counts toward
// the flow's caps and the meter, and a run is refused while the kill switch is on, the Supervisor is paused
// or the flow's budget is spent. The caller chooses the folder, the goal and the scope.
import { type AdapterName, createAdapter, isAdapterName, type VendorAdapterInput } from '@fw/adapters';
import type { WorkOrder } from '@fw/contracts';
import { newId } from '@fw/eventlog';
import { DEFAULT_AGENTS } from '@fw/ledger';
import { injectCredentials } from '../creds/index.ts';
import { addFlowSpend, type CycleDeps, flowEngine, flowStream } from '../overseer/cycle.ts';
import { type FlowView, SupervisorError, supervisorView } from '../overseer/index.ts';
import { meterTurn, type Step } from '../overseer/meter.ts';
import { runCredentials } from '../pipeline/credentials.ts';
import { chooseAdapter } from '../pipeline/route.ts';
import { FLOW_KEY } from './site-improvement.ts';

export const conflict = (why: string, words: string) => new SupervisorError('CONFLICT', `${why}: ${words}`);

/** Refuses while the kill switch is on, the Supervisor is paused or the budget is spent; answers the flow's view. */
export function flowGate(d: CycleDeps): FlowView | undefined {
  const view = supervisorView({ reader: d.writer, repoRoot: d.repoRoot, fwHome: d.fwHome });
  if (view.kill_switch) throw conflict('kill_switch', 'The kill switch is engaged.');
  if (view.paused) throw conflict('paused', 'The Supervisor is paused.');
  const fv = view.flows.find((f) => f.key === FLOW_KEY);
  const b = fv?.budget;
  if (b && b.max_usd != null && b.spent_usd != null && b.spent_usd >= b.max_usd)
    throw conflict('budget', "This flow's budget for the period is spent.");
  return fv;
}

/** True when the flow is at Autopilot and the Owner's confirmation still matches. */
export const atAutopilot = (fv: FlowView | undefined) =>
  fv?.dial === 'autopilot' && fv.gate !== 'dial_unapproved';

export interface SiteRun {
  id: string;
  dir: string;
  baseCommit: string;
  title: string;
  goal: string;
  contextLinks: string[];
  touches: string[];
  forbidden: string[];
  maxDiffLines: number;
  maxTurns: number;
  wallClockS: number;
  /** The fake engine's scenario, for tests. */
  scenario: string;
  step: Step;
  item: string;
  /** FW-C-278: run this vendor rather than the flow's own (the second review). FW_VENDOR still wins. */
  adapter?: string;
}

export async function runSiteEngine(
  d: CycleDeps,
  o: SiteRun,
): Promise<{ status: string; summary: string; literals: string[]; vendor: string }> {
  const stream = flowStream(d.repoRoot, FLOW_KEY) ?? {};
  const projectId = String(stream.project_id ?? '');
  const streamId = String(stream.id ?? '');
  const engine = flowEngine(d.repoRoot, FLOW_KEY, d.fwHome);
  const adapterName =
    d.env.FW_VENDOR ??
    o.adapter ??
    engine.adapter ??
    chooseAdapter({ env: d.env, fwHome: d.fwHome, repoDir: d.repoRoot }).name;
  if (!isAdapterName(adapterName)) throw conflict('engine_failed', `unknown adapter ${adapterName}`);
  const env = { ...d.env };
  if (engine.auth && engine.adapter === adapterName) {
    if (adapterName === 'claude' && !env.FW_CLAUDE_AUTH) env.FW_CLAUDE_AUTH = engine.auth;
    if (adapterName === 'codex' && !env.FW_CODEX_AUTH) env.FW_CODEX_AUTH = engine.auth;
  }
  const adapter = (d.adapterFactory ?? createAdapter)(adapterName as AdapterName, {
    env,
    ...(adapterName === 'codex'
      ? { codex: { auth: env.FW_CODEX_AUTH === 'signin' ? 'signin' : 'api_key' } }
      : {}),
  });
  const caps = { max_turns: o.maxTurns };
  const order = {
    id: `wo_${o.id}`,
    version: 1,
    title: o.title,
    project_id: projectId,
    stream_id: streamId,
    ledger_row_id: '',
    base_commit: o.baseCommit,
    goal: o.goal,
    context_links: o.contextLinks,
    scope: { touches: o.touches, forbidden: o.forbidden },
    constraints: { max_diff_lines: o.maxDiffLines, notes: [] },
    acceptance: [{ id: 'AC1', claim: o.title, probe_command: 'fwd checks the result', expected: 'done' }],
    autonomy_tier: 'L1',
    budget: { caps, ttl_hours: 1 },
    escalate_if: [],
    output: { required_artifacts: [] },
    roles: {
      doer: DEFAULT_AGENTS.lead.id,
      verifier: DEFAULT_AGENTS.verifier.id,
      approver: { kind: 'owner', id: 'owner' },
    },
  } as unknown as WorkOrder;
  const credRequests = runCredentials(order, adapterName as AdapterName, env);
  const creds = injectCredentials(credRequests, {
    home: d.fwHome,
    ...(d.keychain !== undefined ? { keychain: d.keychain } : {}),
  });
  const handle = credRequests[0];
  const input: VendorAdapterInput = {
    schema_version: '1',
    run_id: `run_${o.id}`,
    attempt: 1,
    work_order: order,
    workspace: { path: o.dir, base_commit: o.baseCommit, read_only: false },
    credentials_handle: {
      handle_id: handle?.handle ?? 'crd_none0000',
      scopes: handle ? [...handle.scopes] : [],
      expires_at: new Date(Date.now() + 3600e3).toISOString(),
    },
    budget: caps,
    caps: { max_turns: caps.max_turns, max_wall_clock_s: o.wallClockS },
    sandbox: { isolation: 'worktree_only', network_policy: 'allowlist', egress_allowlist: [] },
    tool_allowlist: [],
    context_provenance: {
      untrusted_inputs: [],
      rule_of_two: {},
    } as unknown as VendorAdapterInput['context_provenance'],
    planner_text_is_data: true,
  };
  const run = adapter.start(input, {
    credentialEnv: creds.env,
    ...(d.signal ? { signal: d.signal } : {}),
    ...(adapterName === 'fake' ? { scenario: o.scenario } : {}),
  });
  for await (const _ of run.events) {
    // drain: the result settles after the events end
  }
  const result = await run.result;
  const usd = Number(result.cost?.usd ?? 0);
  // The flow's stream and project are in the ledger only once the flow has been turned on.
  const registered =
    streamId !== '' &&
    d.writer.get<{ id: string }>('SELECT id FROM streams WHERE id = ?', [streamId]) !== undefined;
  if (usd > 0 || result.cost?.input_tokens || result.cost?.output_tokens)
    d.writer.run(
      `INSERT INTO spend_entries(id, project_id, stream_id, kind, vendor, model, tokens_in, tokens_out, usd, idempotency_key)
       VALUES (?, ?, ?, 'model_tokens', ?, ?, ?, ?, ?, ?)`,
      [
        newId('spd'),
        registered ? projectId || null : null,
        registered ? streamId || null : null,
        result.adapter?.vendor ?? null,
        result.adapter?.model ?? null,
        result.cost?.input_tokens ?? 0,
        result.cost?.output_tokens ?? 0,
        usd,
        `site_${o.step}:${o.id}`,
      ],
    );
  addFlowSpend(d, FLOW_KEY, usd, Number(result.turns ?? 0));
  meterTurn(
    d.fwHome,
    {
      flow: FLOW_KEY,
      step: o.step,
      item: o.item,
      cost: result.cost ?? null,
      adapter: result.adapter ?? null,
    },
    d.log,
  );
  return {
    status: String(result.status),
    summary: String(result.summary ?? ''),
    literals: creds.literals,
    vendor: adapterName,
  };
}

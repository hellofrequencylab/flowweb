// FW-C-285: the small flow jobs can run on a model on the Owner's own machine.
//
// The choice lives in $FW_HOME/local-ai.json: where the model server is, which model, and which of the
// small jobs (steps) it takes. A listed step asks the local model first; when its answer does not pass the
// check fwd already applies to the flow's own AI, the answer is thrown away and the flow's own AI runs as
// before. A local turn is metered at zero dollars and adds nothing to the flow's spend. FW_VENDOR given
// when fwd starts still overrides everything, so the local model is not asked then.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAdapter, type VendorAdapterInput } from '@fw/adapters';
import { hasSecretShape } from '@fw/eventlog';
import { AdminError } from '../flows/neighborhood-admin.ts';
import { inside } from '../fs-inside.ts';
import type { CycleDeps } from './cycle.ts';
import { meterTurn } from './meter.ts';

export const LOCAL_STEPS = ['reply', 'intake', 'rewrite'] as const;
export type LocalStep = (typeof LOCAL_STEPS)[number];
/** The steps by the names Settings shows. */
export const LOCAL_STEP_INFO: { id: LocalStep; label: string; about: string }[] = [
  { id: 'reply', label: 'Reading a reply', about: "Picks a reply's intent when no keyword rule matched." },
  { id: 'intake', label: 'Reading pasted events', about: 'Finds the events in text you paste or forward.' },
  { id: 'rewrite', label: 'Rewriting a draft', about: 'Rewrites one draft from your instruction.' },
];

export interface LocalAi {
  url: string;
  model: string;
  extra: Record<string, unknown>;
  steps: LocalStep[];
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
/** Request fields the adapter sets itself; extra may not replace them. */
const RESERVED = ['model', 'messages', 'stream', 'tools', 'response_format'];
const file = (fwHome: string) => inside(fwHome, 'local-ai.json');
const bad = (message: string): never => {
  throw new AdminError(400, message);
};

/** The settings in `body`, checked. Throws AdminError(400) for anything that is not allowed. */
function parseLocalAi(body: unknown): LocalAi {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('local AI must be an object');
  const o = body as Record<string, unknown>;
  const unknown = Object.keys(o).find((k) => !['url', 'model', 'extra', 'steps'].includes(k));
  if (unknown) bad(`local AI has no setting named ${unknown}`);

  const { url, model, steps } = o;
  let at: URL | null = null;
  try {
    at = typeof url === 'string' && url.length <= 200 ? new URL(url) : null;
  } catch {
    at = null;
  }
  if (typeof url !== 'string' || !at || (at.protocol !== 'http:' && at.protocol !== 'https:'))
    return bad('url must be an http or https address of at most 200 characters');
  if (at.username || at.password) bad('url must not hold a user name or a password');
  if (/[?#]/.test(url)) bad('url must not hold a query or a hash');
  if (typeof model !== 'string' || !MODEL_RE.test(model)) return bad('model must be a model name');
  if (!Array.isArray(steps) || steps.some((s) => !(LOCAL_STEPS as readonly unknown[]).includes(s)))
    return bad(`steps must be a list of ${LOCAL_STEPS.join(', ')}`);
  if (new Set(steps).size !== steps.length) bad('steps names a step twice');

  const extra = o.extra ?? {};
  if (typeof extra !== 'object' || Array.isArray(extra)) return bad('extra must be an object');
  const fields = Object.entries(extra);
  if (fields.length > 8) bad('extra holds at most 8 fields');
  for (const [k, v] of fields) {
    if (RESERVED.includes(k)) bad(`extra cannot set ${k}`);
    const ok =
      (typeof v === 'string' && v.length <= 60) ||
      (typeof v === 'number' && Number.isFinite(v)) ||
      typeof v === 'boolean';
    if (!ok) bad(`extra.${k} must be text of at most 60 characters, a number, or true or false`);
  }
  const out: LocalAi = { url, model, extra: { ...extra }, steps: [...steps] as LocalStep[] };
  if (hasSecretShape(JSON.stringify(out)))
    bad('that looks like a key, so it was not saved. A local model needs no key.');
  return out;
}

/** The saved settings, or null when there are none or the file holds something not allowed. */
export function readLocalAi(fwHome: string): LocalAi | null {
  try {
    return parseLocalAi(JSON.parse(readFileSync(file(fwHome), 'utf8')));
  } catch {
    return null;
  }
}

/** Saves the settings. Throws AdminError(400), writing nothing, when any part is refused. */
export function writeLocalAi(fwHome: string, body: unknown): { changed: boolean; local_ai: LocalAi } {
  const local_ai = parseLocalAi(body);
  if (JSON.stringify(readLocalAi(fwHome)) === JSON.stringify(local_ai)) return { changed: false, local_ai };
  if (!existsSync(fwHome)) mkdirSync(fwHome, { recursive: true, mode: 0o700 });
  const tmp = inside(fwHome, 'local-ai.json.tmp');
  writeFileSync(tmp, `${JSON.stringify(local_ai, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file(fwHome));
  return { changed: true, local_ai };
}

/** The settings when the local model takes this step, else null. */
export function localFor(fwHome: string, step: LocalStep): LocalAi | null {
  const ai = readLocalAi(fwHome);
  return ai?.steps.includes(step) ? ai : null;
}

/**
 * Asks the local model once for one small job, when the settings give it this step and FW_VENDOR is not
 * set. `input` is the job the flow's own AI would get; `out` is the one file it writes in the run folder
 * and `read` the caller's own check of that file (null or a throw means it did not pass). Answers what
 * `read` answered, or null when the local model was not asked or its answer does not count; the file is
 * then gone, so the flow's own AI starts clean. The attempt is metered either way, at zero dollars.
 */
export async function askLocal<T>(
  d: Pick<CycleDeps, 'fwHome' | 'env' | 'log' | 'adapterFactory'>,
  o: {
    flow: string;
    step: LocalStep;
    item: string;
    input: VendorAdapterInput;
    files: string[];
    schema: Record<string, unknown>;
    out: string;
    read: () => T | null;
  },
): Promise<T | null> {
  const ai = d.env.FW_VENDOR ? null : localFor(d.fwHome, o.step);
  if (!ai) return null;
  const path = join(o.input.workspace.path, o.out);
  let answer: T | null = null;
  let cost: { input_tokens?: number; output_tokens?: number } | null = null;
  try {
    const adapter = (d.adapterFactory ?? createAdapter)('local', {
      env: d.env,
      local: { url: ai.url, model: ai.model, extra: ai.extra, files: o.files, schema: o.schema },
    });
    const run = adapter.start(o.input);
    for await (const _ of run.events) {
      // drain: the result settles after the events end
    }
    const result = await run.result;
    cost = result.cost ?? null;
    if (result.status === 'completed') answer = o.read();
  } catch {
    answer = null;
  }
  meterTurn(
    d.fwHome,
    {
      flow: o.flow,
      step: o.step,
      item: o.item,
      cost: { ...cost, usd: 0 },
      adapter: { vendor: 'local', model: ai.model },
    },
    d.log,
  );
  if (answer !== null) return answer;
  rmSync(path, { force: true });
  d.log?.(`local model: its answer for ${o.step} did not pass, so the flow's own AI is used`);
  return null;
}

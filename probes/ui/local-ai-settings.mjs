// Probe for FW-C-286 (Settings has a Local AI section: the Owner points FlowWeb at a model on his own
// machine and picks which small jobs it does): `pnpm probe ui/local-ai-settings`.
// probe-timeout-s: 180
// Tier 0.
// Surfaces: packages/web/src/settings/LocalAiSettings.tsx, packages/web/src/settings/SettingsPage.tsx and
// packages/web/src/api/client.ts (localAi); hosted/server/requests.mjs (requestOf, fwdCallFor);
// hosted/server/console.mjs (answerConsole with an injected fetch); hosted/relay/fw-relay.mjs.
// fwd's side (GET and POST /v1/local-ai) is row FW-C-285 and is not started here: the page is checked
// against a fetch stub that answers with fwd's envelope, in probes/ui/local-ai-settings.spec.tsx.
//
// The choice: { url, model, steps, extra? }. url is the server's OpenAI-compatible base address, model a
// name such as qwen3.5:4b, steps a subset of reply, intake and rewrite (none means off), extra a small
// plain object of options that the page sends back as it read it.
//
// Proves, in order:
//   1. The section exists and the Settings page renders it right after "AI for each flow".
//   2. The site's save travels as a flow.edit on the base flow carrying only local_ai, and the relay turns
//      it into POST /local-ai. An address with a sign-in, an unknown step, an unknown key and a key-shaped
//      value are refused at both ends. A site settings save still lands on /site-settings.
//   3. The relay mirrors /local-ai, so the site can read it, and Kevin cannot propose a change to it.
//   4. The component checks pass (5 of them).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const NAME = 'ui/local-ai-settings';
const BASE = 'neighborhood-activation';
const KEY = `sk-ant-api03-${'Zx9Yw8Vu'.repeat(6)}`;

await probe(NAME, async () => {
  // ---- 1. the section is on the page -------------------------------------------------------------------------
  if (!existsSync(join(root, 'packages/web/src/settings/LocalAiSettings.tsx')))
    missing('packages/web/src/settings/LocalAiSettings.tsx does not exist (row FW-C-286)');
  const page = readFileSync(join(root, 'packages/web/src/settings/SettingsPage.tsx'), 'utf8');
  check(/<AiSettings\b[^>]*\/>\s*<LocalAiSettings\b/.test(page), 'the Settings page does not render Local AI right after "AI for each flow"');

  // ---- 2. the site's save and the relay ----------------------------------------------------------------------
  const hosted = (f) => import(pathToFileURL(join(root, 'hosted/server', f)).href);
  const { requestOf, fwdCallFor } = await hosted('requests.mjs');
  const { answerConsole } = await hosted('console.mjs');
  const choice = { url: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:4b', steps: ['reply', 'intake'], extra: { reasoning_effort: 'none' } };
  const req = requestOf('POST', '/local-ai', choice);
  if (!req) missing('the site does not take POST /local-ai (row FW-C-286)');
  check(!req.error && req.kind === 'flow.edit' && req.flow === BASE && req.draft_id === null, `the save is not a flow.edit on the base flow: ${JSON.stringify(req)}`);
  check(JSON.stringify(req.payload) === JSON.stringify({ local_ai: choice }), `the request carries more than local_ai: ${JSON.stringify(req.payload)}`);
  const made = fwdCallFor(req);
  check(made?.method === 'POST' && made.path === '/local-ai' && JSON.stringify(made.body) === JSON.stringify(choice), `the relay would call ${JSON.stringify(made)}`);
  const off = fwdCallFor(requestOf('POST', '/local-ai', { ...choice, steps: [] }));
  check(off?.path === '/local-ai' && Array.isArray(off.body.steps) && off.body.steps.length === 0, 'turning every job off does not reach the machine');
  check(requestOf('GET', '/local-ai', {}) === null, 'a read of /local-ai is queued as a change');
  const refused = [
    [{ ...choice, url: 'http://someone:pass@127.0.0.1:11434/v1' }, 'an address with a user name and password'],
    [{ ...choice, url: 'ftp://127.0.0.1/v1' }, 'an address that is not http or https'],
    [{ ...choice, url: `http://127.0.0.1/${'a'.repeat(200)}` }, 'an address over 200 characters'],
    [{ ...choice, steps: ['reply', 'draft'] }, 'an unknown step'],
    [{ ...choice, model: 'two words' }, 'a model name with a space'],
    [{ ...choice, api_key: 'x' }, 'an unknown key'],
    [{ ...choice, extra: { token: KEY } }, 'a key-shaped option'],
  ];
  for (const [body, what] of refused) {
    const r = requestOf('POST', '/local-ai', body);
    check(r?.error, `the site queues ${what}`);
    check(!String(r.error).includes(KEY), 'a refusal repeats the key');
    check(fwdCallFor({ ...req, payload: { local_ai: body } }) === null, `the relay applies ${what}`);
  }
  check(fwdCallFor({ ...req, flow: 'local-pulse' }) === null, 'the relay applies a local AI save aimed at another flow');
  check(fwdCallFor(requestOf('POST', '/site-settings', { kevin: { instructions: 'Short.' } }))?.path === '/site-settings', 'a site settings save no longer lands on /site-settings');

  // ---- 3. the site can read it, and Kevin cannot change it ---------------------------------------------------
  check(/put\('\/local-ai'/.test(readFileSync(join(root, 'hosted/relay/fw-relay.mjs'), 'utf8')), 'the relay does not mirror /local-ai');
  const tool = (summary, path, body) => ({ type: 'tool_use', id: `tu_${path}`, name: 'propose_change', input: { summary, method: 'POST', path, body } });
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        stop_reason: 'tool_use',
        content: [
          { type: 'text', text: 'Here is what I would do.' },
          tool('Use the local model for everything', '/local-ai', choice),
          tool('Send 8 a day', `/supervisor/flows/${BASE}/intensity`, { per_day: 8, min: 1, max: 25 }),
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const answer = await answerConsole(
    { question: 'Use my local model', page: { path: '/', name: 'Flows', heading: 'Your flows', text: '' }, flow: BASE, history: [] },
    { env: { FW_ASSISTANT_ANTHROPIC_KEY: 'test-key-not-real' }, fetchImpl, role: 'owner', flows: null, read: async () => null },
  );
  const proposed = (answer.body?.data?.proposals ?? []).map((p) => p.path);
  check(answer.status === 200 && JSON.stringify(proposed) === JSON.stringify([`/supervisor/flows/${BASE}/intensity`]), `Kevin kept ${JSON.stringify(proposed)} (status ${answer.status})`);

  // ---- 4. the section -------------------------------------------------------------------------------------------
  const mods = join(root, 'packages/web/node_modules');
  const cfg = join(tmpDir('local-ai-settings'), 'vitest.config.mjs');
  writeFileSync(
    cfg,
    `export default ${JSON.stringify({
      root: join(root, 'packages/web'),
      esbuild: { jsx: 'automatic' },
      test: { environment: 'jsdom', include: [join(root, 'probes/ui/local-ai-settings.spec.tsx')], testTimeout: 30000 },
    }).replace(/}$/, '')}, resolve: { alias: [
      { find: /^react(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react`)} + '$1' },
      { find: /^react-dom(\\/.*)?$/, replacement: ${JSON.stringify(`${mods}/react-dom`)} + '$1' },
      { find: '@testing-library/react', replacement: ${JSON.stringify(`${mods}/@testing-library/react`)} },
    ] } };\n`,
  );
  const r = spawnSync(join(root, 'node_modules/.bin/vitest'), ['run', '--config', cfg], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = out.split('\n').filter((l) => /✗|×|FAIL|AssertionError|Error:/.test(l)).slice(0, 8);
  check(r.status === 0, `the Local AI section checks failed (exit ${r.status}):\n${failed.join('\n') || out.slice(-800)}`);
  check(/Tests\s+5 passed/.test(out), `expected 5 Local AI section checks to pass:\n${out.slice(-400)}`);
});

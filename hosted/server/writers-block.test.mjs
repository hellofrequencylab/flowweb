import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedAppRoutes } from './writers-block.mjs';

const accountId = '5ce93a13-c62c-41dc-a8a3-cbe18fb7ef63';
const projectId = '65a8809a-a3a9-461f-bf42-b8fd337736a0';
const base = '/apps/writers-block';
const projects = `${base}/projects`;
const item = `${projects}/${projectId}`;
const project = {
  id: projectId,
  title: 'Essay',
  revision: 2,
  created_at: '2026-12-05T00:00:00.000Z',
  updated_at: '2026-12-05T00:00:00.000Z',
  content: {
    type: 'writers-block', format: 'essay', source: 'draft', status: 'draft',
    original: 'The first draft.',
    brief: { reader: 'A friend', idea: 'Change', outcome: 'See a choice', channel: '', confirmed: true },
    sections: [
      { id: 'scene', title: 'Scene', purpose: 'Start in a scene', text: 'It was cold.\n\nI left anyway.', skipped: false },
      { id: 'notes', title: 'Notes', purpose: '', text: 'Private notes', skipped: true },
    ],
  },
};

function fixture({ role = 'owner', enabled = true, present = true } = {}) {
  const calls = [];
  const supa = async (path, { token, method = 'GET', body }) => {
    calls.push({ path, method, body });
    assert.equal(token, 'writer-token');
    if (path.startsWith('/rest/v1/fw_account_apps?')) {
      assert.ok(path.includes(accountId));
      return { ok: true, data: [{ enabled }] };
    }
    if (path.startsWith('/rest/v1/writers_block_projects?')) {
      assert.ok(path.includes(accountId));
      return { ok: true, data: present ? [project] : [] };
    }
    assert.equal(method, 'POST');
    assert.equal(body.p_account_id, accountId);
    if (path.endsWith('/fw_set_account_app')) {
      assert.equal(body.p_app_key, 'writers-block');
      enabled = body.p_enabled;
      return { ok: true, data: [{ enabled }] };
    }
    if (path.endsWith('/writers_block_create_project')) {
      return { ok: true, data: [{ ...project, revision: 1, title: body.p_title, content: body.p_content }] };
    }
    assert.equal(body.p_project_id, projectId);
    if (!present) return { ok: false, status: 404, data: { code: 'PT404' } };
    if (path.endsWith('/writers_block_export_project') && body.p_expected_revision === 1) {
      return { ok: true, data: [{ ...project, title: '', revision: 1 }] };
    }
    if (body.p_expected_revision !== project.revision) return { ok: false, status: 409, data: { code: 'PT409' } };
    if (path.endsWith('/writers_block_update_project')) {
      return { ok: true, data: [{ ...project, revision: 3, title: body.p_title, content: body.p_content }] };
    }
    if (path.endsWith('/writers_block_delete_project')) {
      present = false;
      return { ok: true, data: [project] };
    }
    assert.fail(`Unexpected mock request ${path}`);
  };
  const route = (method, path, body) => {
    const url = new URL(path, 'https://flowweb.test');
    const request = new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const ok = (status, data) => Response.json({ data }, { status });
    const err = (status, code, message, details) => Response.json({ error: { code, message, details } }, { status });
    return hostedAppRoutes({
      request, method, path: url.pathname, params: url.searchParams, account: { id: accountId, role },
      token: 'writer-token', supa, ok, err,
    });
  };
  return { route, calls };
}

test('an account owner can enable and disable Writers Block', async () => {
  const { route } = fixture({ enabled: false });
  const init = await route('GET', '/apps');
  assert.deepEqual(await init.json(), {
    data: { apps: [{
      id: 'writers-block', name: 'Writers Block',
      description: 'Develop an idea, notes, or a draft into a piece you’re ready to share.', path: base, active: false,
    }], can_manage: true },
  });
  const activate = await route('POST', `${base}/activate`);
  assert.equal((await activate.json()).data.app.active, true);
  const disable = await route('DELETE', `${base}/activate`);
  assert.equal((await disable.json()).data.app.active, false);
});

test('helpers cannot toggle app availability', async () => {
  const { route, calls } = fixture({ role: 'helper' });
  const response = await route('POST', `${base}/activate`);
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test('project writes use the selected account and expected revision', async () => {
  const { route, calls } = fixture();
  const body = { title: 'Revised essay', content: project.content };
  const create = await route('POST', projects, body);
  assert.equal(create.status, 201);
  assert.equal((await create.json()).data.project.revision, 1);
  const stale = await route('PATCH', item, { ...body, revision: 1 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.details.current_revision, 2);
  const update = await route('PATCH', item, { ...body, revision: 2 });
  assert.equal((await update.json()).data.project.revision, 3);
  const deleted = await route('DELETE', item, { revision: 2 });
  assert.equal(deleted.status, 204);
  const missing = await route('GET', item);
  assert.equal(missing.status, 404);
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 4);
});

test('disabled apps allow private reads and historical exports while blocking edits and coaching', async () => {
  const { route } = fixture({ enabled: false });
  const editor = await route('GET', item);
  assert.equal(editor.status, 200);
  assert.equal((await editor.json()).data.project.revision, 2);
  const edit = await route('PATCH', item, project);
  assert.equal(edit.status, 403);
  const coaching = await route('POST', `${item}/coach`, { revision: 2, operation: 'review' });
  assert.equal(coaching.status, 403);
  const markdown = await route('GET', `${item}/export?revision=1&format=markdown`);
  assert.equal(markdown.status, 200);
  assert.equal((await markdown.json()).data.text, '## Scene\n\nIt was cold.\n\nI left anyway.');
});

test('coaching uses only an accessible project at the requested revision', async () => {
  const { route } = fixture();
  const stale = await route('POST', `${item}/coach`, { revision: 1, operation: 'review' });
  assert.equal(stale.status, 409);
  const coaching = await route('POST', `${item}/coach`, { revision: 2, operation: 'review' });
  assert.equal(coaching.status, 200);
  assert.equal((await coaching.json()).data.coaching.inputRevision, 2);
  const invisible = await fixture({ present: false }).route('POST', `${item}/coach`, { revision: 2, operation: 'review' });
  assert.equal(invisible.status, 404);
});

test('explicit model requests require valid consent, role, and server configuration', async () => {
  const previous = process.env.FW_WRITERS_BLOCK_MODEL_ENABLED;
  process.env.FW_WRITERS_BLOCK_MODEL_ENABLED = 'false';
  try {
    const { route } = fixture();
    const list = await route('GET', projects);
    assert.equal((await list.json()).data.modelAvailable, false);
    const badFlag = await route('POST', `${item}/coach`, { revision: 2, useModel: 'true' });
    assert.equal(badFlag.status, 400);
    const unsupported = await route('POST', `${item}/coach`, { revision: 2, operation: 'edit', useModel: true });
    assert.equal(unsupported.status, 400);
    const disabled = await route('POST', `${item}/coach`, { revision: 2, useModel: true });
    assert.equal(disabled.status, 503);
    const viewer = await fixture({ role: 'viewer' }).route('POST', `${item}/coach`, { revision: 2, useModel: true });
    assert.equal(viewer.status, 403);
    const local = await route('POST', `${item}/coach`, { revision: 2, useModel: false });
    assert.equal(local.status, 200);
  } finally {
    if (previous === undefined) delete process.env.FW_WRITERS_BLOCK_MODEL_ENABLED;
    else process.env.FW_WRITERS_BLOCK_MODEL_ENABLED = previous;
  }
});

test('opted-in coaching invokes the provider only for current, private drafts and respects burst limits', async (t) => {
  const settings = {
    FW_WRITERS_BLOCK_MODEL_ENABLED: 'true',
    FW_ASSISTANT_ANTHROPIC_KEY: `sk-ant-api03-${['unit', 'test', 'not', 'a', 'secret'].join('-')}`,
  };
  for (const [name, value] of Object.entries(settings)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const provider = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const { route } = fixture();
  const list = await route('GET', projects);
  assert.equal((await list.json()).data.modelAvailable, true);

  const stale = await route('POST', `${item}/coach`, { revision: 1, operation: 'review', useModel: true });
  assert.equal(stale.status, 409);
  const local = await route('POST', `${item}/coach`, { revision: 2, operation: 'review' });
  assert.equal(local.status, 200);
  assert.equal(provider.mock.callCount(), 0);

  for (let index = 0; index < 6; index += 1) {
    const response = await route('POST', `${item}/coach`, { revision: 2, operation: 'review', useModel: true });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.coaching.modelStatus, 'fallback');
  }
  const limited = await route('POST', `${item}/coach`, { revision: 2, operation: 'review', useModel: true });
  assert.equal(limited.status, 429);
  assert.equal(provider.mock.callCount(), 6);
});

test('malformed project content never reaches the mutation endpoint', async () => {
  const { route, calls } = fixture();
  const response = await route('POST', projects, { title: 'Invalid', content: { ...project.content, sections: [] }, revision: 2 });
  // Empty outlines are a valid starting point.
  assert.equal(response.status, 201);
  const rejected = await route('POST', projects, { title: 'Invalid', content: { ...project.content, sections: [{ id: 'a' }] } });
  assert.equal(rejected.status, 400);
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1);
});

test('the hosted API dispatches apps after authentication and account selection without the relay', async (t) => {
  for (const [name, value] of Object.entries({
    SUPABASE_URL: 'https://database.example.test',
    SUPABASE_ANON_KEY: 'public-test-key',
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const { GET, POST } = await import('../../api/v1.mjs');
  const calls = [];
  let role = 'owner';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    calls.push(path);
    assert.equal(options.headers.authorization, 'Bearer writer-token');
    if (path === '/auth/v1/user') return Response.json({ email: 'writer@example.test' });
    if (path === '/rest/v1/rpc/fw_my_accounts') {
      return Response.json([{ id: accountId, name: 'Business', role, flows: null }]);
    }
    if (path === '/rest/v1/fw_account_apps') return Response.json([{ enabled: false }]);
    if (path === '/rest/v1/rpc/writers_block_export_project') {
      assert.deepEqual(JSON.parse(options.body), {
        p_account_id: accountId, p_project_id: projectId, p_expected_revision: 2,
      });
      return Response.json([project]);
    }
    assert.fail(`Hosted apps unexpectedly used ${path}`);
  });
  const request = (method, path, account = accountId) => {
    const target = new URL(path, 'https://flowweb.test');
    target.searchParams.set('__p', target.pathname.slice(1));
    target.pathname = '/api/v1';
    return new Request(target, {
      method,
      headers: { authorization: 'Bearer writer-token', 'x-fw-account': account },
    });
  };
  assert.equal((await GET(new Request('https://flowweb.test/v1/apps'))).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await GET(request('GET', '/apps', projectId))).status, 403);
  const catalog = await GET(request('GET', '/apps'));
  assert.equal(catalog.status, 200);
  assert.equal((await catalog.json()).data.apps[0].active, false);
  const exported = await GET(request('GET', `${item}/export?revision=2&format=markdown`));
  assert.equal(exported.status, 200);
  assert.match((await exported.json()).data.text, /^# Essay/);
  role = 'helper';
  assert.equal((await POST(request('POST', `${base}/activate`))).status, 403);
  assert.ok(!calls.some(path => path.includes('fw_mirror')));
});

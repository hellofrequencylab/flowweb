import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftRequestOf, fwdCallFor, requestOf, senderHold } from '../server/requests.mjs';

const P = '/supervisor/flows/neighborhood-activation/drafts/hnt_1-a';

test('draft changes become draft requests; flow controls are not draft requests', () => {
  assert.equal(draftRequestOf('POST', `${P}/approve`, {}).kind, 'draft.approve');
  assert.equal(draftRequestOf('POST', '/supervisor/flows/neighborhood-activation/enable', {}), null);
  assert.equal(draftRequestOf('GET', `${P}/edit`, {}), null);
  assert.deepEqual(draftRequestOf('POST', `${P}/reject`, { anything: 1 }), {
    kind: 'draft.reject',
    flow: 'neighborhood-activation',
    draft_id: 'hnt_1-a',
    payload: {},
  });
});

test('an edit keeps only subject and body, and bad input is refused', () => {
  assert.deepEqual(draftRequestOf('POST', `${P}/edit`, { subject: 'S', body: 'B', status: 'handed_off' }).payload, {
    subject: 'S',
    body: 'B',
  });
  assert.ok(draftRequestOf('POST', `${P}/edit`, {}).error);
  assert.ok(draftRequestOf('POST', `${P}/edit`, { body: '  ' }).error);
  assert.ok(draftRequestOf('POST', `${P}/edit`, { subject: 3 }).error);
  assert.ok(draftRequestOf('POST', `${P}/edit`, { body: 'x'.repeat(20_001) }).error);
  assert.ok(draftRequestOf('POST', '/supervisor/flows/../drafts/x/edit', { body: 'b' }).error);
});

test('a rewrite needs an instruction', () => {
  assert.ok(draftRequestOf('POST', `${P}/rewrite`, {}).error);
  assert.equal(draftRequestOf('POST', `${P}/rewrite`, { instruction: ' warmer ' }).payload.instruction, 'warmer');
  assert.deepEqual(draftRequestOf('POST', `${P}/rewrite`, { instruction: 'x', body: 'B', status: 1 }).payload, {
    instruction: 'x',
    body: 'B',
  });
  assert.deepEqual(
    fwdCallFor({ kind: 'draft.rewrite', flow: 'f', draft_id: 'd', payload: { instruction: 'x', body: 'B' } }).body,
    { instruction: 'x', body: 'B' },
  );
});

test('the relay calls only the matching fwd draft route', () => {
  const r = { kind: 'draft.edit', flow: 'neighborhood-activation', draft_id: 'hnt_1-a', payload: { body: 'B', x: 1 } };
  assert.deepEqual(fwdCallFor(r), { method: 'POST', path: `${P}/edit`, body: { body: 'B' } });
  assert.deepEqual(fwdCallFor({ ...r, kind: 'draft.approve' }), { method: 'POST', path: `${P}/approve`, body: {} });
  assert.equal(fwdCallFor({ ...r, kind: 'draft.send' }), null);
  assert.equal(fwdCallFor({ ...r, flow: '../x' }), null);
  assert.deepEqual(fwdCallFor({ ...r, kind: 'draft.reject' }), { method: 'POST', path: `${P}/reject`, body: {} });
});

test('a mark carries only a known outcome, and the relay maps it to the mark route', () => {
  assert.deepEqual(draftRequestOf('POST', `${P}/mark`, { outcome: 'replied', status: 'handed_off' }).payload, {
    outcome: 'replied',
  });
  assert.ok(draftRequestOf('POST', `${P}/mark`, {}).error);
  assert.ok(draftRequestOf('POST', `${P}/mark`, { outcome: 'approved' }).error);
  assert.deepEqual(fwdCallFor({ kind: 'draft.mark', flow: 'f', draft_id: 'd', payload: { outcome: 'declined' } }), {
    method: 'POST',
    path: '/supervisor/flows/f/drafts/d/mark',
    body: { outcome: 'declined' },
  });
  assert.equal(fwdCallFor({ kind: 'draft.mark', flow: 'f', draft_id: 'd', payload: { outcome: 'send' } }), null);
});

test('flow controls become requests, and Autopilot, the kill switch and budgets do not', () => {
  const S = '/supervisor/flows/neighborhood-activation';
  assert.deepEqual(requestOf('POST', `${S}/enable`, { x: 1 }), {
    kind: 'flow.enable',
    flow: 'neighborhood-activation',
    draft_id: null,
    payload: {},
  });
  assert.equal(requestOf('POST', '/supervisor/pause', {}).flow, 'all');
  assert.deepEqual(requestOf('POST', `${S}/dial`, { stop: 'copilot' }).payload, { stop: 'copilot' });
  assert.match(requestOf('POST', `${S}/dial`, { stop: 'autopilot' }).error, /Autopilot is set on your Mac/);
  assert.equal(requestOf('POST', '/kill-switch/release', {}), null);
  assert.equal(requestOf('POST', `${S}/budget`, {}), null);
  assert.equal(requestOf('GET', `${S}/enable`, {}), null);
  assert.ok(requestOf('POST', '/supervisor/flows/Bad Flow/run', {}).error);
});

test('hunts and do-not-contact become requests with only their own fields', () => {
  const F = '/flows/neighborhood-activation';
  const saved = requestOf('POST', `${F}/hunts`, { name: 'N', looking_for: 'L', region: 'r', every_days: 1, id: 'x' });
  assert.deepEqual(saved.payload, { name: 'N', looking_for: 'L', region: 'r', every_days: 1 });
  assert.ok(requestOf('POST', `${F}/hunts`, { name: 'N' }).error);
  assert.equal(requestOf('DELETE', `${F}/hunts/hnt_ab12`, undefined).kind, 'hunt.remove');
  assert.ok(requestOf('POST', `${F}/hunts/../run`, {}).error);
  assert.deepEqual(fwdCallFor(requestOf('DELETE', `${F}/hunts/hnt_ab12`)), {
    method: 'DELETE',
    path: `${F}/hunts/hnt_ab12`,
    body: undefined,
  });
  assert.deepEqual(requestOf('POST', `${F}/do-not-contact`, { lead_id: 'l1', reason: ' no ' }).payload, {
    lead_id: 'l1',
    reason: 'no',
  });
  assert.ok(requestOf('POST', `${F}/do-not-contact`, { email: 'a@b.c' }).error);
});

test('a do-not-contact sent from a copy lands on the shared list of its base flow (FW-C-248)', () => {
  const body = { email: '@example.org', reason: 'They said no' };
  for (const flow of ['neighborhood-activation--studios', 'neighborhood-activation']) {
    const request = requestOf('POST', `/flows/${flow}/do-not-contact`, body);
    assert.equal(request.kind, 'flow.block');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: '/flows/neighborhood-activation/do-not-contact', body });
  }
});

test('a morning run time and people a day become requests, checked like fwd checks them (FW-C-063)', () => {
  const S = '/supervisor/flows/neighborhood-activation';
  const sch = requestOf('POST', `${S}/schedule`, { time: '05:30', days: 'daily', sneaky: 1 });
  assert.deepEqual(sch, { kind: 'flow.schedule', flow: 'neighborhood-activation', draft_id: null, payload: { time: '05:30', days: 'daily' } });
  assert.deepEqual(fwdCallFor(sch), { method: 'POST', path: `${S}/schedule`, body: { time: '05:30', days: 'daily' } });
  const int = requestOf('POST', `${S}/intensity`, { per_day: 6 });
  assert.deepEqual(int.payload, { per_day: 6, auto: false, min: 1, max: 25 });
  assert.equal(fwdCallFor(int).path, `${S}/intensity`);
  for (const [path, body] of [
    [`${S}/schedule`, { time: '5:30', days: 'daily' }],
    [`${S}/schedule`, { time: '05:30', days: 'weekends' }],
    [`${S}/intensity`, { per_day: 0 }],
    [`${S}/intensity`, { per_day: 8, min: 9, max: 20 }],
    [`${S}/intensity`, { per_day: '8' }],
  ])
    assert.ok(requestOf('POST', path, body).error, `${path} ${JSON.stringify(body)} should be refused`);
  assert.equal(requestOf('GET', `${S}/schedule`, {}), null);
  assert.equal(fwdCallFor({ kind: 'flow.intensity', flow: 'neighborhood-activation', payload: { per_day: 99 } }), null);
});

test('FW-C-071: a site move to Copilot or Autopilot waits for a sender on the Mac', () => {
  const dial = (stop) => ({ kind: 'flow.dial', flow: 'neighborhood-activation', draft_id: null, payload: { stop } });
  const none = { installed: false, last_pass_at: null };
  const here = { installed: true, last_pass_at: '2026-11-10T17:40:00Z' };
  for (const stop of ['copilot', 'autopilot']) {
    assert.match(senderHold(dial(stop), none), /Needs a sender on your Mac/);
    assert.match(senderHold(dial(stop), undefined), /sender/);
    assert.equal(senderHold(dial(stop), here), null);
  }
  assert.equal(senderHold(dial('draft'), none), null);
  assert.equal(senderHold({ kind: 'draft.reject', flow: 'neighborhood-activation', payload: {} }, none), null);
});

test('the funnel links switch becomes links.funnels with only live, and the relay maps it back', () => {
  for (const live of [true, false, null]) {
    const r = requestOf('POST', '/supervisor/funnels-live', { live, other: 1 });
    assert.deepEqual(r, { kind: 'links.funnels', flow: 'all', draft_id: null, payload: { live } });
    assert.deepEqual(fwdCallFor(r), { method: 'POST', path: '/supervisor/funnels-live', body: { live } });
  }
  assert.ok(requestOf('POST', '/supervisor/funnels-live', { live: 'on' }).error);
  assert.ok(requestOf('POST', '/supervisor/funnels-live', {}).error);
  assert.equal(requestOf('GET', '/supervisor/funnels-live', {}), null);
  assert.equal(fwdCallFor({ kind: 'links.funnels', flow: 'all', payload: { live: 1 } }), null);
});

test('FW-C-124: a flow copy carries only name, note and slug, and the relay maps it back', () => {
  const r = requestOf('POST', '/supervisor/flows/neighborhood-activation/copy', { name: ' Austin ', slug: 'austin', extra: 1 });
  assert.deepEqual(r, { kind: 'flow.copy', flow: 'neighborhood-activation', draft_id: null, payload: { name: 'Austin', slug: 'austin' } });
  assert.deepEqual(fwdCallFor({ id: 'r1', ...r }), {
    method: 'POST',
    path: '/supervisor/flows/neighborhood-activation/copy',
    body: { name: 'Austin', slug: 'austin' },
  });
  assert.ok(requestOf('POST', '/supervisor/flows/paid-ads/copy', { slug: 'Bad Slug' }).error);
  assert.ok(requestOf('POST', '/supervisor/flows/paid-ads/copy', { note: 'x'.repeat(501) }).error);
  assert.equal(requestOf('GET', '/supervisor/flows/paid-ads/copy', {}), null);
});

test('FW-C-165: a flow copy may name a built profile, and the relay carries it to fwd', () => {
  const r = requestOf('POST', '/supervisor/flows/neighborhood-activation/copy', { profile: 'studios' });
  assert.deepEqual(r, { kind: 'flow.copy', flow: 'neighborhood-activation', draft_id: null, payload: { profile: 'studios' } });
  assert.deepEqual(fwdCallFor({ id: 'r1', ...r }), {
    method: 'POST',
    path: '/supervisor/flows/neighborhood-activation/copy',
    body: { profile: 'studios' },
  });
  for (const profile of ['Bad Slug', '../studios', 'x'.repeat(31), 7])
    assert.ok(requestOf('POST', '/supervisor/flows/neighborhood-activation/copy', { profile }).error);
  assert.equal(fwdCallFor({ kind: 'flow.copy', flow: 'neighborhood-activation', payload: { profile: '../x' } }), null);
});

test('renaming an agent becomes team.edit with only name and voice, and the relay maps it back (FW-C-123)', () => {
  const r = requestOf('POST', '/team/frequency/ceo', { name: ' Nova ', other: 1 });
  assert.deepEqual(r, { kind: 'team.edit', flow: 'all', draft_id: null, payload: { team: 'frequency', role: 'ceo', name: 'Nova' } });
  assert.deepEqual(fwdCallFor(r), { method: 'POST', path: '/team/frequency/ceo', body: { name: 'Nova' } });
  assert.ok(requestOf('POST', '/team/frequency/ceo', {}).error);
  assert.ok(requestOf('POST', '/team/frequency/ceo', { voice: 'x'.repeat(201) }).error);
  assert.ok(requestOf('POST', '/team/Bad Team/ceo', { name: 'X' }).error);
  assert.equal(requestOf('GET', '/team/frequency/ceo', {}), null);
  assert.equal(fwdCallFor({ kind: 'team.edit', flow: 'all', payload: { team: 'main', role: 'ceo' } }), null);
});

test('FW-C-151 stages only a validated opted-in email template through the relay', () => {
  const path = '/flows/email-queue/drafts';
  const body = {
    asset: 'reengagement-14-day',
    subject: 'A note from Frequency',
    preheader: 'A few updates for you',
    body: 'Here is what is new.',
    audience: 'subscribed_members',
  };
  const request = requestOf('POST', path, body);
  assert.deepEqual(request, {
    kind: 'email-queue.stage',
    flow: 'email-queue',
    draft_id: null,
    payload: body,
  });
  assert.deepEqual(fwdCallFor(request), {
    method: 'POST',
    path,
    body,
  });

  const boundaryBody = {
    asset: 'a'.repeat(48),
    subject: 's'.repeat(200),
    preheader: 'p'.repeat(200),
    body: 'b'.repeat(10_000),
    audience: 'subscribed_members',
  };
  assert.deepEqual(requestOf('POST', path, boundaryBody).payload, boundaryBody);

  const withoutPreheader = { ...body };
  delete withoutPreheader.preheader;
  assert.deepEqual(requestOf('POST', path, withoutPreheader).payload, withoutPreheader);
  assert.equal(requestOf('GET', path, body), null);
  assert.equal(requestOf('POST', '/flows/neighborhood-activation/drafts', body), null);
  assert.equal(requestOf('POST', '/flows/email-queue/send', body), null);
  assert.equal(requestOf('POST', '/flows/email-queue/schedule', body), null);
  assert.equal(requestOf('POST', '/flows/email-queue/drafts/approve', body), null);
  assert.match(
    requestOf('POST', '/supervisor/flows/email-queue/schedule', { time: '09:00', days: 'daily' }).error,
    /cannot be scheduled/,
  );
});

test('FW-C-151 refuses invalid, unsupported, oversized or action-bearing email requests', () => {
  const path = '/flows/email-queue/drafts';
  const body = {
    asset: 'whats-new',
    subject: 'A note from Frequency',
    body: 'Here is what is new.',
    audience: 'subscribed_members',
  };
  const invalid = [
    [{ ...body, audience: 'all_contacts' }, /audience/],
    [{ ...body, asset: 'Bad Asset' }, /asset/],
    [{ ...body, asset: 'a'.repeat(49) }, /asset/],
    [{ ...body, subject: ' ' }, /subject/],
    [{ ...body, subject: 's'.repeat(201) }, /subject/],
    [{ ...body, preheader: '' }, /preheader/],
    [{ ...body, preheader: 'p'.repeat(201) }, /preheader/],
    [{ ...body, body: '' }, /body/],
    [{ ...body, body: 'b'.repeat(10_001) }, /body/],
    [{ ...body, send: true }, /unsupported field/],
    [{ ...body, scheduled_at: '2026-11-12T09:00:00-08:00' }, /unsupported field/],
    [{ ...body, provider: 'gmail' }, /unsupported field/],
    [{ ...body, extra: 'ignored fields are not accepted' }, /unsupported field/],
    [{ asset: body.asset, subject: body.subject, audience: body.audience }, /body/],
  ];
  for (const [candidate, message] of invalid) {
    const result = requestOf('POST', path, candidate);
    assert.match(result.error, message, JSON.stringify(candidate));
  }
  assert.match(requestOf('POST', path, []).error, /object/);
  assert.equal(
    fwdCallFor({
      kind: 'email-queue.stage',
      flow: 'email-queue',
      draft_id: null,
      payload: { ...body, audience: 'all_contacts' },
    }),
    null,
  );
  assert.equal(
    fwdCallFor({ kind: 'email-queue.stage', flow: 'email-queue', draft_id: body.asset, payload: body }),
    null,
  );
  assert.equal(
    fwdCallFor({ kind: 'email-queue.stage', flow: 'neighborhood-activation', draft_id: null, payload: body }),
    null,
  );
  assert.equal(
    fwdCallFor({ kind: 'email.send', flow: 'email-queue', draft_id: null, payload: body }),
    null,
  );
  assert.equal(
    fwdCallFor({ kind: 'email.schedule', flow: 'email-queue', draft_id: null, payload: body }),
    null,
  );
  assert.equal(
    fwdCallFor({
      kind: 'flow.schedule',
      flow: 'email-queue',
      payload: { time: '09:00', days: 'daily' },
    }),
    null,
  );
});

test('FW-C-151 requires sign-in and propagates the Owner-only queue refusal', async () => {
  const priorUrl = process.env.SUPABASE_URL;
  const priorKey = process.env.SUPABASE_ANON_KEY;
  const priorFetch = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://flowweb-test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';

  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: init.method ?? 'GET', authorization: init.headers?.authorization });
    if (url.pathname === '/auth/v1/user')
      return new Response(JSON.stringify({ email: 'member@example.test' }), { status: 200 });
    if (url.pathname === '/rest/v1/rpc/fw_my_accounts')
      return new Response(JSON.stringify([{ id: '11111111-1111-4111-8111-111111111111', role: 'helper', flows: ['email-queue'] }]), {
        status: 200,
      });
    if (url.pathname === '/rest/v1/rpc/fw_request')
      return new Response(JSON.stringify({ code: '42501', message: 'Owner role required' }), { status: 403 });
    throw new Error(`unexpected Supabase request: ${url.pathname}`);
  };

  try {
    const { POST } = await import(`../../api/v1.mjs?fwc151-auth-test=${Date.now()}`);
    const endpoint = 'https://flowweb.test/api/v1?__p=flows/email-queue/drafts';
    const body = JSON.stringify({
      asset: 'whats-new',
      subject: 'A note from Frequency',
      body: 'Here is what is new.',
      audience: 'subscribed_members',
    });

    const unauthenticated = await POST(
      new Request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
    );
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(calls, [], 'an unsigned request must not contact Supabase or queue work');

    const denied = await POST(
      new Request(endpoint, {
        method: 'POST',
        headers: { authorization: 'Bearer test-user-token', 'content-type': 'application/json' },
        body,
      }),
    );
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.code, 'forbidden');
    assert.deepEqual(
      calls.map(({ path }) => path),
      ['/auth/v1/user', '/rest/v1/rpc/fw_my_accounts', '/rest/v1/rpc/fw_request'],
      'a denied non-Owner request must stop at the Owner-gated RPC, before relay or local draft handling',
    );
  } finally {
    globalThis.fetch = priorFetch;
    if (priorUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = priorUrl;
    if (priorKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = priorKey;
  }
});

test('a targeting edit travels as a flow.edit and lands on the flow it names', () => {
  const COPY = 'neighborhood-activation--coaches-guides';
  const body = {
    playbook: { seek: 'Guides who host weekly.' },
    link_line: 'Have a look:',
    niches: { coaching: { angles: [{ key: 'fill_room', line: 'One.' }, 'Two.'] } },
    territories: [],
  };
  const req = requestOf('POST', `/flows/${COPY}/targeting`, body);
  assert.equal(req.kind, 'flow.edit');
  assert.equal(req.flow, COPY);
  assert.deepEqual(req.payload.targeting, {
    playbook: { seek: 'Guides who host weekly.' },
    link_line: 'Have a look:',
    niches: { coaching: { angles: [{ key: 'fill_room', line: 'One.' }, { line: 'Two.' }] } },
  });
  assert.deepEqual(fwdCallFor(req), {
    method: 'POST',
    path: `/flows/${COPY}/targeting`,
    body: req.payload.targeting,
  });
  assert.equal(requestOf('GET', `/flows/${COPY}/targeting`, {}), null);
  assert.ok(requestOf('POST', `/flows/${COPY}/targeting`, {}).error);
  assert.ok(requestOf('POST', `/flows/${COPY}/targeting`, { playbook: { nonsense: 'x' } }).error);
  assert.ok(requestOf('POST', `/flows/${COPY}/targeting`, { playbook: { seek: 'x'.repeat(1201) } }).error);
  assert.ok(requestOf('POST', '/flows/../targeting', { link_line: 'x' }).error);
  // A rename is still a rename.
  assert.equal(fwdCallFor(requestOf('POST', `/supervisor/flows/${COPY}/edit`, { name: 'Coaches' })).path, `/supervisor/flows/${COPY}/edit`);
});

test('the "How I write" note travels as a flow.edit for every flow and lands on /voice', () => {
  const req = requestOf('POST', '/voice', { note: 'Short lines. Say thanks once.', extra: 'dropped' });
  assert.deepEqual(req, {
    kind: 'flow.edit',
    flow: 'all',
    draft_id: null,
    payload: { voice: { note: 'Short lines. Say thanks once.' } },
  });
  assert.deepEqual(fwdCallFor(req), { method: 'POST', path: '/voice', body: { note: 'Short lines. Say thanks once.' } });
  // An empty note is how the site goes back to the original.
  assert.deepEqual(fwdCallFor(requestOf('POST', '/voice', { note: '' })).body, { note: '' });
  assert.equal(requestOf('GET', '/voice', {}), null);
  for (const note of [undefined, 5, 'Warm \u2014 never stiff', 'Pages 3\u20134', 'Like Midnight oil', 'x'.repeat(2001)])
    assert.ok(requestOf('POST', '/voice', { note }).error, `accepted ${String(note).slice(0, 20)}`);
  // The relay refuses a queued row it would not have queued itself.
  assert.equal(fwdCallFor({ ...req, payload: { voice: { note: 'A \u2014 B' } } }), null);
  assert.equal(fwdCallFor({ ...req, flow: 'neighborhood-activation' }), null);
});

test('a review decision travels as a flow.edit and lands on the proposal it names', () => {
  const COPY = 'neighborhood-activation--coaches-guides';
  const path = `/flows/${COPY}/review/proposals/shf_0123456789ab`;
  const req = requestOf('POST', path, { decision: 'accept', extra: 'dropped' });
  assert.equal(req.kind, 'flow.edit');
  assert.equal(req.flow, COPY);
  assert.deepEqual(req.payload, { review_decision: { id: 'shf_0123456789ab', decision: 'accept' } });
  assert.deepEqual(fwdCallFor(req), { method: 'POST', path, body: { decision: 'accept' } });
  assert.equal(requestOf('GET', path, {}), null);
  assert.ok(requestOf('POST', path, { decision: 'send' }).error);
  assert.ok(requestOf('POST', `/flows/${COPY}/review/proposals/..`, { decision: 'accept' }).error);
  assert.equal(fwdCallFor({ ...req, payload: { review_decision: { id: 'x', decision: 'accept' } } }), null);
});

test('a site settings save rides a flow.edit on the base flow and lands on /site-settings', () => {
  const body = {
    kevin: { model: 'claude-sonnet-5-5', instructions: 'Answer in three lines.' },
    interface: { home: 'drafts', sections: { 'paid-ads': false } },
  };
  const req = requestOf('POST', '/site-settings', body);
  assert.equal(req.kind, 'flow.edit');
  assert.equal(req.flow, 'neighborhood-activation');
  assert.deepEqual(req.payload, { site_settings: body });
  assert.deepEqual(fwdCallFor(req), { method: 'POST', path: '/site-settings', body });
  assert.equal(requestOf('GET', '/site-settings', {}), null);
  for (const refused of [
    {},
    { kevin: { model: 'gpt-9' } },
    { kevin: { temperature: 1 } },
    { budget: 5 },
    { interface: { theme: 'dark' } },
    { kevin: { instructions: `use sk-ant-api03-${'a'.repeat(40)}` } },
  ])
    assert.ok(requestOf('POST', '/site-settings', refused).error, JSON.stringify(refused));
  // The relay refuses one that was changed after it was queued, or aimed at another flow.
  assert.equal(fwdCallFor({ ...req, payload: { site_settings: { kevin: { model: 'gpt-9' } } } }), null);
  assert.equal(fwdCallFor({ ...req, flow: 'local-pulse' }), null);
});

test('a Team flow assignment survives the hosted relay without mixing edits', () => {
  const route = '/team/main/coo';
  const body = { assign_flow: 'local-pulse--east' };
  const request = requestOf('POST', route, body);
  assert.equal(request.kind, 'team.edit');
  assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body });
  assert.ok(requestOf('POST', route, { ...body, enabled: false }).error);
  assert.ok(requestOf('POST', route, { assign_flow: '../local-pulse' }).error);
});

test('an Office to-do rides team.edit to fwd and bad ones are refused (FW-C-228)', () => {
  const route = '/team/frequency/cmo';
  for (const body of [{ task: { name: 'Call the venue', due: '2026-12-11' } }, { task: { id: 't-abc123', done: true } }]) {
    const request = requestOf('POST', route, body);
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body });
  }
  for (const task of [{}, { name: '' }, { id: '../x' }, { name: 'x', due: 'Friday' }, { name: 'x', run: 'yes' }, { id: 't-abc123', remove: false }])
    assert.ok(requestOf('POST', route, { task }).error, JSON.stringify(task));
  assert.ok(requestOf('POST', route, { task: { name: 'x' }, enabled: true }).error);
});

test('who holds a seat rides team.edit on its own (FW-C-229)', () => {
  const route = '/team/main/coo';
  const request = requestOf('POST', route, { holder: 'remote' });
  assert.equal(request.kind, 'team.edit');
  assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { holder: 'remote' } });
  assert.ok(requestOf('POST', route, { holder: 'robot' }).error);
  assert.ok(requestOf('POST', route, { holder: 'person', enabled: true }).error);
});

test("a seat's place in Shared Staff and its apps ride team.edit, with the seat's creation if new (FW-C-230)", () => {
  const route = '/team/frequency/writer';
  const body = { title: 'Writer', enabled: true, reports_to: 'coo', seat: { room: 'staff', apps: ['writers-block'] } };
  const request = requestOf('POST', route, body);
  assert.equal(request.kind, 'team.edit');
  assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body });
  assert.ok(!requestOf('POST', route, { seat: { apps: [] } }).error);
  assert.ok(!requestOf('POST', route, { seat: { room: null } }).error);
  for (const seat of [{}, { room: 'roof' }, { apps: ['email'] }, { apps: 'writers-block' }, { color: 'red' }])
    assert.ok(requestOf('POST', route, { seat }).error, JSON.stringify(seat));
  assert.ok(requestOf('POST', route, { seat: { room: 'staff' }, holder: 'person' }).error);
});

test("a seat's daily duty rides team.edit on its own (FW-C-233)", () => {
  const route = '/team/main/cfo';
  for (const duty of [
    { name: 'Check AI spend and subscriptions', time: '07:30', notes: 'Claude plan, monthly' },
    { on: false },
    { notes: null },
    { remove: true },
  ]) {
    const request = requestOf('POST', route, { duty });
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { duty } });
  }
  for (const duty of [{}, { name: '' }, { time: '7:30' }, { time: '24:00' }, { on: 'yes' }, { remove: true, on: false }, { notes: 'x'.repeat(4001) }, { send: true }])
    assert.ok(requestOf('POST', route, { duty }).error, JSON.stringify(duty));
  assert.ok(requestOf('POST', route, { duty: { on: true }, enabled: true }).error);
});

test("a seat's personality rides team.edit on its own (FW-C-241)", () => {
  const route = '/team/frequency/cmo';
  for (const persona of [
    { archetype: 'creator', dial: 'house', catchphrase: 'Make it sing.', pet_peeve: 'stock photos', hired: true },
    { focus: 'Hosts first', avoid: 'Never promise dates', success: 'Five new hosts a month' },
    { dial: 'theatrical', catchphrase: null },
    null,
  ]) {
    const request = requestOf('POST', route, { persona });
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { persona } });
  }
  for (const persona of [{}, { dial: 'loud' }, { archetype: 'The Sage' }, { hired: false }, { catchphrase: 'x'.repeat(81) }, { focus: 7 }, { voice: 'calm' }, []])
    assert.ok(requestOf('POST', route, { persona }).error, JSON.stringify(persona));
  assert.ok(requestOf('POST', route, { persona: { dial: 'house' }, enabled: true }).error);
});

test("the morning brief rides team.edit on the CEO's seat only (FW-C-235)", () => {
  const route = '/team/main/ceo';
  for (const rollup of [{ on: true }, { on: true, chiefs_at: '07:45', ceo_at: '08:15' }, { on: false }]) {
    const request = requestOf('POST', route, { rollup });
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { rollup } });
  }
  for (const rollup of [{}, { on: 'yes' }, { chiefs_at: '8:00' }, { ceo_at: '25:00' }, { send: true }, []])
    assert.ok(requestOf('POST', route, { rollup }).error, JSON.stringify(rollup));
  assert.ok(requestOf('POST', '/team/main/cmo', { rollup: { on: true } }).error);
  assert.ok(requestOf('POST', route, { rollup: { on: true }, enabled: true }).error);
});

test('the CEO hands out work through team.edit, on its own seat only (FW-C-236)', () => {
  const route = '/team/main/ceo';
  const dispatch = { direction: 'Plan the winter push', work: [{ role: 'writer', task: 'Draft the post' }, { role: 'scout', task: 'Find venues' }] };
  const request = requestOf('POST', route, { dispatch });
  assert.equal(request.kind, 'team.edit');
  assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { dispatch } });
  const part = { role: 'writer', task: 'x' };
  for (const bad of [{}, { direction: '', work: [part] }, { direction: 'x', work: [] }, { direction: 'x', work: Array(6).fill(part) },
    { direction: 'x', work: [{ role: 'ceo', task: 'x' }] }, { direction: 'x', work: [{ role: 'writer', task: '' }] },
    { direction: 'x', work: [{ ...part, send: true }] }, { direction: 'x'.repeat(501), work: [part] }])
    assert.ok(requestOf('POST', route, { dispatch: bad }).error, JSON.stringify(bad));
  assert.ok(requestOf('POST', '/team/main/cmo', { dispatch }).error);
});

test("a seat's standing goal: start, verdict, stop and wake through team.edit (FW-C-239)", () => {
  const route = '/team/frequency/usability-analyst';
  for (const goal of [{ goal: 'Keep cutting signup drop-off' }, { id: 'g-abc123', verdict: 'approve' },
    { id: 'g-abc123', verdict: 'reject', reason: 'Too vague' }, { id: 'g-abc123', stop: true }, { id: 'g-abc123', wake: true }]) {
    const request = requestOf('POST', route, { goal });
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { goal } });
  }
  for (const bad of [{}, { goal: '' }, { goal: 'x'.repeat(301) }, { goal: 'x', send: true }, { id: 'nope', stop: true },
    { id: 'g-abc123', verdict: 'maybe' }, { id: 'g-abc123', stop: false }, { id: 'g-abc123', stop: true, wake: true },
    { id: 'g-abc123', verdict: 'reject', reason: 'x'.repeat(501) }])
    assert.ok(requestOf('POST', route, { goal: bad }).error, JSON.stringify(bad));
  assert.ok(requestOf('POST', route, { goal: { goal: 'x' }, title: 'y' }).error);
});

test("a to-do can be run now by its seat's agent, on its own or as it is made (FW-C-231)", () => {
  const route = '/team/frequency/writer';
  for (const task of [{ name: 'Draft the winter newsletter', run: true }, { id: 't-abc123', run: true }]) {
    const request = requestOf('POST', route, { task });
    assert.equal(request.kind, 'team.edit');
    assert.deepEqual(fwdCallFor(request), { method: 'POST', path: route, body: { task } });
  }
  for (const task of [{ id: 't-abc123', run: false }, { id: 't-abc123', run: true, done: true }, { id: 't-abc123', run: true, remove: true }])
    assert.ok(requestOf('POST', route, { task }).error, JSON.stringify(task));
});

test('FW-C-250: a reject carries a skip reason or reject code and a note to fwd', () => {
  const r = draftRequestOf('POST', `${P}/reject`, { reason: 'no_email', note: ' Only a contact form ' });
  assert.deepEqual(r.payload, { reason: 'no_email', note: 'Only a contact form' });
  assert.deepEqual(fwdCallFor(r).body, { reason: 'no_email', note: 'Only a contact form' });
  assert.equal(draftRequestOf('POST', `${P}/reject`, { reason: 'not_local' }).payload.reason, 'not_local');
  assert.ok(draftRequestOf('POST', `${P}/reject`, { reason: 'meh' }).error);
  assert.ok(draftRequestOf('POST', `${P}/reject`, { note: 'x'.repeat(501) }).error);
  assert.ok(draftRequestOf('POST', `${P}/reject`, { note: '  ' }).error);
});

test('a local AI save rides a flow.edit on the base flow and lands on /local-ai (FW-C-286)', () => {
  const body = { url: 'http://127.0.0.1:11434/v1', model: 'qwen3.5:4b', steps: ['reply', 'rewrite'], extra: { reasoning_effort: 'none' } };
  const req = requestOf('POST', '/local-ai', body);
  assert.equal(req.kind, 'flow.edit');
  assert.equal(req.flow, 'neighborhood-activation');
  assert.deepEqual(req.payload, { local_ai: body });
  assert.deepEqual(fwdCallFor(req), { method: 'POST', path: '/local-ai', body });
  assert.equal(requestOf('GET', '/local-ai', {}), null);
  // No steps means off, and extra may be left out.
  const off = { url: 'https://gpu.example.test/v1', model: 'org/model-7b', steps: [] };
  assert.deepEqual(fwdCallFor(requestOf('POST', '/local-ai', off)), { method: 'POST', path: '/local-ai', body: off });
  for (const refused of [
    {},
    { ...body, url: 'http://someone:pass@127.0.0.1:11434/v1' },
    { ...body, url: 'ftp://127.0.0.1/v1' },
    { ...body, url: 'not an address' },
    { ...body, url: `http://127.0.0.1/${'a'.repeat(200)}` },
    { ...body, model: '' },
    { ...body, model: 'two words' },
    { ...body, model: 'x'.repeat(121) },
    { ...body, steps: ['reply', 'draft'] },
    { ...body, steps: ['reply', 'reply'] },
    { ...body, steps: 'reply' },
    { ...body, extra: ['none'] },
    { ...body, extra: { headers: { authorization: 'x' } } },
    { ...body, extra: { api_key: `sk-ant-api03-${'a'.repeat(40)}` } },
    { ...body, model: `sk-ant-api03-${'a'.repeat(40)}` },
    { ...body, api_key: 'x' },
  ])
    assert.ok(requestOf('POST', '/local-ai', refused).error, JSON.stringify(refused));
  // The relay refuses one that was changed after it was queued, or aimed at another flow.
  assert.equal(fwdCallFor({ ...req, payload: { local_ai: { ...body, steps: ['draft'] } } }), null);
  assert.equal(fwdCallFor({ ...req, flow: 'local-pulse' }), null);
  // A site settings save is still a site settings save.
  assert.equal(fwdCallFor(requestOf('POST', '/site-settings', { kevin: { instructions: 'Short.' } })).path, '/site-settings');
});

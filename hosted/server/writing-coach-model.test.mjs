import assert from 'node:assert/strict';
import test from 'node:test';
import { runWritingCoach, writingModelAvailable } from './writing-coach.mjs';

const env = {
  FW_WRITERS_BLOCK_MODEL_ENABLED: 'true',
  FW_ASSISTANT_ANTHROPIC_KEY: 'test-server-key',
  FW_ASSISTANT_ANTHROPIC_WORKSPACE: 'test-workspace',
};
const quote = 'I sat on the kitchen floor.';
const project = {
  id: 'private-project-id',
  title: 'Sitting still',
  revision: 8,
  content: {
    format: 'essay', source: 'draft', brief: { reader: 'A parent with little quiet time' },
    original: 'Original text that was removed',
    sections: [
      { id: 'opening', title: 'Opening', purpose: 'Ground the reader in a scene', text: quote },
      { id: 'hidden', title: 'Other section', purpose: '', text: 'Excluded from scoped requests' },
    ],
  },
};

function mockMessage(anchor = { sectionId: 'opening', quote }, extra = {}) {
  const answer = {
    primary: { kind: 'scene', title: 'Slow down the opening', action: 'Show what you noticed.', reason: 'The room can ground the reader.', anchor },
    additional: [], prompts: [], takeaway: '', ...extra,
  };
  return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] });
}

test('requires server configuration and literal per-action opt-in', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; throw new Error('Unexpected network request'); };
  assert.equal(writingModelAvailable(env), true);
  assert.equal(writingModelAvailable({ ...env, FW_ASSISTANT_ANTHROPIC_KEY: 'sk-ant-oat-test' }), false);
  assert.equal(runWritingCoach(project, {}, { env, fetchImpl }).modelStatus, undefined);
  assert.equal(runWritingCoach(project, { useModel: 'true' }, { env, fetchImpl }).modelStatus, undefined);
  assert.equal(runWritingCoach(project, { useModel: true, operation: 'edit' }, { env, fetchImpl }).modelStatus, undefined);
  assert.equal((await runWritingCoach(project, { useModel: true }, { env: {}, fetchImpl })).modelStatus, 'disabled');
  assert.equal(calls, 0);
});

test('uses the server key, sends only requested context and validates exact anchors', async () => {
  const result = await runWritingCoach(project, { useModel: true, sectionId: 'opening' }, {
    env,
    async fetchImpl(url, init) {
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      assert.equal(init.headers['x-api-key'], env.FW_ASSISTANT_ANTHROPIC_KEY);
      assert.equal(init.headers['anthropic-workspace-id'], env.FW_ASSISTANT_ANTHROPIC_WORKSPACE);
      assert.ok(init.signal instanceof AbortSignal);
      const body = JSON.parse(init.body);
      const context = JSON.parse(body.messages[0].content);
      assert.deepEqual(context.sections.map(section => section.id), ['opening']);
      assert.equal(context.sections[0].excerpts[0], quote);
      assert.doesNotMatch(init.body, /private-project-id|Original text that was removed|Excluded from scoped requests/);
      return mockMessage();
    },
  });
  assert.equal(result.modelStatus, 'used');
  assert.deepEqual(result.primary.anchor, { sectionId: 'opening', quote, start: 0, end: quote.length, inputRevision: 8 });
  assert.equal(result.proposal, undefined);
});

test('falls back when the provider fails or supplies an invented, out-of-scope or ambiguous quote', async () => {
  const outcomes = [
    () => new Response('Unavailable', { status: 503 }),
    () => mockMessage({ sectionId: 'opening', quote: 'An invented quote' }),
    () => mockMessage({ sectionId: 'hidden', quote: 'Excluded from scoped requests' }),
    () => mockMessage({ sectionId: 'opening', quote: 'I' }),
  ];
  for (const fetchImpl of outcomes) {
    const duplicate = structuredClone(project);
    duplicate.content.sections[0].text += ' I waited.';
    const result = await runWritingCoach(duplicate, { useModel: true, sectionId: 'opening' }, { env, fetchImpl });
    assert.equal(result.modelStatus, 'fallback');
    assert.equal(result.version, 'editorial-1');
  }
});

test('keeps credential-shaped text within the app and caps provider output', async () => {
  const privateProject = structuredClone(project);
  privateProject.content.sections[0].text = `Example key sk-ant-${'fakeCredentialValue'}${12345}`;
  let called = false;
  const neverFetch = () => { called = true; throw new Error('Unexpected request'); };
  const result = await runWritingCoach(privateProject, { useModel: true }, { env, fetchImpl: neverFetch });
  assert.equal(called, false);
  assert.equal(result.modelStatus, 'fallback');
  const oversized = await runWritingCoach(project, { useModel: true }, {
    env, fetchImpl: () => new Response('x'.repeat(48_001)),
  });
  assert.equal(oversized.modelStatus, 'fallback');
});

test('caps long review context while keeping the opening and ending', async () => {
  const long = structuredClone(project);
  long.content.sections = Array.from({ length: 30 }, (_, index) => ({
    id: String(index), title: 'Section', purpose: 'Advance the piece.', text: `Section ${index}. ${'A draft sentence. '.repeat(300)}`,
  }));
  const result = await runWritingCoach(long, { useModel: true, operation: 'review' }, {
    env,
    fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      const context = JSON.parse(body.messages[0].content);
      assert.equal(context.scopeTruncated, true);
      assert.equal(context.sections[0].id, '0');
      assert.equal(context.sections.at(-1).id, '29');
      assert.ok(context.sections.flatMap(section => section.excerpts).join('').length <= 12_000);
      return mockMessage({ sectionId: '0', quote: 'Section 0.' }, { takeaway: 'The piece leaves room for uncertainty.' });
    },
  });
  assert.equal(result.modelStatus, 'used');
});

test('the deadline aborts a stalled provider and returns local feedback', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const pending = runWritingCoach(project, { useModel: true }, {
    env,
    fetchImpl(_url, init) {
      signal = init.signal;
      return new Promise(() => {});
    },
  });
  context.mock.timers.tick(9_000);
  const result = await pending;
  assert.equal(signal.aborted, true);
  assert.equal(result.modelStatus, 'fallback');
});

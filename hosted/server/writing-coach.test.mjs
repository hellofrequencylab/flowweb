import assert from 'node:assert/strict';
import test from 'node:test';
import { runWritingCoach } from './writing-coach.mjs';

function section(id, text, purpose = '', skipped = false) {
  return { id, title: id, text, purpose, skipped };
}

function project(content = {}) {
  return {
    id: 'draft',
    title: 'A working title',
    revision: 4,
    content: { format: 'essay', source: 'draft', brief: {}, sections: [], ...content },
  };
}

test('moves from the reader question to a writing action after a skip', () => {
  const draft = project({ source: 'idea', sections: [section('Opening', '')] });
  const result = runWritingCoach(draft);
  assert.equal(result.primary.kind, 'reader');
  assert.deepEqual(result.prompts, []);
  const followUp = runWritingCoach(draft, { skipped: ['reader'], mode: 'prompts' });
  assert.equal(followUp.primary.kind, 'start');
  assert.equal(followUp.prompts.length, 2);
});

test('uses the selected section and stays on the same editorial decision across modes', () => {
  const draft = project({
    format: 'explainer',
    sections: [
      section('claim', 'A larger emergency reserve always improves retirement outcomes.'),
      section('example', 'A reserve reduces the need for a rushed sale.', 'Demonstrate the idea in an example.'),
    ],
  });
  const result = runWritingCoach(draft, { sectionId: 'example' });
  const prompts = runWritingCoach(draft, { mode: 'prompts', sectionId: 'example' });
  assert.equal(result.primary.kind, 'example');
  assert.equal(prompts.primary.kind, result.primary.kind);
  assert.equal(prompts.primary.anchor.sectionId, 'example');
  assert.match(prompts.prompts[0], /case/);
});

test('whole-piece review prioritizes a promise mismatch and caps additional issues', () => {
  const draft = project({
    brief: { idea: 'Building emotional resilience through shared rituals.' },
    sections: [
      section('opening', 'A budget can always predict expenses and reveal currency costs across domestic markets.'),
      section('middle', 'A central passage will go here.', 'Make the argument.'),
      section('ending', 'Let the reader sit with the quiet.'),
      section('skipped', 'A new and unrelated topic.', '', true),
    ],
  });
  const result = runWritingCoach(draft, { operation: 'review' });
  assert.equal(result.inputRevision, 4);
  assert.equal(result.primary.kind, 'promise');
  assert.equal(result.primary.anchor.quote, draft.content.sections[0].text);
  assert.deepEqual(result.additional.map(item => item.kind), ['scene', 'evidence']);
  assert.match(result.takeaway, /quiet/);
});

test('editing proposes a revision-bound change entirely within the selection', () => {
  const text = 'Pause. In order to know, wait. In order to compare, ask.';
  const draft = project({ sections: [section('end', text)] });
  const start = text.indexOf('In order');
  const end = text.indexOf(', wait');
  const result = runWritingCoach(draft, { operation: 'edit', selection: { start, end } });
  assert.deepEqual(result.proposal, {
    kind: 'replace_text', sectionId: 'end', start, end, quote: 'In order to know', replacement: 'To know', inputRevision: 4,
  });
  assert.deepEqual(result.primary.anchor, { sectionId: 'end', start, end, quote: 'In order to know', inputRevision: 4 });
  assert.equal(draft.content.sections[0].text, text);
  assert.throws(() => runWritingCoach(draft, { operation: 'edit', selection: { start: -1, end } }), RangeError);
  assert.throws(() => runWritingCoach(draft, { operation: 'edit', sectionId: 'missing', selection: { start, end } }), RangeError);
});

test('brief and outline only offer revisions when explicitly requested', () => {
  const original = 'A colleague paused before answering.\nThe pause changed the room.';
  const draft = project({ source: 'notes', original, sections: [section('Working notes', original)] });
  const initial = runWritingCoach(draft);
  assert.equal(initial.proposal, undefined);
  assert.match(initial.primary.action, /colleague paused/);
  const brief = runWritingCoach(draft, { operation: 'brief' }).proposal;
  assert.equal(brief.brief.idea, 'A colleague paused before answering.');
  assert.equal(brief.brief.confirmed, false);
  assert.equal(runWritingCoach(draft, { operation: 'outline' }).proposal.sections.length, 4);
  assert.deepEqual(draft.content.brief, {});
});

test('a request can focus the review on an existing issue', () => {
  const draft = project({ sections: [section('draft', 'People always return to old habits.')] });
  assert.equal(runWritingCoach(draft, { operation: 'review', request: 'focus on evidence' }).primary.kind, 'evidence');
});

test('a concrete scene can advance without another issue', () => {
  const draft = project({ sections: [section('draft', 'I sat on the floor and waited for the kettle.')] });
  assert.equal(runWritingCoach(draft).primary.kind, 'continue');
});

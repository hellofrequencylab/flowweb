import { modelWritingCoach, writingModelAvailable } from './writing-coach-model.mjs';

export { writingModelAvailable };

const VERSION = 'editorial-1';

const FRAMEWORKS = {
  essay: [
    { title: 'Opening', purpose: 'Ground the reader in a specific scene.' },
    { title: 'Tension', purpose: 'Show what the writer wanted and what resisted it.' },
    { title: 'Turn', purpose: 'Show the event or realization that changed the writer’s understanding.' },
    { title: 'Reflection', purpose: 'Make meaning from what happened and leave the reader with an earned insight.' },
  ],
  explainer: [
    { title: 'Answer', purpose: 'Name the reader’s question and give the short answer.' },
    { title: 'Mechanism', purpose: 'Explain how the idea works in a sequence the reader can follow.' },
    { title: 'Example', purpose: 'Demonstrate how the idea works in a concrete case.' },
    { title: 'Application', purpose: 'Give the reader a next action and identify when it may have limits.' },
  ],
};

const STOP_WORDS = new Set('about after again also always another around before being best between could every first from have into just know like make many might more most much never only other people point reader really same should some still such take text than that their them then there these they thing things this through time very want were what when where which while will with work would write writer writing your'.split(' '));
const EXAMPLE = /\b(?:for (?:example|instance)|such as|imagine|suppose|consider a|case study|compared (?:to|with))\b/i;
const SCENE = /\b(?:(?:i|we) (?:was|were|went|sat|stood|heard|felt|said|looked|walked|watched|called|opened|drove|asked|saw|held|waited)|(?:yesterday|last night|this morning|at dawn))\b/i;
const EVIDENCE = /\b(?:always|never|guaranteed|everyone|no one|research (?:shows|proves)|studies (?:show|prove))\b/i;
const ACTION = /\b(?:try|start|choose|check|compare|write|ask|set|look for|begin)\b/i;

function firstLine(value = '') {
  return value.split(/\n+/).map(line => line.trim()).find(Boolean) || '';
}

function terms(value = '') {
  return new Set((value.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter(word => !STOP_WORDS.has(word)));
}

function overlaps(left, right) {
  const rightTerms = terms(right);
  return [...terms(left)].some(word => rightTerms.has(word));
}

function excerpt(text) {
  const line = firstLine(text);
  return line.match(/^.*?[.!?](?=\s|$)/)?.[0] || line;
}

function anchor(section, revision, target = excerpt(section?.text || '')) {
  if (!section || !target) return undefined;
  const quote = target.slice(0, 180);
  const start = section.text.indexOf(quote);
  if (start === -1) return undefined;
  return { sectionId: section.id, start, end: start + quote.length, quote, inputRevision: revision };
}

function issue(kind, title, action, reason, prompts = [], target) {
  return { kind, title, action, reason, prompts, ...(target && { anchor: target }) };
}

function firstMatch(section, regex) {
  return section.text.split(/(?<=[.!?])\s+|\n+/).find(sentence => regex.test(sentence.trim()))?.trim();
}

function outlineFor(format, sections) {
  const framework = FRAMEWORKS[format];
  const rawImport = sections.length === 1 && ['Draft', 'Working notes'].includes(sections[0].title);
  return sections.length && !rawImport
    ? sections.map((section, index) => ({
      title: section.title || framework[index]?.title || 'Section',
      purpose: section.purpose || framework[index]?.purpose || 'Advance the central idea with one distinct contribution.',
    }))
    : framework;
}

function promiseIssue(brief, opening, revision) {
  if (!opening || terms(brief.idea).size < 2 || terms(opening.text).size < 6 || overlaps(brief.idea, opening.text)) return;
  return issue('promise', 'Check the opening against the brief',
    `Show the reader how this opening leads into “${excerpt(brief.idea).slice(0, 120)}”. If the opening carries the stronger idea, reconsider the brief before revising the draft.`,
    'The language of the opening and the central idea point in different directions.',
    ['Write a one-sentence promise using the language of the opening.', 'Draft a one-sentence bridge from the opening to the central idea.'],
    anchor(opening, revision));
}

function sectionIssues(section, index, format, revision, isClosing) {
  const purpose = section.purpose || FRAMEWORKS[format][index]?.purpose || 'Advance the central idea.';
  const target = anchor(section, revision);
  const hasExample = EXAMPLE.test(section.text) || SCENE.test(section.text);
  const issues = [];
  const use = (kind, title, action, reason, prompts, documentAnchor = target) =>
    issues.push(issue(kind, title, action, reason, prompts, documentAnchor));

  if (index === 0 && format === 'essay' && !hasExample && !/["“]|\bI remember\b/i.test(section.text)) {
    use('scene', 'Open on the moment the pattern showed up',
      'Bring the reader into one moment when the central tension was already happening. Start with what someone said or did.',
      `This section’s job is “${purpose}” and its opening has few cues that place the reader inside a scene.`,
      ['Remember a moment when you understood the pattern and repeated it anyway.', 'Write the first thing a person in that scene could have seen or heard.']);
  }

  if (format === 'explainer' && /example|demonstrat/i.test(purpose) && !hasExample) {
    use('example', 'Demonstrate the idea in one case',
      'Choose one situation your reader recognizes. Show what changes when they apply the mechanism.',
      `This section’s job is “${purpose}”. A before-and-after comparison would make the mechanism easier to check.`,
      ['Use a real case and describe what happened before, during, and after.', 'Compare two plausible actions in the same situation and trace their different outcomes.']);
  }

  const strongClaim = firstMatch(section, EVIDENCE);
  if (strongClaim) {
    use('evidence', 'Support or narrow the strongest claim',
      'Add evidence that covers the claim as written, or specify who, what, or which conditions your evidence supports.',
      'The wording makes a broad claim. A concrete case can illustrate it, while broader evidence is needed to establish its full scope.',
      ['Identify the source or observation that supports the claim.', 'Describe a realistic exception and use it to define the claim’s limits.'],
      anchor(section, revision, strongClaim));
  }

  if (isClosing && format === 'explainer' && !ACTION.test(section.text)) {
    use('application', 'Give the reader one next action',
      'End with a small action the reader can take, including when to try it and what to look for afterward.',
      'The ending can make the intended reader outcome more concrete.',
      ['Give the reader a first action they can finish in five minutes.', 'Write a conditional next step for readers facing a specific constraint.']);
  }

  const dense = section.text.split(/(?<=[.!?])\s+|\n+/).find(sentence => sentence.trim().split(/\s+/).length >= 42);
  if (dense) {
    use('clarity', 'Separate the main point from its qualification',
      'Find the sentence’s main claim and give it its own sentence. Put the condition, example, or exception after it.',
      'The passage asks the reader to hold several pieces of information at once.',
      ['Write the main claim in one short sentence.', 'Start a second sentence with the condition or example the reader needs next.'],
      anchor(section, revision, dense.trim()));
  }

  return issues;
}

function reviseSelection(section, revision, selection) {
  if (!section) return;
  const { start, end } = selection ?? { start: 0, end: section.text.length };
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > section.text.length) {
    if (selection) throw new RangeError('Selection is outside the current section.');
    return;
  }
  const quote = section.text.slice(start, end);
  const replacements = [
    [/\bin order to\b/gi, 'to'],
    [/\bat this point in time\b/gi, 'now'],
    [/\bdue to the fact that\b/gi, 'because'],
    [/\bfor the purpose of\b/gi, 'for'],
    [/\bin spite of the fact that\b/gi, 'although'],
  ];
  const replacement = replacements.reduce((value, [pattern, short]) =>
    value.replace(pattern, match => /^[A-Z]/.test(match) ? short[0].toUpperCase() + short.slice(1) : short), quote);
  if (replacement === quote) return;
  return { kind: 'replace_text', sectionId: section.id, start, end, quote, replacement, inputRevision: revision };
}

export function runWritingCoach(project, options = {}, { env = process.env, fetchImpl = fetch } = {}) {
  const baseline = runDeterministicCoach(project, options);
  if (options.useModel !== true || !['coach', 'review'].includes(baseline.operation)) return baseline;
  return modelWritingCoach(project, options, baseline, { env, fetchImpl });
}

function runDeterministicCoach(project, options) {
  const { operation = 'coach', mode = 'coach', sectionId, selection, skipped = [], reply, request } = options;
  if (!['coach', 'review', 'edit', 'brief', 'outline'].includes(operation)) throw new TypeError('Unknown writing operation.');
  if (!['coach', 'prompts'].includes(mode)) throw new TypeError('Unknown coaching mode.');
  const { content, revision } = project;
  const { brief = {}, sections = [], source, original = '' } = content;
  const format = content.format === 'explainer' ? 'explainer' : 'essay';
  const included = sections.filter(section => !section.skipped);
  const written = included.filter(section => section.text.trim());
  const selected = sections.find(section => section.id === sectionId);
  if (sectionId != null && !selected && (operation === 'edit' || operation === 'coach')) {
    throw new RangeError('The requested section is missing from the current draft.');
  }
  const active = selected || written[0] || included[0];
  const base = { operation, mode, inputRevision: revision, version: VERSION, prompts: [], additional: [] };

  if (operation === 'brief') {
    const candidate = firstLine(reply || brief.idea || original || written[0]?.text || project.title);
    const proposal = {
      kind: 'update_brief',
      brief: {
        reader: brief.reader || (format === 'essay' ? 'A reader who recognizes the experience you describe' : 'A reader dealing with the problem this piece addresses'),
        idea: brief.idea || candidate.slice(0, 300),
        outcome: brief.outcome || (format === 'essay' ? 'Carry away one insight earned by the experience' : 'Know how to use the idea in one concrete situation'),
        channel: brief.channel || '',
        confirmed: false,
      },
      inputRevision: revision,
    };
    return { ...base, primary: issue('brief', 'Confirm the proposed reader and takeaway',
      'Keep or edit the inferred brief. Add what brings this reader to the piece when you know it.',
      candidate ? `The proposal starts from “${candidate.slice(0, 120)}”.` : 'The framework offers a provisional starting point.'), proposal };
  }

  if (operation === 'outline') {
    const proposal = { kind: 'suggest_outline', sections: outlineFor(format, included), inputRevision: revision };
    return { ...base, primary: issue('outline', 'Give each section one job',
      'Review the section jobs against the reader’s path through the piece.',
      'An editable outline makes it easier to see where to begin and which passages belong together.'), proposal };
  }

  if (operation === 'edit') {
    const proposal = reviseSelection(active, revision, selection);
    const primary = proposal
      ? issue('edit', 'Review a shorter version', 'Compare the original and proposed wording before applying the edit.',
        'The proposed wording removes stock phrases while preserving the content.', [],
        { sectionId: proposal.sectionId, start: proposal.start, end: proposal.end,
          quote: proposal.quote, inputRevision: revision })
      : issue('edit', 'Choose the sentence to tighten', 'Select the sentence and identify the phrase that carries its central meaning. Try removing the setup around it.',
        'The selection did not contain a stock phrase that could be shortened automatically.', [], anchor(active, revision));
    return { ...base, primary, ...(proposal && { proposal }) };
  }

  const opening = written[0];
  const closing = written.at(-1);
  const audienceIssue = issue('reader', 'Name the situation that brings the reader here',
    'Think of one reader. What just happened that would make them want to read this piece?',
    'The brief has no reader yet. Their situation will help you decide what context to include.',
    ['Describe the moment the reader starts looking for this piece.', 'List what the reader already knows and one question they still have.']);

  const notes = source === 'notes' ? firstLine(original) : '';
  const isRawNotes = notes && active?.text === original;
  const start = issue('start', notes ? 'Test the strongest thread from your notes' : 'Decide what this section needs to do',
    notes ? `Start from “${notes.slice(0, 130)}”. Write one sentence about what it helps the reader see.`
      : 'Write one sentence about what should change for the reader by the end of this section.',
    active?.purpose || (notes ? 'Your existing material gives you a concrete starting point.' : 'A section with a clear job is easier to start.'),
    ['Start with a detail already on the page or in your notes.', 'Write the question this section will answer, then write the answer in plain language.']);

  const scoped = operation === 'review' ? written : active?.text.trim() ? [active] : [];
  const issues = scoped.flatMap(section => sectionIssues(section, included.indexOf(section), format, revision,
    operation === 'review' && written.length > 1 && section === closing));
  const promise = promiseIssue(brief, opening, revision);
  const missing = included.find(section => !section.text.trim());
  const gap = missing && issue('structure', `Develop ${missing.title || 'the next section'}`,
    'Write a short passage that performs this section’s job. Then read the passages on either side to check that the sequence holds.',
    missing.purpose || 'This section is still empty.', ['Summarize the missing step in one sentence.', 'Draft a rough transition from the previous passage.']);
  const order = ['promise', 'structure', 'scene', 'example', 'evidence', 'application', 'clarity'];
  const ordered = issues.sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind));
  const candidates = operation === 'review'
    ? [promise, written.length ? gap : start, ...ordered]
    : [active === opening && promise, isRawNotes && start, ...ordered,
      !active?.text.trim() && !brief.reader && !notes && !reply && audienceIssue, !active?.text.trim() && !isRawNotes && start];
  const focus = {
    structure: /\b(?:structure|order|outline|transition)\b/i,
    scene: /\b(?:scene|opening|hook)\b/i,
    example: /\b(?:example|demonstration)\b/i,
    evidence: /\b(?:evidence|claim|source|proof)\b/i,
    application: /\b(?:ending|action|takeaway|conclusion)\b/i,
    clarity: /\b(?:clarity|clear|sentence|readability)\b/i,
  };
  const eligible = candidates.filter(item => item && !skipped.includes(item.kind));
  const requested = eligible.findIndex(item => focus[item.kind]?.test(request || ''));
  if (requested > 0) eligible.unshift(...eligible.splice(requested, 1));
  const ready = issue('continue', 'Move to the next editorial decision',
    operation === 'review' ? 'Read the opening and ending together. Check that the ending delivers what the opening led you to expect.'
      : 'Read this section beside its neighbor and keep writing where the reader next needs context.',
    'The current draft gives you enough material to keep moving.',
    ['Say aloud what changes for the reader in this section.', 'Read the first and last sentence together and name what they connect.'],
    anchor(active, revision));
  const [primary = ready, ...additional] = eligible;
  const contextualPrimary = reply?.trim() && operation === 'coach'
    ? { ...primary, reason: `Use your reply “${firstLine(reply).slice(0, 110)}” as you make this decision. ${primary.reason}` }
    : primary;
  return {
    ...base,
    primary: contextualPrimary,
    prompts: mode === 'prompts' ? primary.prompts : [],
    additional: operation === 'review' ? additional.filter((item, index, all) =>
      item.kind !== primary.kind && all.findIndex(other => other.kind === item.kind) === index).slice(0, 2) : [],
    ...(operation === 'review' && {
      takeaway: closing
        ? `The ending leaves the reader with “${excerpt(closing.text.split(/\n+/).filter(line => line.trim()).at(-1)).slice(0, 180)}”.`
        : 'There is no draft yet to infer a reader takeaway from.',
    }),
  };
}

export const briefQuestions: [string, string][] = [
  ['offer', 'What are you building, who is it for, and what do they get?'],
  ['goal', 'What would count as a win in the next 90 days?'],
  ['handoff', 'What repeatable job would you hand off first?'],
  ['mood', 'How should this business feel? Give three words.'],
  ['journey', 'How do people find, buy, receive, and get help with your offer?'],
  ['values', 'What should the business value under pressure?'],
  ['sources', 'Which tools, records, and people should the team trust?'],
  ['authority', 'Which actions require approval and who gives it? Record your preferences here.'],
  ['updates', 'When do you want updates and when should the team interrupt you?'],
  ['brand', 'How should public communication sound? Include examples or claims to avoid.'],
];
export const personaQuestions: [string, string][] = [
  ['pronunciation', 'Pronunciation or nickname'],
  ['exactAge', 'Optional exact fictional adult age'],
  ['pronouns', 'Pronouns'],
  ['identity', 'Optional gender identity or cultural background'],
  ['language', 'Languages or regional vocabulary'],
  ['visual', 'Avatar or visual direction'],
  ['visibility', 'Where may the personal name appear?'],
  ['traits', 'Three traits and two behaviors to avoid'],
  ['speech', 'Speech length, pace, humor, and a sample sentence'],
  ['disagreement', 'How should this person handle disagreement or uncertainty?'],
  ['decisions', 'Should they bring options, recommend an action, or decide within delegated limits?'],
  ['checkins', 'When should they check in or interrupt you?'],
  ['context', 'How should they sound in an alert, internal note, or customer message?'],
];
export const mandateQuestions: [string, string][] = [
  ['scope', 'What belongs in and out of this role’s scope?'],
  ['success', 'How will you measure success and over what period?'],
  ['ownership', 'Which people, flows, and handoffs belong to this role?'],
  ['sources', 'Which records and systems should it trust?'],
  ['limits', 'Which decisions are routine, what limits apply, and who approves exceptions?'],
  ['coverage', 'When should it pause, retry, escalate, or hand off? Who covers when it is off?'],
  ['examples', 'What does excellent work look like? What would you send back?'],
  ['scenario', 'Which case should the team rehearse?'],
];
export const roleQuestions: Record<string, string[]> = {
  ceo: [
    'What is the main objective and biggest constraint?',
    'Which wins when growth, quality, cash, and speed compete?',
    'Which decisions come to you, and what belongs in the weekly review?',
  ],
  coo: [
    'What promise does Operations deliver, and how do you verify it?',
    'Which flows, schedules, and capacity constraints matter?',
    'When should work be retried, rerouted, or escalated?',
  ],
  cfo: [
    'Which records and budget or cash thresholds matter?',
    'Which billing and reconciliation tasks are routine?',
    'Which spend, refunds, discrepancies, or changes require approval?',
  ],
  cmo: [
    'Who should Marketing prioritize and on which channels?',
    'Which claims and brand examples are approved?',
    'How do you measure qualified demand and when should an experiment stop?',
  ],
  cro: [
    'What makes a prospect qualified?',
    'Which offers, prices, and terms are preapproved?',
    'What needs to be true before committing, and what does Operations need on handoff?',
  ],
  cco: [
    'What does a good first customer experience look like?',
    'Which support targets and actions are routine?',
    'Which issues should go to another role?',
  ],
  cto: [
    'Which products and systems are in scope?',
    'Which tests and approvals are required before release?',
    'What should happen after a failed change?',
  ],
  manager: [
    'What result or segment is yours?',
    'Which people, flows, and decisions do you own?',
    'What should roll up to your manager and who covers when you are off?',
  ],
};

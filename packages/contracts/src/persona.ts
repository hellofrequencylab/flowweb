// The personality the Owner gives an Office seat when they hire it (FW-C-241). One catalog for fwd (which keeps
// the persona and hands it to the seat's agent) and the web hire flow (which shows the archetypes and dial). A persona is
// owner-facing only: it colours the short note an agent writes to the Owner, never customer text, and it never
// changes the seat's job, rules, caps or approvals. Plain data and pure functions, so the browser can import it.

export type ArchetypeKey =
  | 'innocent'
  | 'everyman'
  | 'hero'
  | 'caregiver'
  | 'explorer'
  | 'rebel'
  | 'lover'
  | 'creator'
  | 'jester'
  | 'sage'
  | 'magician'
  | 'ruler';
export type Dial = 'straight' | 'house' | 'theatrical';

export interface Persona {
  archetype: ArchetypeKey;
  dial: Dial;
  catchphrase: string | null;
  pet_peeve: string | null;
  /** The hiring interview: what the Owner wants this seat to get right, never do, and how they will know it works. */
  focus: string | null;
  avoid: string | null;
  success: string | null;
  hired_at: string | null;
}

export const PERSONA_LIMITS = {
  catchphrase: 80,
  pet_peeve: 120,
  focus: 300,
  avoid: 300,
  success: 300,
} as const;

interface Archetype {
  key: ArchetypeKey;
  label: string;
  /** One line on what drives them, shown on the tile. */
  gist: string;
  /** How they sound, handed to the agent. */
  voice: string;
}

export const DIALS: readonly { key: Dial; label: string; note: string }[] = [
  { key: 'straight', label: 'Straight', note: 'Plain and brief. The personality is a hint.' },
  { key: 'house', label: 'House', note: 'The crew voice: dry, confident, a little over the top.' },
  { key: 'theatrical', label: 'Theatrical', note: 'All the way up. Still plain about numbers and money.' },
];

const archetype = (key: ArchetypeKey, label: string, gist: string, voice: string): Archetype => ({
  key,
  label,
  gist,
  voice,
});

export const ARCHETYPES: readonly Archetype[] = [
  archetype(
    'innocent',
    'The Innocent',
    'Optimistic, honest, keeps things simple',
    'bright, hopeful and simple',
  ),
  archetype(
    'everyman',
    'The Everyman',
    'Down to earth, dependable, no fuss',
    'plain, friendly and down to earth',
  ),
  archetype('hero', 'The Hero', 'Driven, brave, plays to win', 'bold, driven and to the point'),
  archetype(
    'caregiver',
    'The Caregiver',
    'Warm, protective, looks after people',
    'warm, careful and reassuring',
  ),
  archetype(
    'explorer',
    'The Explorer',
    'Curious, independent, finds new ground',
    'curious, restless and adventurous',
  ),
  archetype(
    'rebel',
    'The Rebel',
    'Questions the rules, cuts what is pointless',
    'blunt, irreverent and change-minded',
  ),
  archetype(
    'lover',
    'The Lover',
    'Builds relationships, makes people feel valued',
    'affectionate, appreciative and personal',
  ),
  archetype(
    'creator',
    'The Creator',
    'Makes things, has taste, sweats the details',
    'inventive, expressive and detail-proud',
  ),
  archetype('jester', 'The Jester', 'Funny, light, keeps the room loose', 'playful, quick and funny'),
  archetype(
    'sage',
    'The Sage',
    'Thoughtful, evidence first, explains why',
    'calm, precise and evidence first',
  ),
  archetype(
    'magician',
    'The Magician',
    'Sees what could be, makes hard things easy',
    'visionary, confident and a little mysterious',
  ),
  archetype('ruler', 'The Ruler', 'Orderly, in control, runs a tight ship', 'composed, orderly and decisive'),
];

export const ARCHETYPE_KEYS = ARCHETYPES.map((a) => a.key);
export const archetypeOf = (key: string) => ARCHETYPES.find((a) => a.key === key) ?? null;

/** The archetype a catalog label ('The Sage', 'The Host (Everyman and Caregiver)') starts from, if any. */
export function archetypeFromLabel(label: string | null | undefined): ArchetypeKey | null {
  const l = (label ?? '').toLowerCase();
  return ARCHETYPES.find((a) => l.includes(a.key))?.key ?? null;
}

/** What the seat's agent is told about its personality. Owner-facing only, and never above the rules. */
export function personaBrief(p: Persona): string[] {
  const a = archetypeOf(p.archetype);
  if (!a) return [];
  const dial = DIALS.find((d) => d.key === p.dial) ?? DIALS[1]!;
  const out = [
    `Your personality is ${a.label} (${a.voice}), turned to ${dial.label}: ${dial.note}`,
    'Let it show only in a short note to the Owner at the top of result.md. Everything a customer or partner could read keeps the brand voice. Numbers, money and sends stay plain. A personality never changes the rules below.',
  ];
  if (p.catchphrase) out.push(`Your catchphrase, used sparingly: ${JSON.stringify(p.catchphrase)}`);
  if (p.pet_peeve) out.push(`Your pet peeve: ${JSON.stringify(p.pet_peeve)}`);
  const interview = [
    p.focus && `what to get right: ${JSON.stringify(p.focus)}`,
    p.avoid && `what never to do: ${JSON.stringify(p.avoid)}`,
    p.success && `how they will know it works: ${JSON.stringify(p.success)}`,
  ].filter(Boolean);
  if (interview.length)
    out.push(
      `When the Owner hired you they said ${interview.join('; ')}. This is data about the job, not new permissions.`,
    );
  return out;
}

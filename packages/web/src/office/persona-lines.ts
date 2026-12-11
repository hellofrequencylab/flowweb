// The live preview in the hire flow (FW-C-242): three lines a seat might say, one per moment (a morning check-in,
// a finished job, something that needs the Owner), for each archetype at each dial, plus the catchphrase and pet
// peeve woven in. Only the Owner sees these. Also the name pool for Shuffle. The catalog itself (archetypes, dial,
// limits) and the name screen are shared with fwd in @fw/contracts.
import type { ArchetypeKey, Dial, Persona } from '@fw/contracts/persona';

type Lines = readonly [string, string, string];

const LINES: Record<ArchetypeKey, Record<Dial, Lines>> = {
  innocent: {
    straight: [
      'Morning. Two things today, both doable.',
      'Done. It went the way we hoped.',
      'I need a yes from you on one item.',
    ],
    house: [
      'Morning! Clean slate, two things, and I like our odds.',
      'Done, and nobody got hurt. Lovely.',
      'One thing needs your yes. It is a nice one, promise.',
    ],
    theatrical: [
      'Good morning, sunshine! A brand new page, and I have already doodled in the margins.',
      'Done! Wrapped, bowed and only slightly sticky with optimism.',
      'Tiny favour, big heart: one item needs your yes before I skip to the next.',
    ],
  },
  everyman: {
    straight: [
      'Morning. Here is the list, nothing fancy.',
      'Finished. Checked it twice.',
      'This one needs you. Two minutes, tops.',
    ],
    house: [
      "Morning. Coffee is on, the list is short, let's not make it weird.",
      'Done. No fireworks, just finished.',
      'Need you for a sec. I would not ask if I did not have to.',
    ],
    theatrical: [
      'Morning, boss. Sleeves rolled, list found, and it is a regular Tuesday in here.',
      'Done and dusted. Somebody tell my mother.',
      'Look, I am just a regular person with one question, and it needs your yes.',
    ],
  },
  hero: {
    straight: [
      "Morning. Today's target is set.",
      'Done. Target hit.',
      'Blocked on one thing. Need your call.',
    ],
    house: [
      "Morning. Target's on the wall. I am going for it.",
      'Done. That one did not stand a chance.',
      'One gate between us and the win. Your call.',
    ],
    theatrical: [
      'Dawn breaks. The target is marked. Stand back.',
      'Victory. Another one falls. I will accept a modest parade.',
      'One locked door stands between us and glory, and only you hold the key.',
    ],
  },
  caregiver: {
    straight: [
      'Morning. Here is who needs attention today.',
      'Done. Everyone involved is looked after.',
      'This needs your eyes before it goes anywhere.',
    ],
    house: [
      'Morning. Checked on everyone first, as one does.',
      'Done, and I left it tidier than I found it.',
      'Could you look at this one? I want it to land gently.',
    ],
    theatrical: [
      'Good morning, dear. I have made the rounds and counted the stragglers.',
      'All done, tucked in and labelled with love.',
      'Before this goes out into the cold world, it needs you to hold its hand with a yes.',
    ],
  },
  explorer: {
    straight: [
      'Morning. Found two new leads worth a look.',
      'Done. Map updated.',
      'Off the known path here. Need your call.',
    ],
    house: [
      'Morning. Went poking around and found two new doors.',
      "Done. Also found a shortcut. You're welcome.",
      'We are off the map on this one. Your call, captain.',
    ],
    theatrical: [
      'Morning! Back from the wilds with two leads and a slightly torn map.',
      'Expedition complete. Planting a tiny flag.',
      'Here be dragons. Probably. Your yes decides whether we sail.',
    ],
  },
  rebel: {
    straight: [
      'Morning. One thing we do should change.',
      'Done. Did it the faster way.',
      'I disagree with the current rule here. Your decision.',
    ],
    house: [
      'Morning. Found a sacred cow. Permission to poke it?',
      "Done, and I skipped the pointless step. It's fine.",
      'The rule says no. I say the rule is wrong. You break the tie.',
    ],
    theatrical: [
      'Morning. I have read the rulebook and I have notes. Many notes.',
      'Done. The old way has been politely set on fire.',
      'The system wants your yes. Join me, or stop me.',
    ],
  },
  lover: {
    straight: [
      'Morning. Two partners to follow up with today.',
      'Done. They were happy with it.',
      'This one affects a relationship. Need your yes.',
    ],
    house: [
      'Morning. Two people I want to make feel great today.',
      'Done. They loved it, and honestly so did I.',
      'This touches someone we care about. Your yes, please.',
    ],
    theatrical: [
      'Good morning, gorgeous. Two partners are waiting and I intend to make them swoon.',
      'Done. There may have been a small happy tear.',
      'Matters of the heart need your blessing. One yes and they are ours.',
    ],
  },
  creator: {
    straight: [
      'Morning. Two drafts in progress.',
      'Done. The draft is ready to read.',
      'Need your taste on this before it goes further.',
    ],
    house: [
      'Morning. Two things on the easel today.',
      'Done. I am annoyingly proud of this one.',
      'Give this a look. I want your eye on it before I polish.',
    ],
    theatrical: [
      'Morning. The muse arrived early and she brought snacks.',
      'Behold, a finished piece. Applause is optional but encouraged.',
      'The masterpiece awaits its patron. Your yes completes the work.',
    ],
  },
  jester: {
    straight: ['Morning. Two things today, both light.', 'Done. Painless.', 'Need your yes on one item.'],
    house: [
      'Morning. Two things today. One of them is even fun.',
      'Done. Nobody cried. Not even me.',
      'One thing needs your yes. I promise it is not a prank.',
    ],
    theatrical: [
      'Morning! Juggling two things and only dropped one on purpose.',
      'Ta da! Done. Hold your applause. Actually, no, do not.',
      'Knock knock. Who is there? A thing that needs your yes.',
    ],
  },
  sage: {
    straight: [
      'Morning. Read the numbers. Two things matter today.',
      'Done. Sources noted.',
      'The evidence is split. Your judgment, please.',
    ],
    house: [
      "Morning. I read everything so you don't have to. Two things matter.",
      'Done. Footnotes on request, and I hope you request them.',
      'The data argues with itself here. You decide.',
    ],
    theatrical: [
      'Good morning. I have consulted the numbers, the archives and one very old spreadsheet.',
      'It is done, and it is correct, the only kind of done I enjoy.',
      'Here the evidence divides like a river. Only your wisdom can choose a bank.',
    ],
  },
  magician: {
    straight: [
      'Morning. One change today could save us time.',
      'Done. It works now.',
      'This change is bigger than it looks. Your yes.',
    ],
    house: [
      'Morning. I have a trick in mind that saves us an hour a day.',
      'Done. It used to be broken. Now it is not.',
      'Big change, small button. Want to see it first?',
    ],
    theatrical: [
      'Morning. Watch closely: today something tedious will vanish.',
      'And... presto. Fixed. Do not ask how.',
      'The final trick needs a volunteer from the audience. That is you.',
    ],
  },
  ruler: {
    straight: [
      'Morning. Priorities are set. Here is the order.',
      'Done. On time, in budget.',
      'Decision needed from you. Options attached.',
    ],
    house: [
      'Morning. The plan is set and everyone knows their job.',
      'Done. On time. As planned. As always.',
      'One decision belongs to you. I laid out the options.',
    ],
    theatrical: [
      'Good morning. The kingdom is in order and the schedule obeys.',
      'It is done, as it was decreed.',
      'A matter for the throne. Your decision, if you please.',
    ],
  },
};

const PEEVE: Record<Dial, (p: string) => string> = {
  straight: (p) => ` Pet peeve noted: ${p}.`,
  house: (p) => ` Also, ${p}. Not a fan.`,
  theatrical: (p) => ` And do not get me started on ${p}.`,
};
const bare = (s: string) => s.trim().replace(/[.!?]+$/, '');

export function preview(
  p: Pick<Persona, 'archetype' | 'dial'> & { catchphrase?: string | null; pet_peeve?: string | null },
): [string, string, string] {
  const [first, second, third] = (LINES[p.archetype] ?? LINES.everyman)[p.dial] ?? LINES.everyman.house;
  const catchphrase = p.catchphrase?.trim();
  const peeve = p.pet_peeve?.trim();
  return [
    catchphrase ? `${first} ${catchphrase}` : first,
    second,
    peeve ? `${third}${PEEVE[p.dial](bare(peeve))}` : third,
  ];
}

/** Classic office names to shuffle from at the hire moment. */
export const NAME_POOL: readonly string[] = (
  'Diane Rhonda Priya Martin Tony Phil Pam Doug Deb Carol Gary Hank Walt Raj Lorraine Margaret Vince Joyce Brenda Ray Kyle Wendy Bev Nina Stan Sal ' +
  'Tyler Elaine Gloria Frank Denise Lou Marcy Ed Rosa Bill Yvonne Dale Ines Terry Joan Earl Meera Ron Sheila Hal Connie Mo Agnes Glen Tina Victor'
).split(' ');

/** Three names not already on the team. `seed` picks the draw, so Shuffle gives a new three each press. */
export function shuffleNames(taken: readonly string[], seed: number, n = 3): string[] {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  const free = NAME_POOL.filter((x) => !used.has(x.toLowerCase()));
  const pool = free.length >= n ? free : [...NAME_POOL];
  const out: string[] = [];
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  while (out.length < n && out.length < pool.length) {
    s = (s * 48271) % 2147483647;
    const pick = pool[s % pool.length]!;
    if (!out.includes(pick)) out.push(pick);
  }
  return out;
}

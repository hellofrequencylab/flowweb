// Screening for what the Owner types about an Office seat (FW-C-241): a seat's name may not be a slur or a real
// public figure, and free text on a persona (catchphrase, pet peeve, interview) may not hold a slur. Shared by fwd,
// which refuses, and the web hire flow, which warns as the Owner types. Pure functions, safe in the browser.
// The figure list is a starting set, not a complete one; fwd is the gate either way.

// Screening. Slurs are kept as hashes so the list does not print them; real public figures are plain.
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
};
/** Matched anywhere inside the squashed text. */
const SLUR_INSIDE = new Set(
  '19mj789 1ogqgnx 1s2laok 15fvo3p 1wfnhou f79hgw 1ycbij3 1wktobu 1s6uih8 vaxalk 157bpup 1vngl4n w1l9s4 6ilkeh dn85c5'.split(
    ' ',
  ),
);
/** Matched as a whole word only (short or common-substring terms). */
const SLUR_WORD = new Set(
  '1ddoja5 6ichpm yy78ri 11sx6ip 1p1uv49 5kl94a 17te2dv 1x6y0cl 1v7p2w2 1ubmu64 ykn8e7 1fhzz46 u74m7v 10yzs8e oi776v pxg9sv 122kmm1 8ze58x 9epqb5 1ongl9g 1fcbu2d 1q5twaw 1doppeb'.split(
    ' ',
  ),
);
const PUBLIC_FIGURES = (
  'donald trump|joe biden|kamala harris|barack obama|michelle obama|hillary clinton|bill clinton|' +
  'george bush|mike pence|jd vance|elon musk|jeff bezos|mark zuckerberg|bill gates|steve jobs|' +
  'tim cook|sam altman|warren buffett|taylor swift|kim kardashian|kanye west|kylie jenner|' +
  'justin bieber|selena gomez|ariana grande|lady gaga|billie eilish|tom hanks|tom cruise|brad pitt|' +
  'leonardo dicaprio|dwayne johnson|will smith|keanu reeves|morgan freeman|oprah winfrey|' +
  'ellen degeneres|jimmy fallon|joe rogan|tucker carlson|vladimir putin|volodymyr zelensky|' +
  'xi jinping|kim jong un|emmanuel macron|king charles|prince harry|meghan markle|pope francis|' +
  'pope leo|lebron james|michael jordan|cristiano ronaldo|lionel messi|serena williams|tiger woods|' +
  'tom brady|greta thunberg|nancy pelosi|alexandria ocasio cortez|bernie sanders|ron desantis|' +
  'gavin newsom|robert kennedy|marjorie taylor greene|mitch mcconnell|chuck schumer|adolf hitler|' +
  'osama bin laden|martin luther king|abraham lincoln|george washington|albert einstein|' +
  'princess diana|mr beast|mrbeast|pewdiepie|andrew tate|jeffrey epstein|charles manson|ted bundy|' +
  'oprah|beyonce|rihanna|shakira|eminem|zendaya'
)
  .split('|')
  .map((n) => n.replace(/[^a-z]/g, ''));

const LEET: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  $: 's',
  '!': 'i',
};
const words = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[013457@$!]/g, (c) => LEET[c] ?? c)
    .split(/[^a-z]+/)
    .filter(Boolean);

function hasSlur(text: string): boolean {
  const ws = words(text);
  if (ws.some((w) => SLUR_WORD.has(fnv(w)) || SLUR_WORD.has(fnv(w.replace(/(.)\1+/g, '$1'))))) return true;
  for (const squashed of [ws.join(''), ws.join('').replace(/(.)\1+/g, '$1')])
    for (let i = 0; i < squashed.length; i++)
      for (let j = i + 4; j <= Math.min(squashed.length, i + 12); j++)
        if (SLUR_INSIDE.has(fnv(squashed.slice(i, j)))) return true;
  return false;
}

export type ScreenResult = null | 'slur' | 'public_figure';
export const SCREEN_WORDS: Record<'slur' | 'public_figure', string> = {
  slur: 'That one is not allowed. Pick another.',
  public_figure: 'That reads as a real public figure. Pick a name that is only theirs.',
};

/** A seat's name: no slurs and no real public figures. */
export function screenName(name: string): ScreenResult {
  if (hasSlur(name)) return 'slur';
  const squashed = words(name).join('');
  if (squashed && PUBLIC_FIGURES.some((f) => squashed.includes(f))) return 'public_figure';
  return null;
}

/** Free text on a persona (catchphrase, pet peeve, interview answers): no slurs. */
export const screenText = (text: string): ScreenResult => (hasSlur(text) ? 'slur' : null);

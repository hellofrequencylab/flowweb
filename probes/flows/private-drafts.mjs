// Probe for FW-C-226 (a build hunt offers the organizer a private draft, and gathers what it shows):
// `pnpm probe flows/private-drafts`. Tier 0.
// Surfaces: composeBody, parseLeads and newHunt in packages/daemon/src/flows/hunts.ts with the shipped
// flows/neighborhood-activation/config.json, brief in packages/daemon/src/overseer/cycle.ts, and checkDraft in
// packages/daemon/src/flows/draft-gate.ts. The TypeScript is loaded with the repo's tsx loader.
// Why: on 2026-12-08 an organizer complained about an event listed and announced without asking. The Owner
// asked that a build hunt make a private draft instead ("Have it listed as a private claim link"), and
// Frequency's claim builder (frequency-web LIVE-3263) now refuses a note that does not say so. The old build
// line was "I set up a page for your event on Frequency. It is yours to claim: {{claim_url}}".
// The surface this probe expects:
//   A build hunt's note carries {{claim_url}} after a line saying it is a private draft, only visible to them
//   until they publish it, and never "yours to claim" or "set up a page for your event". A hunt lead keeps
//   event.ends_at, event.location, event.description (no em or en dash) and up to four distinct https
//   event.images fwd may fetch; a lead without them is shaped as before. The brief of a cycle with a due
//   build hunt asks for those four details, and one without a build hunt does not.
//
// Proves, in order:
//   1. The build note says private until they publish, keeps the slot and the opt-out, and passes the gate.
//   2. A lead keeps the draft details, cleaned; a bare lead gains no keys.
//   3. The brief asks for the details only when a build hunt is due.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, probe, root } from '../c0/_lib.mjs';

const NAME = 'flows/private-drafts';
const ROW = 'FW-C-226';
const CONFIG = join(root, 'flows', 'neighborhood-activation', 'config.json');
const url = (p) => JSON.stringify(pathToFileURL(join(root, p)).href);

function runTs(code) {
  const loader = pathToFileURL(join(root, 'node_modules/tsx/dist/loader.mjs')).href;
  const r = spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e', code], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  });
  check(r.status === 0, `loading the TypeScript failed: ${(r.stderr || r.stdout || '').slice(0, 600)}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

await probe(NAME, async () => {
  const r = runTs(`
    import { readFileSync } from 'node:fs';
    const h = await import(${url('packages/daemon/src/flows/hunts.ts')});
    const c = await import(${url('packages/daemon/src/overseer/cycle.ts')});
    const g = await import(${url('packages/daemon/src/flows/draft-gate.ts')});
    const v = await import(${url('packages/daemon/src/flows/voice.ts')});
    const cfg = JSON.parse(readFileSync(${JSON.stringify(CONFIG)}, 'utf8'));
    const at = new Date('2026-12-09T08:00:00Z');
    const plain = h.newHunt(cfg, { name: 'Baths', looking_for: 'sound baths', region: 'north-county-sd' }, at);
    const build = { ...plain, build: true };
    const [lead] = h.parseLeads({ leads: [{ hunt_id: build.id,
      event: { title: 'Bath', url: 'https://example.com/e', ends_at: '2026-12-20T20:00:00Z', location: 'Encinitas',
        description: 'Bowls and rest \\u2014 bring a mat.',
        images: ['https://img.example.com/1.jpg', 'http://img.example.com/2.jpg', 'https://www.instagram.com/p/3.jpg',
          'https://img.example.com/1.jpg', 'https://img.example.com/4.jpg', 'https://img.example.com/5.jpg',
          'https://img.example.com/6.jpg', 'https://img.example.com/7.jpg'] },
      organizer: { name: 'Mirabai', email: 'mirabai@example.com', source_url: 'https://example.com/contact' },
      body: v.OWNER_NOTE }] });
    const [bare] = h.parseLeads({ leads: [{ event: { title: 'x', url: 'https://example.com/e' } }] });
    const body = h.composeBody(cfg, build, lead);
    const note = { requireLink: false, maxWords: v.NOTE_MAX_WORDS, maxEmoji: v.NOTE_MAX_EMOJI };
    const blocks = g.checkDraft({ body, subject: 'Your sound bath', send_via: 'email', to: 'mirabai@example.com', touch: 1 }, note).blocks.map((b) => b.code);
    console.log(JSON.stringify({
      body, blocks, event: lead.event, bareKeys: Object.keys(bare.event).sort(),
      withBuild: c.brief('neighborhood-activation', {}, [build], [], false),
      without: c.brief('neighborhood-activation', {}, [plain], [], false),
    }));
  `);

  // 1. The note.
  const body = String(r.body);
  check(
    /private draft[^\n]*only visible to you until you publish it[^\n]*\{\{claim_url\}\}/.test(body),
    `the build note does not say it is a private draft only they see until they publish it (row ${ROW}): ${JSON.stringify(body.slice(-420))}`,
  );
  check(!/yours to claim|set up a page for your event|\bI put (?:your|it)\b/i.test(body), 'the build note still says we put their event up');
  check(/reply "no"/i.test(body) && body.includes('https://example.com/contact'), 'the build note lost its source page or opt-out');
  check(r.blocks.length === 0, `the gate blocks the Owner's note as a build note: ${JSON.stringify(r.blocks)}`);

  // 2. The lead.
  const e = r.event;
  check(e.ends_at === '2026-12-20T20:00:00Z' && e.location === 'Encinitas', `the lead lost the end time or place: ${JSON.stringify(e)}`);
  check(typeof e.description === 'string' && e.description.length > 0 && !/[–—]/.test(e.description), `the description is missing or holds a dash: ${JSON.stringify(e.description)}`);
  const want = ['https://img.example.com/1.jpg', 'https://img.example.com/4.jpg', 'https://img.example.com/5.jpg', 'https://img.example.com/6.jpg'];
  check(JSON.stringify(e.images) === JSON.stringify(want), `the photos are not four distinct fetchable https addresses: ${JSON.stringify(e.images)}`);
  check(JSON.stringify(r.bareKeys) === JSON.stringify(['country', 'starts_at', 'title', 'url']), `a bare lead gained keys: ${JSON.stringify(r.bareKeys)}`);

  // 3. The brief.
  const asks = (b) => ['event.ends_at', 'event.location', 'event.description', 'event.images'].every((k) => b.includes(k));
  check(asks(String(r.withBuild)), 'the brief of a cycle with a build hunt does not ask for the private draft details');
  check(!asks(String(r.without)), 'the brief asks for private draft details with no build hunt due');
});

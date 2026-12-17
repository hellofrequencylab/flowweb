// Probe for FW-C-249 (lead hunts can reach all of Southern California): `pnpm probe flows/socal-regions`.
// probe-timeout-s: 60
// Tier 0.
// Surfaces: flows/neighborhood-activation/config.json, packages/daemon/src/flows/hunts.ts (newHunt, pure) and
// packages/daemon/src/flows/neighborhood-admin.ts (validateConfig, pure).
//
// Proves, in order:
//   1. The shipped outreach config names the LA coast and Long Beach, the Inland Empire and Ventura County as
//      regions, next to the four it had, and still validates as a whole.
//   2. A hunt can be saved for each new region and for one of its sub-areas; before, newHunt refused any region
//      outside North County, Orange County, Temecula Valley and San Diego, so the Owner's SoCal hunts failed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, probe, root } from '../c0/_lib.mjs';

const NAME = 'flows/socal-regions';
const imp = (p) => import(pathToFileURL(join(root, p)).href);
const NEW = { 'los-angeles-coast': 'long-beach', 'inland-empire': 'riverside', ventura: 'ventura-oxnard' };
const OLD = ['north-county-sd', 'orange-county', 'inland-north', 'san-diego'];

await probe(NAME, async () => {
  const cfg = JSON.parse(readFileSync(join(root, 'flows/neighborhood-activation/config.json'), 'utf8'));
  const ids = cfg.territories.map((t) => t.id);
  for (const id of [...OLD, ...Object.keys(NEW)]) check(ids.includes(id), `the config has no region ${id}`);
  const { validateConfig } = await imp('packages/daemon/src/flows/neighborhood-admin.ts');
  const errs = validateConfig(cfg);
  check(errs.length === 0, `the shipped config does not validate: ${errs.join('; ')}`);

  const { newHunt } = await imp('packages/daemon/src/flows/hunts.ts');
  for (const [region, area] of Object.entries(NEW)) {
    let h = null;
    try {
      h = newHunt(cfg, { name: `Studios, ${region}`, looking_for: 'Independent studios with a public schedule', region, areas: [area] }, new Date());
    } catch (e) {
      check(false, `a hunt for ${region} was refused: ${e.message}`);
      continue;
    }
    check(h.region === region && h.areas.join() === area, `the hunt for ${region} kept ${h.region} / ${h.areas}`);
  }
});

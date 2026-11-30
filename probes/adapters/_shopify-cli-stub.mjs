// A stand-in for the Shopify CLI's theme commands, used by probes/adapters/shopify-site.test.ts.
// Tier 0. Not a probe itself. Usage: node _shopify-cli-stub.mjs <state-dir> theme <command> ...
// State lives in <state-dir>/state.json; every call is appended to <state-dir>/calls.jsonl with its
// argv and whether the theme token arrived in the environment (the token value is never written).
// The token must equal <state-dir>/token, as the real CLI would refuse a wrong password.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const [stateDir, ...argv] = process.argv.slice(2);
const statePath = join(stateDir, 'state.json');
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const token = process.env.SHOPIFY_CLI_THEME_TOKEN;
appendFileSync(
  join(stateDir, 'calls.jsonl'),
  `${JSON.stringify({ argv, token_in_env: !!token, env_keys: Object.keys(process.env).sort() })}\n`,
);

const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (argv[0] !== 'theme') die(`unknown command ${argv[0]}`);
if (token !== readFileSync(join(stateDir, 'token'), 'utf8')) die('Error: invalid Theme Access password');
if (!flag('--store')) die('Error: --store is required');
const save = () => writeFileSync(statePath, JSON.stringify(state));
const theme = (id) => state.themes.find((t) => String(t.id) === String(id)) ?? die(`Error: theme ${id} not found`);
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));

switch (argv[1]) {
  case 'list':
    console.log('Shopify CLI banner line');
    console.log(JSON.stringify(state.themes.map(({ id, name, role }) => ({ id, name, role }))));
    break;
  case 'pull': {
    const t = theme(flag('--theme'));
    for (const [p, b64] of Object.entries(t.files)) {
      const abs = join(flag('--path'), p);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, Buffer.from(b64, 'base64'));
    }
    break;
  }
  case 'push': {
    const t = theme(flag('--theme'));
    if (t.role === 'live' && !argv.includes('--allow-live')) die('Error: refusing to push to the live theme');
    const root = flag('--path');
    const incoming = Object.fromEntries(
      walk(root).map((p) => [relative(root, p).split(sep).join('/'), readFileSync(p).toString('base64')]),
    );
    if (!argv.includes('--nodelete')) t.files = {};
    Object.assign(t.files, incoming);
    save();
    break;
  }
  case 'duplicate': {
    const src = theme(flag('--theme'));
    const id = Math.max(...state.themes.map((t) => t.id)) + 1;
    state.themes.push({ id, name: flag('--name'), role: 'unpublished', files: { ...src.files } });
    save();
    console.log(JSON.stringify({ theme: { id, name: flag('--name'), role: 'unpublished' } }));
    break;
  }
  case 'publish': {
    const t = theme(flag('--theme'));
    for (const x of state.themes) if (x.role === 'live') x.role = 'unpublished';
    t.role = 'live';
    save();
    break;
  }
  case 'delete':
    state.deleted = (state.deleted ?? 0) + 1;
    save();
    break;
  default:
    die(`unknown theme command ${argv[1]}`);
}

// Probe for FW-C-246 (a client's own FlowWeb server): `pnpm probe ops/client-server`. Tier 0.
// Surfaces: the files under ops/client-server/ read as text, `bash -n` on setup.sh, and
// `setup.sh --render <dir> --label <name>`, which only writes the filled-in unit files to a temp
// folder. Nothing is installed, no service is started and no network is used.
//
// Proves:
//   1. Both unit files run as a user that is not root, restart always, and hold no secret: no
//      variable that names one, no file of variables, no token-shaped text.
//   2. Every variable a unit sets is one the program it starts really reads (or PATH).
//   3. fwd is started on 127.0.0.1 only, with pairing left on; the relay is sent to an https site.
//   4. setup.sh parses, never traces, never reads typed input, never names a secret variable, and
//      opens the firewall for SSH only. Its --render fills every placeholder and refuses a bad label.
//   5. Neither setup.sh nor the README writes a secret with echo, printf, tee or a here-document;
//      the README makes the secret files with `install -m 600 /dev/null`.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { check, missing, probe, root, tmpDir } from '../c0/_lib.mjs';

const DIR = join(root, 'ops/client-server');
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL/i;
const SECRET_SHAPE = /\b(fwr_[A-Za-z0-9]{8,}|shp(at|tka|ss)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9-]{20,})/;
const SECRET_FILE = /relay\.token|\/creds\//;
const WRITES = /\b(echo|printf|tee)\b|<<|\bcat\s*>/;

function read(name) {
  const p = join(DIR, name);
  if (!existsSync(p)) missing(`ops/client-server/${name} does not exist`);
  return readFileSync(p, 'utf8');
}

function sources(rel) {
  const p = join(root, rel);
  if (statSync(p).isFile()) return readFileSync(p, 'utf8');
  return readdirSync(p, { recursive: true })
    .filter((f) => /\.(ts|mjs)$/.test(f) && !/\.test\./.test(f))
    .map((f) => readFileSync(join(p, f), 'utf8'))
    .join('\n');
}

/** The [Service] section of a unit file as [key, value] pairs, comments left out. */
function service(text) {
  const out = [];
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) section = head[1];
    else if (section === 'Service') out.push([line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]);
  }
  return out;
}

function checkUnit(name, text, code) {
  const kv = service(text);
  const all = (k) => kv.filter(([key]) => key === k).map(([, v]) => v);
  const user = all('User');
  check(user.length === 1 && !['', 'root', '0'].includes(user[0]), `${name}: must set one User= that is not root`);
  check(all('Restart').join() === 'always', `${name}: Restart= must be always`);
  check(!SECRET_SHAPE.test(text), `${name}: holds text shaped like a token`);
  for (const k of ['EnvironmentFile', 'PassEnvironment', 'LoadCredential', 'SetCredential'])
    check(all(k).length === 0, `${name}: ${k}= is not allowed; secrets are read from files under FW_HOME`);
  const env = {};
  for (const v of all('Environment')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(\S*)$/.exec(v);
    check(m, `${name}: Environment=${v} is not one NAME=value`);
    check(!SECRET_NAME.test(m[1]), `${name}: sets ${m[1]}, which names a secret`);
    const reads = new RegExp(`\\benv\\.${m[1]}\\b|\\benv\\[['"]${m[1]}['"]\\]`);
    check(m[1] === 'PATH' || reads.test(code), `${name}: sets ${m[1]}, which the code it starts never reads`);
    env[m[1]] = m[2];
  }
  const exec = all('ExecStart');
  check(exec.length === 1, `${name}: needs exactly one ExecStart=`);
  return { env, exec: exec[0] };
}

await probe('ops/client-server', async () => {
  const fwd = checkUnit(
    'flowweb.service',
    read('flowweb.service'),
    ['packages/daemon/src', 'packages/ledger/src', 'packages/adapters/src'].map(sources).join('\n'),
  );
  check(/ packages\/daemon\/src\/bin\.ts( |$)/.test(fwd.exec), 'flowweb.service: ExecStart must start fwd');
  const hosts = [...fwd.exec.matchAll(/--host[= ](\S+)/g)].map((m) => m[1]);
  check(hosts.length === 1 && hosts[0] === '127.0.0.1', 'flowweb.service: fwd must be started with --host 127.0.0.1');
  check(!('FW_DEV_NO_AUTH' in fwd.env), 'flowweb.service: FW_DEV_NO_AUTH turns pairing off');
  check(fwd.env.FW_HOME?.startsWith('/home/'), 'flowweb.service: FW_HOME must be under the service user home');

  const relay = checkUnit('flowweb-relay.service', read('flowweb-relay.service'), sources('hosted/relay/fw-relay.mjs'));
  check(/ hosted\/relay\/fw-relay\.mjs$/.test(relay.exec), 'flowweb-relay.service: ExecStart must start the relay');
  check(/^https:\/\/[a-z0-9.-]+$/.test(relay.env.FW_RELAY_SITE ?? ''), 'flowweb-relay.service: FW_RELAY_SITE must be https');
  check(relay.env.FW_HOME === fwd.env.FW_HOME, 'the two units must share one FW_HOME');

  const setup = read('setup.sh');
  const readme = read('README.md');
  const syntax = spawnSync('bash', ['-n', join(DIR, 'setup.sh')], { encoding: 'utf8' });
  check(syntax.status === 0, `setup.sh does not parse: ${syntax.stderr}`);
  const code = setup.split('\n').filter((l) => !l.trim().startsWith('#'));
  check(!code.some((l) => /set\s+-[a-z]*x|xtrace/.test(l)), 'setup.sh must not trace its commands');
  check(!code.some((l) => /(^|[;&|]|\bthen|\bdo)\s*read\s/.test(l)), 'setup.sh must not read typed input');
  check(!code.some((l) => /\$\{?\w*(TOKEN|SECRET|PASSWORD|API_?KEY)\w*/i.test(l)), 'setup.sh uses a secret variable');
  check(!SECRET_SHAPE.test(setup) && !SECRET_SHAPE.test(readme), 'setup.sh or README holds text shaped like a token');
  check(code.some((l) => /ufw default deny incoming/.test(l)), 'setup.sh must deny incoming traffic by default');
  const allowed = code.filter((l) => /ufw\s+allow/.test(l)).map((l) => l.trim());
  check(allowed.join() === 'ufw allow OpenSSH', `setup.sh may open SSH only, found: ${allowed.join('; ')}`);
  for (const [name, text] of [['setup.sh', setup], ['README.md', readme]])
    for (const line of text.split('\n')) {
      const shown = /^\s*(sudo -iu \w+ )?(install -m 600 \/dev\/null|nano|stat) /.test(line);
      const tests = /^\s*if \[ -s /.test(line);
      if (SECRET_FILE.test(line) && !shown && !tests)
        check(!WRITES.test(line) && !/[^-]>\s*\S/.test(line), `${name} writes a secret file in a command: ${line.trim()}`);
    }
  check(/install -m 600 \/dev\/null \S*relay\.token/.test(readme), 'README must make relay.token with install -m 600 /dev/null');
  check(/install -m 600 \/dev\/null \S*\/creds\/crd_/.test(readme), 'README must make the creds file with install -m 600 /dev/null');

  const out = tmpDir('client-server');
  const run = (label) => spawnSync('bash', [join(DIR, 'setup.sh'), '--render', out, '--label', label], { encoding: 'utf8' });
  const ok = run('probe-shop');
  check(ok.status === 0, `setup.sh --render failed: ${ok.stderr}`);
  for (const unit of ['flowweb.service', 'flowweb-relay.service']) {
    const made = readFileSync(join(out, unit), 'utf8');
    check(!/__[A-Z_]+__/.test(made), `${unit}: --render left a placeholder unfilled`);
    check(service(made).some(([k, v]) => k === 'ExecStart' && v.startsWith('/')), `${unit}: ExecStart is not an absolute path`);
  }
  check(readFileSync(join(out, 'flowweb-relay.service'), 'utf8').includes('FW_RELAY_LABEL=probe-shop'), 'the label was not filled in');
  check(run('bad label; id').status !== 0, 'setup.sh accepted a label with a space and a semicolon');
});

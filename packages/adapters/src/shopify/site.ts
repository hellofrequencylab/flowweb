// FW-C-174: Shopify as a site platform, by driving the Shopify CLI headless (`shopify theme ...`), the
// same way FlowWeb drives other vendor CLIs. A store's themes are the site's copies; the published
// theme is the live copy. The guard (../site/guard.ts) still wraps this adapter; the adapter keeps its
// own hard limits too, so a caller that forgets the guard still cannot hurt the live store:
//   - it never passes --live, --allow-live, --password, or any delete command;
//   - every push names a theme id, carries --nodelete, and is refused if that theme is the live one;
//   - the Theme Access password travels only in SHOPIFY_CLI_THEME_TOKEN, never in argv, and is
//     scrubbed from any error text.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { buildSandboxEnv } from '../sdk/process.ts';
import { type SiteCopy, SiteError, type SiteFiles, type SitePlatform } from '../site/types.ts';

/** Where the Theme Access password goes. The CLI reads it from here. */
export const SHOPIFY_THEME_TOKEN_ENV = 'SHOPIFY_CLI_THEME_TOKEN';
/** Arguments this adapter must never send. */
export const SHOPIFY_FORBIDDEN_ARGS = ['--live', '-l', '--allow-live', '-a', '--password', 'delete'] as const;

export interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}
export type ShopifyExec = (argv: string[], opts: { env: Record<string, string>; cwd: string }) => CliResult;

export interface ShopifySiteOptions {
  /** The store, e.g. example.myshopify.com. */
  store: string;
  /** The Theme Access password, already resolved from its credential handle. */
  password: string;
  /** The CLI binary. Default `shopify` on PATH. */
  bin?: string;
  exec?: ShopifyExec;
  /** Scratch directory for pulls and pushes. Default a fresh temp directory per call. */
  scratch?: string;
  parentEnv?: NodeJS.ProcessEnv;
}

const STORE_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

function defaultExec(bin: string): ShopifyExec {
  return (argv, { env, cwd }) => {
    const r = spawnSync(bin, argv, { env, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return {
      status: r.status ?? 1,
      stdout: r.stdout ?? '',
      stderr: r.error ? String(r.error) : (r.stderr ?? ''),
    };
  };
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** Pulls a JSON value out of CLI output that may carry a banner before it. */
function parseJson(text: string): unknown {
  const start = text.search(/[[{]/);
  if (start < 0) throw new Error('no JSON in the output');
  return JSON.parse(text.slice(start));
}

export function createShopifySite(o: ShopifySiteOptions): SitePlatform {
  if (!STORE_RE.test(o.store))
    throw new SiteError('SITE_PLATFORM', `"${o.store}" is not a store address like example.myshopify.com`);
  if (!o.password) throw new SiteError('SITE_PLATFORM', 'no Theme Access password was given');
  const exec = o.exec ?? defaultExec(o.bin ?? 'shopify');
  const scrub = (s: string) => s.split(o.password).join('[REDACTED:credential]');

  const run = (args: string[], cwd?: string): string => {
    for (const a of args)
      if ((SHOPIFY_FORBIDDEN_ARGS as readonly string[]).includes(a))
        throw new SiteError('SITE_PLATFORM', `refused to run the Shopify CLI with ${a}`);
    const home = mkdtempSync(join(tmpdir(), 'fw-shopify-home-'));
    try {
      const env = buildSandboxEnv({
        home,
        credentialEnv: { [SHOPIFY_THEME_TOKEN_ENV]: o.password },
        extra: { SHOPIFY_CLI_NO_ANALYTICS: '1', CI: '1' },
        ...(o.parentEnv ? { parentEnv: o.parentEnv } : {}),
      });
      const argv = ['theme', ...args, '--store', o.store];
      const r = exec(argv, { env, cwd: cwd ?? home });
      if (r.status !== 0) {
        const why = scrub(`${r.stderr}\n${r.stdout}`.trim()).slice(0, 600);
        throw new SiteError('SITE_PLATFORM', `shopify theme ${args[0]} failed: ${why || `exit ${r.status}`}`);
      }
      return r.stdout;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  const toCopy = (t: { id: unknown; name: unknown; role: unknown }): SiteCopy => ({
    id: String(t.id),
    name: String(t.name),
    role: t.role === 'live' || t.role === 'main' ? 'live' : 'copy',
    preview_url: `https://${o.store}/?preview_theme_id=${encodeURIComponent(String(t.id))}`,
  });

  const listCopies = async (): Promise<SiteCopy[]> => {
    const out = parseJson(run(['list', '--json'])) as { id: unknown; name: unknown; role: unknown }[];
    if (!Array.isArray(out)) throw new SiteError('SITE_PLATFORM', 'shopify theme list did not return a list');
    return out.map(toCopy);
  };

  const scratch = () => mkdtempSync(join(o.scratch ?? tmpdir(), 'fw-shopify-files-'));

  return {
    name: `Shopify (${o.store})`,
    listCopies,

    async readFiles(copyId) {
      const dir = scratch();
      try {
        run(['pull', '--theme', copyId, '--path', dir]);
        const files: SiteFiles = new Map();
        for (const p of walk(dir)) files.set(relative(dir, p).split(sep).join('/'), readFileSync(p));
        return files;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    async writeFiles(copyId, files) {
      const target = (await listCopies()).find((c) => c.id === copyId);
      if (!target) throw new SiteError('SITE_NO_COPY', `the store has no theme ${copyId}`);
      if (target.role === 'live')
        throw new SiteError('SITE_LIVE_WRITE', `refused to push to the published theme (${target.name})`);
      const dir = scratch();
      try {
        for (const [p, v] of files) {
          const abs = join(dir, ...p.split('/'));
          if (!abs.startsWith(dir + sep))
            throw new SiteError('SITE_BAD_PATH', `refused an unsafe file path: ${p}`);
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, v);
        }
        run(['push', '--theme', copyId, '--path', dir, '--nodelete']);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },

    async createCopy(name, fromCopyId) {
      const out = parseJson(run(['duplicate', '--theme', fromCopyId, '--name', name, '--json'])) as Record<
        string,
        unknown
      >;
      const t = (out.theme ?? out) as { id: unknown; name: unknown };
      if (t.id === undefined)
        throw new SiteError('SITE_PLATFORM', 'shopify theme duplicate did not say the new id');
      return toCopy({ id: t.id, name: t.name ?? name, role: 'unpublished' });
    },

    async publish(copyId) {
      run(['publish', '--theme', copyId, '--force']);
    },
  };
}

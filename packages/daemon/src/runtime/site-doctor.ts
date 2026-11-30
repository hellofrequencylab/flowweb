// FW-C-185: `fw site doctor <project>`. Checks a project's site connection end to end without
// changing anything: the adapter is known, the credential handle resolves, the platform answers,
// exactly one copy is live, the client's own files are there on live, and the site's repository is
// named. Each check is pass, warn or fail with a one-line detail. It only reads: listing copies and
// reading the live copy's files. A detail never holds the secret: platform errors are scrubbed.
import { globToRegExp, SITE_PLATFORMS, type SitePlatform } from '@fw/adapters';
import type { SiteConnection } from '@fw/ledger';
import { resolveCredential } from '../creds/index.ts';
import type { DoctorCheck } from './doctor.ts';
import { type ConnectedSite, openConnectedSite } from './site-open.ts';

export interface SiteDoctorReport {
  project_id: string;
  slug: string;
  ok: boolean;
  checks: DoctorCheck[];
}

export interface SiteDoctorOpts {
  home: string;
  /** The platform CLI, when it is not on PATH (FW_SITE_CLI_BIN). */
  bin?: string;
  /** For tests: the platform instead of opening one. */
  platform?: SitePlatform;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function siteDoctor(
  project: { project_id: string; slug: string; connection: SiteConnection | null },
  o: SiteDoctorOpts,
): Promise<SiteDoctorReport> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorCheck['status'], detail: string) =>
    checks.push({ name, status, detail });
  const done = () => ({
    project_id: project.project_id,
    slug: project.slug,
    ok: checks.every((c) => c.status !== 'fail'),
    checks,
  });
  const c = project.connection;
  if (!c) {
    add('connection', 'fail', `${project.slug} has no site; run fw site connect ${project.slug} first`);
    return done();
  }
  add('connection', 'pass', `${c.platform} site ${c.site}`);
  add(
    'repository',
    c.repo_url ? 'pass' : 'warn',
    c.repo_url ?? 'no repository named; changes cannot be kept as pull requests until one is',
  );
  if (!o.platform && !SITE_PLATFORMS.includes(c.platform)) {
    add('adapter', 'fail', `no site adapter named "${c.platform}" (known: ${SITE_PLATFORMS.join(', ')})`);
    return done();
  }
  if (!o.platform) {
    try {
      resolveCredential(c.credential, { home: o.home });
      add('credential', 'pass', `${c.credential} resolves (value not shown)`);
    } catch (e) {
      add('credential', 'fail', msg(e));
      return done();
    }
  }
  let opened: ConnectedSite;
  try {
    opened = openConnectedSite(c, {
      home: o.home,
      ...(o.bin ? { bin: o.bin } : {}),
      ...(o.platform ? { platform: o.platform } : {}),
    });
  } catch (e) {
    add('adapter', 'fail', msg(e));
    return done();
  }
  const { site, scrub } = opened;
  let liveId: string;
  try {
    const copies = await site.listCopies();
    add('reach', 'pass', `${copies.length} cop${copies.length === 1 ? 'y' : 'ies'} on the site`);
    const live = copies.filter((x) => x.role === 'live');
    if (live.length !== 1) {
      add('live', 'fail', `expected exactly one live copy, found ${live.length}`);
      return done();
    }
    liveId = live[0]!.id;
    add('live', 'pass', `live copy is "${live[0]!.name}" (${liveId})`);
  } catch (e) {
    add('reach', 'fail', scrub(msg(e)));
    return done();
  }
  if (!c.owned_paths.length) {
    add('owned', 'warn', 'no client-owned files named, so FlowWeb could overwrite settings the client made');
    return done();
  }
  try {
    const paths = [...(await site.readFiles(liveId)).keys()];
    const absent = c.owned_paths.filter((g) => !paths.some((p) => globToRegExp(g).test(p)));
    add(
      'owned',
      absent.length ? 'warn' : 'pass',
      absent.length
        ? `no file on live matches ${absent.join(', ')}`
        : `${c.owned_paths.length} client-owned pattern(s) found on live`,
    );
  } catch (e) {
    add('owned', 'fail', scrub(msg(e)));
  }
  return done();
}

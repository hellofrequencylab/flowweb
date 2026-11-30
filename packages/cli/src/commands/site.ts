// FW-C-176: tie a project to the live site it looks after.
// fw site connect <project> --platform <p> --site <address> --credential <crd_...> [--repo-url <url>]
//   [--owned <glob,glob>]: saves the connection (a credential handle, never the secret). --owned names
//   the files the client owns, which FlowWeb copies from live and never writes.
// fw site show <project>: the saved connection.
import { EXIT, table } from '../output.ts';
import { need } from './system.ts';
import type { Command } from './types.ts';

const NEXT = (slug: string) => `Next: pnpm fw site show ${slug}`;

const connect: Command = {
  path: ['site', 'connect'],
  usage:
    'fw site connect <project> --platform <p> --site <address> --credential <crd_...> [--repo-url <url>] [--owned <globs>]',
  summary: 'Tie a project to its live site, the credential handle that opens it, and its repository',
  args: ['project'],
  options: ['platform', 'site', 'credential', 'repo-url', 'owned'],
  required: ['platform', 'site', 'credential'],
  async run(ctx) {
    const o = ctx.opts;
    const r = await need(ctx.client, 'siteConnect')(ctx.args[0]!, {
      platform: o.platform!,
      site: o.site!,
      credential: o.credential!,
      ...(o['repo-url'] !== undefined ? { repo_url: o['repo-url'] } : {}),
      ...(o.owned !== undefined ? { owned_paths: o.owned.split(',') } : {}),
    });
    if (ctx.json) ctx.io.out(JSON.stringify(r, null, 2));
    else {
      const c = r.connection!;
      ctx.io.out(
        `${r.slug}: ${c.platform} site ${c.site}, credential ${c.credential}, ` +
          `${c.owned_paths.length} client-owned pattern(s)${r.changed ? ` (event #${r.event_seq})` : ' (no change)'}`,
      );
      ctx.io.out(NEXT(r.slug));
    }
    return EXIT.OK;
  },
};

const show: Command = {
  path: ['site', 'show'],
  usage: 'fw site show <project>',
  summary: "Show a project's site connection",
  args: ['project'],
  options: [],
  async run(ctx) {
    const r = await need(ctx.client, 'siteConnect')(ctx.args[0]!);
    if (ctx.json) ctx.io.out(JSON.stringify(r, null, 2));
    else if (!r.connection) ctx.io.out(`${r.slug}: no site (fw site connect ${r.slug} ...)`);
    else {
      const c = r.connection;
      ctx.io.out(
        table([
          ['platform', c.platform],
          ['site', c.site],
          ['credential', c.credential],
          ['repository', c.repo_url ?? '-'],
          ['client-owned', c.owned_paths.join(', ') || '-'],
          ['connected', c.connected_at],
        ]),
      );
    }
    return EXIT.OK;
  },
};

export const siteCommands: Command[] = [connect, show];

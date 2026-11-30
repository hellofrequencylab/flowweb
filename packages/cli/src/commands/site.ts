// FW-C-176: tie a project to the live site it looks after, and check that connection.
// fw site connect <project> --platform <p> --site <address> --credential <crd_...> [--repo-url <url>]
//   [--owned <glob,glob>]: saves the connection (a credential handle, never the secret). --owned names
//   the files the client owns, which FlowWeb copies from live and never writes.
// fw site show <project>: the saved connection.
// FW-C-185: fw site doctor <project>: checks it end to end, reading only. Exits 1 when a check fails.
import { EXIT, table } from '../output.ts';
import { need } from './system.ts';
import type { Command } from './types.ts';

const MARK = { pass: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
const NEXT = (slug: string) => `Next: pnpm fw site doctor ${slug}`;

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

const doctor: Command = {
  path: ['site', 'doctor'],
  usage: 'fw site doctor <project>',
  summary: "Check a project's site connection end to end without changing anything",
  args: ['project'],
  options: [],
  async run(ctx) {
    const r = await need(ctx.client, 'siteDoctor')(ctx.args[0]!);
    const code = r.ok ? EXIT.OK : EXIT.FAILED;
    if (ctx.json) ctx.io.out(JSON.stringify(r, null, 2));
    else
      ctx.io.out(
        [
          `site doctor ${r.slug}: ${r.ok ? 'ready' : 'not ready'}`,
          table(r.checks.map((c) => [`  ${MARK[c.status]}`, c.name, c.detail])),
        ].join('\n'),
      );
    return code;
  },
};

// FW-C-186: fw site ask <project> --say <text> [--copy <id>]: an agent makes the change on a copy and
// the answer is a preview link. Exits 1 unless a preview is ready. Nothing here can make it live.
const ask: Command = {
  path: ['site', 'ask'],
  usage: 'fw site ask <project> --say <text> [--copy <copy id>]',
  summary: 'Ask in plain words for a site change; an agent makes it on a copy and answers with a preview',
  args: ['project'],
  options: ['say', 'copy'],
  required: ['say'],
  async run(ctx) {
    const r = await need(ctx.client, 'siteAsk')(ctx.args[0]!, {
      text: ctx.opts.say!,
      ...(ctx.opts.copy !== undefined ? { copy: ctx.opts.copy } : {}),
    });
    if (ctx.json) ctx.io.out(JSON.stringify(r, null, 2));
    else
      ctx.io.out(
        [
          r.reply,
          ...r.changed.map((p) => `  changed  ${p}`),
          ...r.skipped.map((s) => `  left     ${s.path} (${s.why})`),
        ].join('\n'),
      );
    return r.status === 'preview_ready' ? EXIT.OK : EXIT.FAILED;
  },
};

export const siteCommands: Command[] = [connect, show, doctor, ask];

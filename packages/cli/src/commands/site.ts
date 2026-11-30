// FW-C-176: tie a project to the live site it looks after, and check that connection.
// fw site connect <project> --platform <p> --site <address> --credential <crd_...> [--repo-url <url>]
//   [--owned <glob,glob>]: saves the connection (a credential handle, never the secret). --owned names
//   the files the client owns, which FlowWeb copies from live and never writes.
//   FW-C-197: --catalog-credential <crd_...> names a second handle, for a secret that can only read
//   products and prices; with it, fwd keeps a daily record of product and price changes.
// fw site show <project>: the saved connection.
// FW-C-187: fw site propose <project> --copy <id> --title <t> --by <person> [--role r] [--note n]
//   [--repo-dir d] [--base b]: a playground's changes become a pull request, a preview copy and an
//   approval ask. fw site proposals <project> lists them. Neither publishes anything.
// FW-C-185: fw site doctor <project>: checks it end to end, reading only. Exits 1 when a check fails.
import { EXIT, table } from '../output.ts';
import { need } from './system.ts';
import type { Command } from './types.ts';

const MARK = { pass: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
const NEXT = (slug: string) => `Next: pnpm fw site doctor ${slug}`;

const connect: Command = {
  path: ['site', 'connect'],
  usage:
    'fw site connect <project> --platform <p> --site <address> --credential <crd_...> [--repo-url <url>] [--owned <globs>] [--catalog-credential <crd_...>]',
  summary: 'Tie a project to its live site, the credential handle that opens it, and its repository',
  args: ['project'],
  options: ['platform', 'site', 'credential', 'repo-url', 'owned', 'catalog-credential'],
  required: ['platform', 'site', 'credential'],
  async run(ctx) {
    const o = ctx.opts;
    const r = await need(ctx.client, 'siteConnect')(ctx.args[0]!, {
      platform: o.platform!,
      site: o.site!,
      credential: o.credential!,
      ...(o['repo-url'] !== undefined ? { repo_url: o['repo-url'] } : {}),
      ...(o.owned !== undefined ? { owned_paths: o.owned.split(',') } : {}),
      ...(o['catalog-credential'] !== undefined ? { catalog_credential: o['catalog-credential'] } : {}),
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
          ['product record', c.catalog_credential ?? 'off (no --catalog-credential)'],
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

const propose: Command = {
  path: ['site', 'propose'],
  usage:
    'fw site propose <project> --copy <copy id> --title <title> --by <person> [--name <n>] [--role <owner|admin|helper>] [--note <text>] [--repo-dir <dir>] [--base <branch>]',
  summary:
    "Hand a playground's changes over for sign-off: a pull request, a preview copy and an approval ask",
  args: ['project'],
  options: ['copy', 'title', 'by', 'name', 'role', 'note', 'repo-dir', 'base'],
  required: ['copy', 'title', 'by'],
  async run(ctx) {
    const o = ctx.opts;
    const [p] = await need(ctx.client, 'sitePropose')(ctx.args[0]!, {
      copy_id: o.copy!,
      title: o.title!,
      by: o.by!,
      role: o.role ?? 'owner',
      ...(o.name !== undefined ? { name: o.name } : {}),
      ...(o.note !== undefined ? { note: o.note } : {}),
      ...(o.base !== undefined ? { base: o.base } : {}),
      ...(o['repo-dir'] !== undefined ? { repo_dir: o['repo-dir'] } : {}),
    });
    if (ctx.json) ctx.io.out(JSON.stringify(p, null, 2));
    else
      ctx.io.out(
        [
          `Proposed "${p!.title}" (${p!.id}): ${p!.files.length} file(s). Nothing is live yet.`,
          table([
            ['preview', p!.preview.preview_url ?? `copy ${p!.preview.copy_id}`],
            ['pull request', p!.pr.url],
            ['content', p!.preview.content_hash],
            ['approval', `${p!.approval.id}, open until ${p!.approval.expires_at}`],
            ['left as the client has them', p!.skipped_owned.join(', ') || '-'],
          ]),
        ].join('\n'),
      );
    return EXIT.OK;
  },
};

const proposals: Command = {
  path: ['site', 'proposals'],
  usage: 'fw site proposals <project>',
  summary: "List the changes proposed for a project's site, newest first",
  args: ['project'],
  options: [],
  async run(ctx) {
    const list = await need(ctx.client, 'sitePropose')(ctx.args[0]!);
    if (ctx.json) ctx.io.out(JSON.stringify(list, null, 2));
    else if (!list.length) ctx.io.out('no proposals yet');
    else ctx.io.out(table(list.map((p) => [p.id, p.created_at, p.proposer.name, p.title, p.pr.url])));
    return EXIT.OK;
  },
};

export const siteCommands: Command[] = [connect, show, doctor, ask, propose, proposals];

// FW-C-186: the wiring that lets the Owner ask for a site change from fw. It finds the project's
// site connection, opens the site the one guarded way (openConnectedSite), picks the agent the
// routing table picks for any other run, and hands them to requestSiteChange (FW-C-183), which
// holds the safety rules. This file adds none of its own: it only refuses early when there is no
// connection, scrubs the site's secret from the answer, and records what the agent cost.

import { join } from 'node:path';
import {
  type AdapterName,
  createAdapter,
  type GuardedSite,
  isAdapterName,
  type SitePlatform,
} from '@fw/adapters';
import { newId, type Writer } from '@fw/eventlog';
import type { SiteConnection } from '@fw/ledger';
import { findPolicy, loadPolicy } from '@fw/policy';
import { injectCredentials, redactLiterals } from '../creds/index.ts';
import { runCredentials } from '../pipeline/credentials.ts';
import { chooseAdapter } from '../pipeline/route.ts';
import { openConnectedSite } from '../runtime/site-open.ts';
import { createPlaygrounds } from '../sites/playground.ts';
import { type ChangeRequestReply, requestSiteChange } from './change-request.ts';

export interface SiteAskInput {
  text: string;
  /** The copy to change (a playground or preview). Without it a new copy of the live site is made. */
  copy?: string;
}

export interface SiteAskReport extends ChangeRequestReply {
  project_id: string;
  slug: string;
  /** False when another process holds the database, so the cost could not be written down here. */
  spend_recorded: boolean;
}

export interface SiteAskOptions {
  home: string;
  repoDir: string;
  env: Record<string, string | undefined>;
  /** The database writer, when this process holds it. */
  writer?: Writer;
  requester?: string;
  /** For tests: the platform instead of opening one. */
  platform?: SitePlatform;
  /** Picks the copy on the opened site when the input names none (a member's own playground). */
  pickCopy?: (site: GuardedSite, named: string | undefined) => Promise<string | undefined>;
}

export async function askSiteChange(
  shown: { project_id: string; slug: string; connection: SiteConnection | null },
  input: SiteAskInput,
  o: SiteAskOptions,
): Promise<SiteAskReport> {
  if (!shown.connection)
    throw Object.assign(new Error(`${shown.slug} has no site yet. Run: fw site connect ${shown.slug} ...`), {
      code: 'NOT_FOUND',
    });
  const name = chooseAdapter({ env: o.env, fwHome: o.home, repoDir: o.repoDir }).name;
  if (!isAdapterName(name)) throw Object.assign(new Error(`unknown adapter ${name}`), { code: 'CONFLICT' });
  const creds = injectCredentials(runCredentials({}, name as AdapterName, o.env), { home: o.home });
  const bin = o.env.FW_SITE_CLI_BIN;
  const opened = openConnectedSite(shown.connection, {
    home: o.home,
    ...(bin ? { bin } : {}),
    ...(o.platform ? { platform: o.platform } : {}),
  });
  const { publish: _never, ...site } = opened.site;
  const copy = o.pickCopy ? await o.pickCopy(opened.site, input.copy) : input.copy;
  const reply = await requestSiteChange(
    {
      site,
      adapter: createAdapter(name as AdapterName, { env: o.env }),
      policy: loadPolicy(findPolicy(o.repoDir, o.home)),
      workRoot: join(o.home, 'runs', 'site-requests'),
      projectId: shown.project_id,
      // The scripted vendor plays its site scenario; a real one reads the work order.
      start: { credentialEnv: creds.env, ...(name === 'fake' ? { scenario: 'site_change' } : {}) },
    },
    {
      text: input.text,
      requester: o.requester ?? 'owner',
      ownedPaths: shown.connection.owned_paths,
      ...(copy ? { copyId: copy } : {}),
    },
  );
  const clean = (s: string) => opened.scrub(redactLiterals(s, creds.literals));
  let spend_recorded = false;
  if (o.writer && (reply.cost_usd > 0 || reply.tokens_in > 0 || reply.tokens_out > 0)) {
    o.writer.run(
      `INSERT INTO spend_entries(id, project_id, kind, vendor, model, tokens_in, tokens_out, usd, idempotency_key)
       VALUES (?, ?, 'model_tokens', ?, ?, ?, ?, ?, ?)`,
      [
        newId('spd'),
        shown.project_id,
        reply.vendor,
        reply.model,
        reply.tokens_in,
        reply.tokens_out,
        reply.cost_usd,
        `site_change:${reply.id}`,
      ],
    );
    spend_recorded = true;
  }
  return {
    ...reply,
    reply: clean(reply.reply),
    agent_note: clean(reply.agent_note),
    project_id: shown.project_id,
    slug: shown.slug,
    spend_recorded,
  };
}

/** Who may ask from flowweb.app. Viewers may look and comment; they cannot ask for a change. */
export const ASK_ROLES = ['owner', 'admin', 'helper'] as const;

const refused = (code: string, message: string) => Object.assign(new Error(message), { code });

/**
 * FW-C-199: a member asks from flowweb.app. The relay stamps who is asking and their role. The
 * change lands on that person's own playground (made from live if they have none); naming any other
 * copy is refused, so nobody can ask an agent to write into someone else's work.
 */
export async function askForMember(
  shown: Parameters<typeof askSiteChange>[0],
  body: Record<string, unknown>,
  o: Omit<SiteAskOptions, 'requester' | 'pickCopy'>,
): Promise<SiteAskReport> {
  const by = typeof body.by === 'string' ? body.by.trim() : '';
  const label = typeof body.name === 'string' ? body.name.trim() : '';
  if (!by) throw refused('BAD_ARGUMENT', 'a change request needs who is asking (by)');
  if (!(ASK_ROLES as readonly unknown[]).includes(body.role))
    throw refused('FORBIDDEN', `only ${ASK_ROLES.join(', ')} may ask for a site change`);
  if (typeof body.text !== 'string') throw refused('BAD_ARGUMENT', 'a change request needs text');
  return askSiteChange(
    shown,
    { text: body.text },
    {
      ...o,
      requester: by,
      pickCopy: async (site) => {
        const mine = await createPlaygrounds(site).open({ id: by, ...(label ? { label } : {}) });
        if (typeof body.copy_id === 'string' && body.copy_id !== mine.copy.id)
          throw refused('FORBIDDEN', `copy ${body.copy_id} is not the playground of the person asking`);
        return mine.copy.id;
      },
    },
  );
}

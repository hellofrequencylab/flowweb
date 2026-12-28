// FW-C-255: read open security findings from Aikido's public REST API, read only.
// The key is a read-only API client (`<client_id>:<client_secret>`); this module never sends
// anything to Aikido but the client-credentials token request and GETs.

export const AIKIDO_HANDLE = 'crd_aikido';
export const AIKIDO_URL = 'https://app.aikido.dev';
/** Where a person opens a finding, whatever host fwd read it from. */
const AIKIDO_APP = 'https://app.aikido.dev';
const PAGE_MAX = 50; // 20 groups a page: far past any real workspace, and a stop for a looping host.
const TOP = 5;
const URGENT = ['critical', 'high'] as const;

export type Severity = 'critical' | 'high' | 'medium' | 'low' | string;

export interface AikidoFinding {
  id: number | string;
  title: string;
  severity: Severity;
  url: string;
}

export interface AikidoSummary {
  open: number;
  critical: number;
  high: number;
  top: AikidoFinding[];
  checked_at: string;
}

/** Aikido refused the key, answered something unreadable, or did not answer. Never carries the secret. */
export class AikidoError extends Error {}

export interface AikidoReadOptions {
  /** `<client_id>:<client_secret>`. */
  key: string;
  baseUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  timeoutMs?: number | undefined;
}

function splitKey(key: string): { id: string; secret: string } {
  const k = key.trim();
  const at = k.indexOf(':');
  if (at <= 0 || at === k.length - 1)
    throw new AikidoError('the Aikido key is not <client_id>:<client_secret>');
  return { id: k.slice(0, at), secret: k.slice(at + 1) };
}

async function call(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number, what: string) {
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new AikidoError(`Aikido did not answer the ${what}`);
  }
  if (!res.ok) throw new AikidoError(`Aikido answered ${res.status} to the ${what}`);
  try {
    return (await res.json()) as unknown;
  } catch {
    throw new AikidoError(`Aikido's answer to the ${what} is not JSON`);
  }
}

const rank = (s: string) => (s === 'critical' ? 0 : s === 'high' ? 1 : 2);

/** Every open issue group, summed: how many, how many critical and high, and the most urgent few. */
export async function readAikidoFindings(o: AikidoReadOptions): Promise<AikidoSummary> {
  const f = o.fetchImpl ?? fetch;
  const base = (o.baseUrl || AIKIDO_URL).replace(/\/$/, '');
  const timeoutMs = o.timeoutMs ?? 20_000;
  const { id, secret } = splitKey(o.key);
  const tok = await call(
    f,
    `${base}/api/oauth/token`,
    {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ grant_type: 'client_credentials' }),
    },
    timeoutMs,
    'token request',
  );
  const access = (tok as { access_token?: unknown })?.access_token;
  if (typeof access !== 'string' || !access) throw new AikidoError('Aikido gave no access token');

  const groups: Record<string, unknown>[] = [];
  for (let page = 0; page < PAGE_MAX; page++) {
    const got = await call(
      f,
      `${base}/api/public/v1/open-issue-groups?page=${page}`,
      { method: 'GET', headers: { authorization: `Bearer ${access}`, accept: 'application/json' } },
      timeoutMs,
      'findings request',
    );
    if (!Array.isArray(got)) throw new AikidoError("Aikido's findings answer is not a list");
    if (got.length === 0) break;
    groups.push(...(got as Record<string, unknown>[]));
  }

  const sev = (g: Record<string, unknown>) => String(g.severity ?? '').toLowerCase();
  const urgent = groups
    .filter((g) => (URGENT as readonly string[]).includes(sev(g)))
    .sort(
      (a, b) => rank(sev(a)) - rank(sev(b)) || Number(b.severity_score ?? 0) - Number(a.severity_score ?? 0),
    );
  return {
    open: groups.length,
    critical: groups.filter((g) => sev(g) === 'critical').length,
    high: groups.filter((g) => sev(g) === 'high').length,
    top: urgent.slice(0, TOP).map((g) => ({
      id: g.id as number | string,
      title: String(g.title ?? `Finding ${g.id}`),
      severity: sev(g),
      url: `${AIKIDO_APP}/issues/${encodeURIComponent(String(g.id))}/detail`,
    })),
    checked_at: (o.now ?? (() => new Date()))().toISOString(),
  };
}

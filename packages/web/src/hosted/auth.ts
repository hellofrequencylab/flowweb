/**
 * Hosted mode only (VITE_FW_HOSTED=1): logins for flowweb.app through Supabase Auth's REST API.
 * Local fwd uses pairing instead and never loads this path.
 *
 * Ways in: email and password, a one-time email link, Google (when VITE_FW_AUTH_GOOGLE is on) or
 * GitHub (when VITE_FW_AUTH_GITHUB is on), plus a password reset. The access token is kept in localStorage (a static site has no server
 * session) and sent as `Authorization: Bearer` to the hosted /v1. It is refreshed before it expires.
 *
 * Every message a person sees comes from SAY below, never from Supabase's text or from a link's
 * error_description, so a crafted link cannot put someone else's words on our page.
 */
const env = import.meta.env;
export const HOSTED = env.VITE_FW_HOSTED === '1';
/** What "the daemon is unreachable" means to the reader: on the mirror, no sync has arrived. */
export const UNREACHABLE = HOSTED ? 'No data from your machine yet' : "Can't reach fwd";
const URL_ = String(env.VITE_SUPABASE_URL ?? '').replace(/\/$/, '');
const KEY = String(env.VITE_SUPABASE_ANON_KEY ?? '');
const STORE = 'fw.hosted.session';

const on = (v: unknown) => ['1', 'true', 'on'].includes(String(v ?? '').toLowerCase());

/** Which ways in the sign-in screens should offer. Google needs its provider set up first. */
export const authMethods = {
  password: true,
  link: true,
  google: on(env.VITE_FW_AUTH_GOOGLE),
} as const;

/**
 * Whether "Continue with GitHub" is offered (FW-C-247). Kept apart from authMethods, whose exact shape
 * the FW-C-080 probe pins. GitHub needs its provider set up in Supabase first.
 */
export const githubSignIn: boolean = on(env.VITE_FW_AUTH_GITHUB);

const SAY = {
  // One sentence for a wrong password and an unconfirmed email alike, so the answer never says whether an
  // email has a login (Aikido 1579651781).
  credentials:
    'That email and password do not match, or the email is not confirmed yet. Check them, or sign in with an email link instead.',
  otherLogin:
    'You are already signed in with another login, so that link was not used. Sign out first, then open the link again.',
  confirm: 'Confirm your email first: open the link we sent you, then sign in.',
  taken: 'That email already has a login. Sign in instead, or reset your password.',
  weak: 'Choose a longer password: at least 8 characters.',
  email: 'That does not look like an email address.',
  slow: 'Too many tries in a row. Wait a minute, then try again.',
  expired: 'That link has expired or was already used. Ask for a new one.',
  cancelled: 'That sign-in was cancelled. Try again, or use your email.',
  signedOut: 'Sign in first.',
  code: 'That code did not work. Wait for a new one in your authenticator app and try again.',
  failed: 'Something went wrong on our side. Try again in a moment.',
} as const;

interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch seconds
  email: string | null;
}

/** The session this browser keeps: null when there is none, undefined when storage cannot be read. */
function stored(): Session | null | undefined {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Session | null;
    return s?.access_token ? s : null;
  } catch {
    return undefined;
  }
}
function load(): Session | null {
  return stored() ?? null;
}
// What the console and the setup assistant keep for this tab belongs to the login that wrote it (Aikido
// 1579651772). It leaves whenever that login does: a sign-out here, one in another tab, a session that
// cannot be renewed, or another login taking its place.
const TAB_HISTORY = ['fw.console.v1', 'fw.setup-assistant.v1'];
export function forgetTabHistory() {
  try {
    for (const k of TAB_HISTORY) sessionStorage.removeItem(k);
  } catch {
    /* storage blocked: nothing was kept */
  }
}

function save(s: Session | null) {
  const before = memory ? claims(memory.access_token).sub : undefined;
  if (!s || (before && claims(s.access_token).sub !== before)) forgetTabHistory();
  try {
    if (s) localStorage.setItem(STORE, JSON.stringify(s));
    else localStorage.removeItem(STORE);
  } catch {
    /* storage blocked: the session lasts for this page only */
  }
  memory = s;
}
let memory: Session | null = HOSTED ? load() : null;

const home = () => `${location.origin}/`;

// Login CSRF (Aikido 1579651752, Owner's choice 2026-12-28): a sign-in link this browser asked for (an emailed
// link, a reset, Google or GitHub started here within the hour) signs in straight away. Any other link that
// lands here asks "Continue as name@example.com?" first, so an attacker's link cannot sign someone into the
// attacker's login without a word. A link opened on a second device still works, with one extra tap.
const ASKED = 'fw.auth.asked';
const ASKED_FOR_MS = 60 * 60 * 1000;
function markAsked(): void {
  try {
    localStorage.setItem(ASKED, String(Date.now() + ASKED_FOR_MS));
  } catch {
    /* storage blocked: the landing will ask */
  }
}
function takeAsked(): boolean {
  try {
    const until = Number(localStorage.getItem(ASKED) ?? '0');
    localStorage.removeItem(ASKED);
    return until > Date.now();
  } catch {
    return false;
  }
}
let landedUnaskedFlag = false;
/** True when the sign-in that just landed came from a link this browser did not ask for. */
export function landedUnasked(): boolean {
  return landedUnaskedFlag;
}
/** The person confirmed the login that landed. */
export function acceptLanding(): void {
  landedUnaskedFlag = false;
}

async function auth(path: string, body: unknown, init: { method?: string; token?: string } = {}) {
  return fetch(`${URL_}/auth/v1${path}`, {
    method: init.method ?? 'POST',
    headers: {
      apikey: KEY,
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Supabase's error, mapped to one of our sentences. Its own text is never shown. */
async function failure(res: Response): Promise<Error> {
  const j = (await res.json().catch(() => ({}))) as { error_code?: string; code?: string | number };
  const code = String(j.error_code ?? j.code ?? '');
  if (res.status === 429 || /rate_limit/.test(code)) return new Error(SAY.slow);
  if (code === 'invalid_credentials' || code === 'invalid_grant') return new Error(SAY.credentials);
  if (code === 'email_not_confirmed') return new Error(SAY.credentials);
  if (code === 'user_already_exists' || code === 'email_exists') return new Error(SAY.taken);
  if (code === 'weak_password') return new Error(SAY.weak);
  if (code === 'validation_failed' || code === 'email_address_invalid') return new Error(SAY.email);
  if (code === 'otp_expired' || code === 'flow_state_expired') return new Error(SAY.expired);
  return new Error(SAY.failed);
}

interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
}

function keep(j: TokenAnswer): boolean {
  if (!j.access_token || !j.refresh_token) return false;
  save({
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: j.expires_at ?? Math.floor(Date.now() / 1000) + (j.expires_in ?? 3600),
    email: emailOf(j.access_token),
  });
  return true;
}

/** Signs in with email and password and keeps the session. */
export async function signInWithPassword(email: string, password: string): Promise<void> {
  const res = await auth('/token?grant_type=password', { email: email.trim(), password });
  if (!res.ok) throw await failure(res);
  if (!keep((await res.json()) as TokenAnswer)) throw new Error(SAY.failed);
}

/** Makes a new login. needsConfirm is true when the email must be confirmed before signing in. */
export async function signUp(email: string, password: string): Promise<{ needsConfirm: boolean }> {
  markAsked();
  const res = await auth(`/signup?redirect_to=${encodeURIComponent(home())}`, {
    email: email.trim(),
    password,
  });
  if (!res.ok) throw await failure(res);
  return { needsConfirm: !keep((await res.json()) as TokenAnswer) };
}

/** Sends a one-time sign-in link. It makes the login if the email is new. */
export async function sendLink(email: string): Promise<void> {
  markAsked();
  const res = await auth(`/otp?redirect_to=${encodeURIComponent(home())}`, {
    email: email.trim(),
    create_user: true,
  });
  if (!res.ok) throw await failure(res);
}

/** Where "Continue with Google" goes. Google sends the person back to this site's front page. */
export function googleUrl(): string {
  return `${URL_}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(home())}`;
}

export function signInWithGoogle(): void {
  markAsked();
  location.assign(googleUrl());
}

/**
 * Where "Continue with GitHub" goes. Supabase asks GitHub for the person's verified email, so a GitHub
 * login with the same email as an existing login lands in that same login, businesses and all.
 */
export function githubUrl(): string {
  return `${URL_}/auth/v1/authorize?provider=github&redirect_to=${encodeURIComponent(home())}`;
}

export function signInWithGitHub(): void {
  markAsked();
  location.assign(githubUrl());
}

/** Emails a link that lands as a 'recovery' redirect, where the screens ask for a new password. */
export async function sendPasswordReset(email: string): Promise<void> {
  markAsked();
  const res = await auth(`/recover?redirect_to=${encodeURIComponent(home())}`, { email: email.trim() });
  if (!res.ok) throw await failure(res);
}

/** Sets a new password for the signed-in person (after a reset link, or from Settings). */
export async function setPassword(password: string): Promise<void> {
  const token = await accessToken();
  if (!token) throw new Error(SAY.signedOut);
  const res = await auth('/user', { password }, { method: 'PUT', token });
  if (!res.ok) throw await failure(res);
}

const LINK_ERRORS: Record<string, string> = {
  otp_expired: SAY.expired,
  flow_state_expired: SAY.expired,
  access_denied: SAY.cancelled,
};

/**
 * Every emailed link, Google and GitHub land on `/#access_token=...` (or `/#error=...`). Keeps the session,
 * cleans the URL, and says what landed: a password reset ('recovery'), any other sign-in, or nothing.
 */
export function consumeRedirect(): { kind: 'signin' | 'recovery' | null; error: string | null } {
  const none = { kind: null, error: null } as const;
  if (!HOSTED || !location.hash.includes('=')) return none;
  const h = new URLSearchParams(location.hash.slice(1));
  const clean = () => history.replaceState(null, '', location.pathname + location.search);
  if (h.get('error') || h.get('error_code')) {
    const code = h.get('error_code') ?? h.get('error') ?? '';
    clean();
    return { kind: null, error: LINK_ERRORS[code] ?? (/expired/.test(code) ? SAY.expired : SAY.failed) };
  }
  const access = h.get('access_token');
  const refresh = h.get('refresh_token');
  if (!access || !refresh) return none;
  // A link that lands a different login on top of the one signed in here would swap the person into an
  // account that is not theirs without a word (Aikido 1579651752). The session they have is kept.
  const current = memory ? claims(memory.access_token).sub : undefined;
  const arriving = claims(access).sub;
  if (current && arriving !== current) {
    clean();
    return { kind: null, error: SAY.otherLogin };
  }
  landedUnaskedFlag = !takeAsked();
  keep({
    access_token: access,
    refresh_token: refresh,
    expires_in: Number(h.get('expires_in') ?? 3600),
    ...(h.get('expires_at') ? { expires_at: Number(h.get('expires_at')) } : {}),
  });
  clean();
  return { kind: h.get('type') === 'recovery' ? 'recovery' : 'signin', error: null };
}

function claims(jwt: string): { email?: string; sub?: string } {
  try {
    return JSON.parse(atob(jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      email?: string;
      sub?: string;
    };
  } catch {
    return {};
  }
}
function emailOf(jwt: string): string | null {
  return claims(jwt).email ?? null;
}

// Staying signed in (FW-C-244). Supabase rotates the refresh token on every use and, once the short reuse
// window has passed, treats an old one coming back as theft and ends the whole login. So:
//  - every tab reads the newest tokens from storage before refreshing, and tabs take turns (Web Locks), so a
//    tab that slept for hours never spends a refresh token another tab already used;
//  - only Supabase saying the refresh token is gone signs anyone out; a 5xx, a rate limit or no network keeps
//    the login and the next call tries again;
//  - the token is renewed a few minutes early, on a timer while the page is open and when it comes back to view.
const EARLY = 300; // seconds before expiry to renew
const GONE = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
  'user_banned',
  'invalid_grant',
]);
const now = () => Date.now() / 1000;
const fresh = (s: Session) => s.expires_at - EARLY > now();

/** What a renewal ended in. 'offline' means it could not tell, and the login is kept. */
export type Renewal = { kind: 'renewed'; token: string } | { kind: 'signed_out' } | { kind: 'offline' };

async function exchange(s: Session): Promise<Renewal> {
  let res: Response;
  try {
    res = await auth('/token?grant_type=refresh_token', { refresh_token: s.refresh_token });
  } catch {
    return { kind: 'offline' };
  }
  if (res.ok) {
    const j = (await res.json().catch(() => ({}))) as TokenAnswer;
    return keep(j) && memory ? { kind: 'renewed', token: memory.access_token } : { kind: 'offline' };
  }
  const j = (await res.json().catch(() => ({}))) as {
    error_code?: string;
    code?: string | number;
    error?: string;
  };
  const code = String(j.error_code ?? j.error ?? j.code ?? '');
  const gone =
    (res.status === 400 || res.status === 401 || res.status === 403) && (GONE.has(code) || code === '');
  if (!gone) return { kind: 'offline' };
  // One more look: another tab may have swapped the tokens a moment ago.
  const latest = stored();
  if (latest && latest.refresh_token !== s.refresh_token) {
    memory = latest;
    return fresh(latest) ? { kind: 'renewed', token: latest.access_token } : exchange(latest);
  }
  save(null);
  return { kind: 'signed_out' };
}

/**
 * Renews the login. `rejected` is an access token the server just turned down: if storage already holds a
 * different, fresh one (another tab renewed), that one is used without spending the refresh token.
 */
async function renewOnce(rejected: string | null): Promise<Renewal> {
  const latest = stored();
  if (latest === null) {
    memory = null; // signed out in another tab
    forgetTabHistory();
    return { kind: 'signed_out' };
  }
  const s = latest ?? memory;
  if (!s) return { kind: 'signed_out' };
  memory = s;
  if (fresh(s) && s.access_token !== rejected) return { kind: 'renewed', token: s.access_token };
  return exchange(s);
}

let renewing: Promise<Renewal> | null = null;
function renew(rejected: string | null): Promise<Renewal> {
  renewing ??= (async () => {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    return locks
      ? ((await locks.request('fw.hosted.renew', () => renewOnce(rejected))) as Renewal)
      : renewOnce(rejected);
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}

/** A valid access token, renewed when it has under five minutes left; null when signed out. */
export async function accessToken(): Promise<string | null> {
  const s = memory;
  if (!s) return null;
  if (fresh(s)) return s.access_token;
  const r = await renew(null);
  if (r.kind === 'renewed') return r.token;
  // Could not reach Supabase: keep the login and send what we have; the server says if it is too old.
  return r.kind === 'offline' ? (memory?.access_token ?? null) : null;
}

/** After the server turned `rejected` down with 401: renew once, so a stale token never means signing in again. */
export function renewAfterRejection(rejected: string | null): Promise<Renewal> {
  if (!memory && stored() == null) return Promise.resolve({ kind: 'signed_out' });
  return renew(rejected);
}

function keepFresh() {
  if (typeof window === 'undefined') return;
  const tick = () => {
    if (memory && !fresh(memory)) void accessToken();
  };
  // Another tab signed in, renewed or signed out: follow it.
  window.addEventListener('storage', (e) => {
    if (e.key === STORE) memory = load();
  });
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick();
  });
  setInterval(tick, 60_000);
}
if (HOSTED) keepFresh();

// FW-C-182: the second factor a site approval needs. An authenticator app is set up once (enrollTotp), and
// every approval verifies a fresh code (stepUp), which swaps the session for one that carries that proof.
export interface Factor {
  id: string;
  factor_type: string;
  status: string;
}
async function bearer(): Promise<string> {
  const token = await accessToken();
  if (!token) throw new Error(SAY.signedOut);
  return token;
}
/** The login's authenticator apps that are set up and working. */
export async function totpFactors(): Promise<Factor[]> {
  const res = await fetch(`${URL_}/auth/v1/user`, {
    headers: { apikey: KEY, Authorization: `Bearer ${await bearer()}` },
  });
  if (!res.ok) throw await failure(res);
  const j = (await res.json()) as { factors?: Factor[] };
  return (j.factors ?? []).filter((f) => f.factor_type === 'totp' && f.status === 'verified');
}
/** Starts setting up an authenticator app: a QR picture and the same secret as text. stepUp finishes it. */
export async function enrollTotp(): Promise<{ id: string; qr: string; secret: string }> {
  const body = { factor_type: 'totp', friendly_name: `FlowWeb ${new Date().toISOString()}` };
  const res = await auth('/factors', body, { token: await bearer() });
  if (!res.ok) throw await failure(res);
  const j = (await res.json()) as { id: string; totp?: { qr_code?: string; secret?: string } };
  return { id: j.id, qr: j.totp?.qr_code ?? '', secret: j.totp?.secret ?? '' };
}
/** Verifies one code from the authenticator app. Wrong or old codes throw SAY.code. */
export async function stepUp(factorId: string, code: string): Promise<void> {
  const token = await bearer();
  const at = `/factors/${encodeURIComponent(factorId)}`;
  const ch = await auth(`${at}/challenge`, {}, { token });
  if (!ch.ok) throw await failure(ch);
  const { id } = (await ch.json()) as { id: string };
  const res = await auth(`${at}/verify`, { challenge_id: id, code: code.replace(/\s+/g, '') }, { token });
  if (res.status === 429) throw new Error(SAY.slow);
  if (!res.ok || !keep((await res.json()) as TokenAnswer)) throw new Error(SAY.code);
}

export function signedInEmail(): string | null {
  return memory?.email ?? null;
}

/** The login's own id, for "Leave this business". */
export function signedInUserId(): string | null {
  return memory ? (claims(memory.access_token).sub ?? null) : null;
}

// Which business the screens are about, when a login belongs to more than one (FW-C-088). Sent to the
// hosted /v1 as x-fw-account; with none chosen the server uses the login's first business.
const CHOSEN = 'fw.hosted.account';
let chosen: string | null = null;
try {
  chosen = HOSTED ? localStorage.getItem(CHOSEN) : null;
} catch {
  /* storage blocked */
}
export function chosenAccount(): string | null {
  return chosen;
}
// The console is mounted once for every page, so it is told when the business changes rather than
// noticing on some later render (Aikido 1579651772): its conversation switches with the business.
const accountListeners = new Set<() => void>();
export function onAccountChange(fn: () => void): () => void {
  accountListeners.add(fn);
  return () => accountListeners.delete(fn);
}
export function chooseAccount(id: string | null): void {
  const changed = chosen !== id;
  chosen = id;
  try {
    if (id) localStorage.setItem(CHOSEN, id);
    else localStorage.removeItem(CHOSEN);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
  if (changed) for (const fn of accountListeners) fn();
}

/** Forgets the session here and ends it at Supabase. */
export async function signOut(): Promise<void> {
  const s = memory;
  save(null); // and with it what this tab kept for the login
  if (s) {
    await fetch(`${URL_}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${s.access_token}` },
    }).catch(() => undefined);
  }
}
/** The older name; the shell still calls it. */
export const signOutHosted = signOut;

// The hosted /v1 account calls (row FW-C-083 serves them).

export interface AccountSummary {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'helper' | 'viewer';
  flows: string[] | null;
}

export async function v1<T>(method: string, path: string, body?: unknown, account = chosen): Promise<T> {
  const token = await accessToken();
  if (!token) throw new Error(SAY.signedOut);
  const res = await fetch(`/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(account ? { 'x-fw-account': account } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const j = (await res.json().catch(() => ({}))) as { data?: T; error?: { message?: string } };
  if (!res.ok) throw new Error(res.status === 401 ? SAY.signedOut : (j.error?.message ?? SAY.failed));
  return (res.status === 204 ? undefined : j.data) as T;
}

/** The businesses this login belongs to, with its role in each. A new login has none. */
export const listAccounts = () => v1<AccountSummary[]>('GET', '/accounts', undefined, null);
/** Makes a business with this login as its owner. */
export const createAccount = (name: string) =>
  v1<{ id: string; name: string }>('POST', '/accounts', { name });
/** Joins the business (or flow) an invite link names. */
export const acceptInvite = (token: string) =>
  v1<{ account_id: string }>('POST', `/invites/${encodeURIComponent(token)}/accept`);

export type Role = AccountSummary['role'];
export interface Member {
  user_id: string;
  email: string | null;
  role: Role;
  flows: string[] | null;
}
export interface Invite {
  id: string;
  email: string | null;
  role: Role;
  flows: string[] | null;
  expires_at: string;
}
const acc = (id: string) => `/accounts/${encodeURIComponent(id)}`;
/** Who is in a business, and its open invites (owners and admins only see invites). */
export const listMembers = (account: string) =>
  v1<{ members: Member[]; invites: Invite[] }>('GET', `${acc(account)}/members`, undefined, account);
/** A /join/<token> link for one email, or for anyone holding it when email is null. */
export const makeInvite = (
  account: string,
  invite: { role: Role; email: string | null; flows: string[] | null },
) => v1<{ url: string }>('POST', `${acc(account)}/invites`, invite, account);
export const cancelInvite = (account: string, id: string) =>
  v1<void>('DELETE', `${acc(account)}/invites/${encodeURIComponent(id)}`, undefined, account);
export const setMemberRole = (account: string, user: string, role: Role, flows: string[] | null) =>
  v1<void>('PATCH', `${acc(account)}/members/${encodeURIComponent(user)}`, { role, flows }, account);
/** Removes someone; with the login's own id, leaves the business. */
export const removeMember = (account: string, user: string) =>
  v1<void>('DELETE', `${acc(account)}/members/${encodeURIComponent(user)}`, undefined, account);

// The Frequency link (FW-C-111 serves /v1/plugin; FW-C-120 shows it in Settings). The secret comes back only
// from making or rotating a link, and only once.

export interface FrequencyLink {
  id: string;
  account_id: string;
  space_id: string;
  house: boolean;
  status: 'active' | 'paused' | 'revoked';
  created_at: string;
  rotated_at: string | null;
  last_event_at: string | null;
}
/** The links this login can see, one per business at most. */
export const listFrequencyLinks = () => v1<FrequencyLink[]>('GET', '/plugin/links', undefined, null);
/** Links a business to a Frequency Space. Owners and admins only. */
export const createFrequencyLink = (account: string, space_id: string, house: boolean) =>
  v1<{ id: string; space_id: string; secret: string }>(
    'POST',
    '/plugin/links',
    { account, space_id, house },
    account,
  );
/** A new secret; the old one stops working at once. */
export const rotateFrequencyLink = (id: string) =>
  v1<{ id: string; secret: string }>(
    'POST',
    `/plugin/links/${encodeURIComponent(id)}/rotate`,
    undefined,
    null,
  );
export const setFrequencyLinkStatus = (id: string, status: FrequencyLink['status']) =>
  v1<{ id: string; status: string }>('PATCH', `/plugin/links/${encodeURIComponent(id)}`, { status }, null);

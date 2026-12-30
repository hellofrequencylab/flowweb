// Redaction before write. Every shape refused by the trg_events_no_secret_shapes trigger in
// schema.core.sql has a pattern here that removes it, so a redacted payload never trips the
// trigger. The trigger stays as the tripwire for anything that bypasses this module.

export const REDACTED = '[REDACTED]';

/** Key added to a payload that had something redacted: the JSON Pointer of every redacted value. */
export const REDACTION_KEY = '_redacted';

// Each pattern covers (at least) the matching GLOB of the trigger.
export const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]*/g, // GLOB '*sk-ant-*'
  /sk-proj-[A-Za-z0-9_-]*/g, // GLOB '*sk-proj-*'
  /ghp_[A-Za-z0-9]+/g, // GLOB '*ghp_[A-Za-z0-9]*'
  // Aikido 1579651682: the other GitHub token kinds (OAuth, user-to-server, server-to-server,
  // refresh), AWS temporary keys and the other Slack token kinds, which the adapters already redact.
  // The trigger has no GLOB for these yet (schema.core.sql is Tier 0), so this is the only stop.
  /gh[ousr]_[A-Za-z0-9]{20,}/g,
  /ASIA[0-9A-Z]{16}/g,
  /xox[as]-[A-Za-z0-9-]{8,}/g,
  /github_pat_[A-Za-z0-9_]*/g, // GLOB '*github_pat_*'
  /AKIA[0-9A-Z]{4,}/g, // GLOB '*AKIA[0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z]*'
  /xox[bp]-[A-Za-z0-9-]*/g, // GLOB '*xox[bp]-*'
  // GLOB '*BEGIN *PRIVATE KEY*' is redactPem below: a regex for it was slow on text with many "BEGIN ".
];

/** End of the first "-----END <anything but a dash>PRIVATE KEY-----" at or after from, else -1. */
function pemEnd(s: string, from: number): number {
  for (let e = s.indexOf('-----END ', from); e >= 0; e = s.indexOf('-----END ', e + 1)) {
    const dash = s.indexOf('-', e + 9);
    if (dash - 11 >= e + 9 && s.slice(dash - 11, dash) === 'PRIVATE KEY' && s.startsWith('-----', dash))
      return dash + 5;
  }
  return -1;
}

/**
 * GLOB '*BEGIN *PRIVATE KEY*': a whole PEM block when it is closed, else from BEGIN to the end of the
 * string. Typed keys ("BEGIN RSA PRIVATE KEY") and the bare PKCS#8 header ("BEGIN PRIVATE KEY"). Same
 * spans as /(?:-----)?BEGIN [\s\S]*?PRIVATE KEY(?:[\s\S]*?-----END [^-]*PRIVATE KEY-----|[\s\S]*$)/g, in
 * one pass.
 */
export function redactPem(s: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const begin = s.indexOf('BEGIN ', pos);
    if (begin < 0) break;
    const key = s.indexOf('PRIVATE KEY', begin + 6);
    if (key < 0) break;
    const start = begin - 5 >= pos && s.startsWith('-----', begin - 5) ? begin - 5 : begin;
    const end = pemEnd(s, key + 11);
    out += s.slice(pos, start) + REDACTED;
    pos = end < 0 ? s.length : end;
    if (end < 0) break;
  }
  return out + s.slice(pos);
}

/** True when text still contains something the trigger would refuse (same GLOBs, as regexes), or one of the shapes it does not know yet. */
export function hasSecretShape(text: string): boolean {
  return (
    /sk-ant-|sk-proj-|ghp_[A-Za-z0-9]|gh[ousr]_[A-Za-z0-9]{20}|github_pat_|AKIA[0-9A-Z]{4}|ASIA[0-9A-Z]{16}|xox[bpas]-/.test(
      text,
    ) || hasPemShape(text)
  );
}

function hasPemShape(text: string): boolean {
  const begin = text.indexOf('BEGIN ');
  return begin >= 0 && text.indexOf('PRIVATE KEY', begin + 6) >= 0;
}

function redactString(s: string): string {
  let out = s;
  for (const re of SECRET_PATTERNS) out = out.replace(re, REDACTED);
  return redactPem(out);
}

const escapePointer = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');

export interface RedactionResult<T> {
  value: T;
  /** JSON Pointers (into the original value) of every string or key that was changed. */
  paths: string[];
}

/** Recursively replaces secret-shaped substrings in strings and object keys. Returns a new value. */
export function redactSecrets<T>(value: T): RedactionResult<T> {
  const paths: string[] = [];
  const walk = (v: unknown, path: string): unknown => {
    if (typeof v === 'string') {
      const r = redactString(v);
      if (r !== v) paths.push(path);
      return r;
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}/${i}`));
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const child = `${path}/${escapePointer(k)}`;
        let rk = redactString(k);
        if (rk !== k) {
          paths.push(child);
          let n = 2;
          while (rk in out) rk = `${redactString(k)}#${n++}`;
        }
        out[rk] = walk(x, child);
      }
      return out;
    }
    return v;
  };
  return { value: walk(value, '') as T, paths };
}

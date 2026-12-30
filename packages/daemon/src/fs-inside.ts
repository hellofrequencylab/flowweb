import { isAbsolute, relative, resolve } from 'node:path';

/**
 * The path of `parts` under `base`, refused when it would land outside `base` (Aikido file-read
 * findings, 2026-12-30). Every daemon file read or write names a fixed file in a folder the daemon
 * owns, and the live-edits catcher writes paths a remote site handed it, so the containment is checked
 * at the call rather than trusted. Lexical: the file need not exist yet.
 */
export function inside(base: string, ...parts: string[]): string {
  const root = resolve(base);
  const target = resolve(root, ...parts);
  const rel = relative(root, target);
  if (rel === '' || rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new Error(`path leaves its folder: ${target}`);
  }
  return target;
}

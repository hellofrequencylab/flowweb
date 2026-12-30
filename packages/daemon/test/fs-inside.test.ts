import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inside } from '../src/fs-inside.ts';

describe('inside', () => {
  const base = resolve('/tmp/fw-home');
  it('joins a plain name under its folder', () => {
    expect(inside(base, 'local-ai.json')).toBe(join(base, 'local-ai.json'));
    expect(inside(base, 'site/a/b.html')).toBe(join(base, 'site/a/b.html'));
  });
  it('refuses a path that climbs out, is the folder itself, or is absolute elsewhere', () => {
    expect(() => inside(base, '../x.json')).toThrow(/leaves its folder/);
    expect(() => inside(base, 'a/../../x.json')).toThrow(/leaves its folder/);
    expect(() => inside(base, '/etc/passwd')).toThrow(/leaves its folder/);
    expect(() => inside(base, '')).toThrow(/leaves its folder/);
  });
  it('allows a name that merely starts with two dots', () => {
    expect(inside(base, '..notes.json')).toBe(join(base, '..notes.json'));
  });
});

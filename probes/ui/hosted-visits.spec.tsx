// The checks for FW-C-282; run by probes/ui/hosted-visits.mjs (not on its own). Tier 0.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LegalPage } from '../../packages/web/src/legal/Legal';
import { startVisits, visitUrl, VISITS_SCRIPT } from '../../packages/web/src/hosted/visits';

afterEach(() => {
  cleanup();
  for (const s of document.querySelectorAll('script')) s.remove();
  const w = window as unknown as Record<string, unknown>;
  delete w.va;
  delete w.vaq;
});

const scripts = () => [...document.querySelectorAll('script')].map((s) => s.getAttribute('src'));

describe('flowweb.app visit counts', () => {
  it('loads the counting script from the site itself, once, on the hosted site', () => {
    expect(startVisits(document, true)).toBe(true);
    expect(startVisits(document, true)).toBe(false);
    expect(scripts()).toEqual([VISITS_SCRIPT]);
    expect(VISITS_SCRIPT.startsWith('/')).toBe(true);
  });

  it('never loads it in the local UI', () => {
    expect(startVisits(document, false)).toBe(false);
    expect(scripts()).toEqual([]);
  });

  it('cuts query strings and token-carrying paths from every counted view', () => {
    startVisits(document, true);
    const q = (window as unknown as { vaq?: unknown[][] }).vaq ?? [];
    const hook = q.find((a) => a[0] === 'beforeSend')?.[1] as ((e: { type: string; url: string }) => { url: string }) | undefined;
    expect(typeof hook).toBe('function');
    expect(hook!({ type: 'pageview', url: 'https://flowweb.app/flows?x=1#y' }).url).toBe('https://flowweb.app/flows');
    expect(hook!({ type: 'pageview', url: 'https://flowweb.app/invite/abc123secret' }).url).toBe('https://flowweb.app/invite/');
    expect(visitUrl('https://flowweb.app/auth/callback?code=zzz')).toBe('https://flowweb.app/auth/');
    expect(visitUrl('https://flowweb.app/c/tok/more')).toBe('https://flowweb.app/c/');
  });

  it('the privacy page says what is counted', () => {
    render(<LegalPage page="privacy" />);
    const t = document.body.textContent ?? '';
    expect(t).toMatch(/Vercel Web Analytics/);
    expect(t).toMatch(/no cookies/);
  });
});

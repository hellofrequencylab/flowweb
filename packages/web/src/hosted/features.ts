// FW-C-245: what the business on screen gets. /session says it; 'site' means the site workspace only
// (its site, its people, its machine), and the nav and the routes show nothing else. The server and the
// database refuse the rest whatever the screens do. Until /session answers, and on local fwd, it is 'full'.
import { useSyncExternalStore } from 'react';
import { HOSTED } from './auth';

let features: 'full' | 'site' = 'full';
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Keeps what /session said about the business. Anything but 'site' is 'full'. */
export function setFeatures(f: string | null | undefined): void {
  const next = HOSTED && f === 'site' ? 'site' : 'full';
  if (next === features) return;
  features = next;
  for (const l of listeners) l();
}
export const siteOnly = (): boolean => features === 'site';
/** The same, for a component that must redraw when the business on screen changes. */
export const useSiteOnly = (): boolean => useSyncExternalStore(subscribe, siteOnly);

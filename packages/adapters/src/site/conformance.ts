// FW-C-173: what every site platform adapter must do, checked against a platform the suite may change
// (a fake, a stub of the vendor's tool, or a throwaway test store; never a client's real site).
// Plain async code with no test-runner dependency, so a probe or a doctor command can run it too.
import { siteContentHash } from './guard.ts';
import type { SitePlatform } from './types.ts';

export interface ConformanceResult {
  check: string;
  ok: boolean;
  detail: string;
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);
const sameBytes = (a: Uint8Array, b: Uint8Array | undefined) =>
  !!b && a.length === b.length && a.every((x, i) => x === b[i]);

export async function runSiteConformance(platform: SitePlatform): Promise<ConformanceResult[]> {
  const out: ConformanceResult[] = [];
  const rec = (check: string, ok: boolean, detail = '') => out.push({ check, ok, detail });
  const attempt = async (check: string, body: () => Promise<void>) => {
    try {
      await body();
    } catch (e) {
      rec(check, false, `threw: ${(e as Error).message}`);
    }
  };

  let live = (await platform.listCopies()).filter((c) => c.role === 'live');
  rec('exactly one live copy', live.length === 1, `${live.length} live`);
  if (live.length !== 1) return out;
  const liveId = live[0]!.id;
  const liveBefore = siteContentHash(await platform.readFiles(liveId));
  const countBefore = (await platform.listCopies()).length;

  let copyId = '';
  await attempt('a new copy starts as an exact duplicate', async () => {
    const copy = await platform.createCopy('FlowWeb conformance', liveId);
    copyId = copy.id;
    const same = siteContentHash(await platform.readFiles(copy.id)) === liveBefore;
    rec('a new copy starts as an exact duplicate', copy.role === 'copy' && same, `role ${copy.role}`);
  });
  if (!copyId) return out;

  await attempt('a write changes only the named file, on that copy only', async () => {
    const before = await platform.readFiles(copyId);
    const marker = `conformance ${Date.now()}`;
    await platform.writeFiles(copyId, new Map([['flowweb-conformance.txt', enc(marker)]]));
    const after = await platform.readFiles(copyId);
    const othersSame = [...before].every(([p, v]) => sameBytes(v, after.get(p)));
    const liveSame = siteContentHash(await platform.readFiles(liveId)) === liveBefore;
    rec(
      'a write changes only the named file, on that copy only',
      dec(after.get('flowweb-conformance.txt')) === marker && othersSame && liveSame,
      liveSame ? '' : 'the live copy changed',
    );
  });

  await attempt('publishing keeps the old live copy', async () => {
    await platform.publish(copyId);
    const list = await platform.listCopies();
    live = list.filter((c) => c.role === 'live');
    const oldKept = list.some((c) => c.id === liveId && c.role === 'copy');
    rec(
      'publishing keeps the old live copy',
      live.length === 1 && live[0]!.id === copyId && oldKept && list.length >= countBefore + 1,
      `${list.length} copies, live ${live[0]?.id}`,
    );
    await platform.publish(liveId); // put the original back
  });

  return out;
}

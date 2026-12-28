// FW-C-255: the Owner's daily security view. fwd reads Aikido with the read-only key behind
// crd_aikido and answers the counts; it never writes to Aikido. No key, no call.
import { AIKIDO_HANDLE, type AikidoSummary, readAikidoFindings } from '@fw/adapters';
import { CredentialError, resolveCredential } from '../creds/index.ts';

/** 404: no key here. 502: Aikido refused or did not answer. The message never holds the secret. */
export class FindingsError extends Error {
  readonly status: 404 | 502;
  constructor(status: 404 | 502, message: string) {
    super(message);
    this.status = status;
  }
}

export async function securityFindings(o: {
  fwHome: string;
  env?: Record<string, string | undefined>;
  now?: () => Date;
}): Promise<AikidoSummary> {
  let key: string;
  try {
    key = resolveCredential(AIKIDO_HANDLE, { home: o.fwHome });
  } catch (e) {
    if (e instanceof CredentialError) throw new FindingsError(404, `Aikido is not set up here: ${e.message}`);
    throw e;
  }
  try {
    return await readAikidoFindings({ key, baseUrl: o.env?.FW_AIKIDO_URL || undefined, now: o.now });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new FindingsError(502, msg.split(key).join('[key]'));
  }
}

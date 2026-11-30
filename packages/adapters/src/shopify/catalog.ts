// FW-C-184: reads a Shopify store's products and prices for the daily record (../site/catalog.ts).
// The Shopify CLI used for themes (site.ts) cannot read products, so this talks to the store's Admin
// API. It can only read, and it is built so that stays true even with a token that could do more:
//   - it sends two fixed queries and nothing else; there is no way to pass it other text;
//   - before reading, it asks the store what the token may do and refuses a token that can change
//     anything (any write_ scope). Make a custom app with read_products only;
//   - every request goes to this store's own address, and a redirect is an error, so the token is
//     never sent anywhere else. The token travels only in a header and is scrubbed from error text;
//   - any failed or incomplete page fails the whole reading, so a half catalog is never returned.
import type { Catalog, CatalogProduct, CatalogReader } from '../site/catalog.ts';
import { SiteError } from '../site/types.ts';

export const SHOPIFY_ADMIN_API_VERSION = '2026-10';
export const SHOPIFY_TOKEN_HEADER = 'X-Shopify-Access-Token';

export const SHOPIFY_SCOPES_QUERY =
  'query FlowWebScopes { currentAppInstallation { accessScopes { handle } } shop { currencyCode } }';
export const SHOPIFY_CATALOG_QUERY = `query FlowWebCatalog($after: String) {
  productVariants(first: 100, after: $after, sortKey: ID) {
    pageInfo { hasNextPage endCursor }
    nodes { id title sku price compareAtPrice product { id title status } }
  }
}`;

export type ShopifyFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; redirect: 'error' },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface ShopifyCatalogOptions {
  /** The store, e.g. example.myshopify.com. */
  store: string;
  /** An Admin API access token that can only read, already resolved from its credential handle. */
  token: string;
  apiVersion?: string;
  fetch?: ShopifyFetch;
  sleep?: (ms: number) => Promise<void>;
  /** Stops a store that never finishes paging. Default 2000 pages (200,000 variants). */
  maxPages?: number;
}

const STORE_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const VERSION_RE = /^\d{4}-\d{2}$/;

interface Throttle {
  currentlyAvailable: number;
  restoreRate: number;
}
interface Reply {
  data?: Record<string, unknown> | null;
  errors?: { message?: string }[];
  extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: Throttle } };
}
interface VariantNode {
  id: string;
  title: string;
  sku: string | null;
  price: string;
  compareAtPrice: string | null;
  product: { id: string; title: string; status: string };
}

export function createShopifyCatalog(o: ShopifyCatalogOptions): CatalogReader {
  const fail = (m: string) => new SiteError('SITE_PLATFORM', m);
  if (!STORE_RE.test(o.store)) throw fail(`"${o.store}" is not a store address like example.myshopify.com`);
  if (!o.token) throw fail('no Admin API token was given');
  const version = o.apiVersion ?? SHOPIFY_ADMIN_API_VERSION;
  if (!VERSION_RE.test(version)) throw fail(`"${version}" is not an API version like 2026-10`);
  const url = `https://${o.store}/admin/api/${version}/graphql.json`;
  const doFetch: ShopifyFetch = o.fetch ?? ((u, init) => fetch(u, init));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const scrub = (s: string) => s.split(o.token).join('[REDACTED:credential]');

  const ask = async (query: string, variables: Record<string, unknown>): Promise<Reply> => {
    let status: number;
    let text: string;
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SHOPIFY_TOKEN_HEADER]: o.token },
        body: JSON.stringify({ query, variables }),
        redirect: 'error',
      });
      status = res.status;
      text = await res.text();
    } catch (e) {
      throw fail(`could not reach ${o.store}: ${scrub((e as Error).message)}`);
    }
    if (status !== 200) throw fail(`${o.store} answered ${status}: ${scrub(text).slice(0, 300)}`);
    let reply: Reply;
    try {
      reply = JSON.parse(text) as Reply;
    } catch {
      throw fail(`${o.store} did not answer with JSON`);
    }
    if (reply.errors?.length)
      throw fail(
        `${o.store} refused the read: ${scrub(reply.errors.map((e) => e.message).join('; ')).slice(0, 300)}`,
      );
    if (!reply.data) throw fail(`${o.store} answered with no data`);
    return reply;
  };

  return {
    name: `Shopify (${o.store})`,
    async readCatalog(): Promise<Catalog> {
      const first = (await ask(SHOPIFY_SCOPES_QUERY, {})).data as {
        currentAppInstallation?: { accessScopes?: { handle: string }[] };
        shop?: { currencyCode?: string };
      };
      const scopes = first.currentAppInstallation?.accessScopes;
      if (!Array.isArray(scopes)) throw fail(`${o.store} did not say what this token may do`);
      const writes = scopes.map((s) => s.handle).filter((h) => h.startsWith('write_'));
      if (writes.length)
        throw fail(
          `refused: this token can change the store (${writes.join(', ')}). Use one that can only read products`,
        );

      const products = new Map<string, CatalogProduct>();
      let after: string | null = null;
      for (let page = 0; ; page++) {
        if (page >= (o.maxPages ?? 2000))
          throw fail(`${o.store} kept paging past ${page} pages; nothing kept`);
        const reply = await ask(SHOPIFY_CATALOG_QUERY, { after });
        const conn = reply.data!.productVariants as
          | { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: VariantNode[] }
          | undefined;
        if (!conn?.pageInfo || !Array.isArray(conn.nodes))
          throw fail(`${o.store} sent a page with no variants list`);
        for (const v of conn.nodes) {
          if (!v?.id || !v.product?.id) throw fail(`${o.store} sent a variant with no id`);
          let p = products.get(v.product.id);
          if (!p) {
            p = {
              id: v.product.id,
              title: v.product.title,
              status: String(v.product.status).toLowerCase(),
              variants: [],
            };
            products.set(p.id, p);
          }
          p.variants.push({
            id: v.id,
            title: v.title,
            sku: v.sku || null,
            price: String(v.price),
            compare_at_price:
              v.compareAtPrice === null || v.compareAtPrice === undefined ? null : String(v.compareAtPrice),
          });
        }
        if (!conn.pageInfo.hasNextPage) break;
        const next = conn.pageInfo.endCursor;
        if (!next || next === after)
          throw fail(`${o.store} said there is more but gave no new place to continue`);
        after = next;
        // Stay inside the store's rate limit: wait until the next page's cost has been restored.
        const cost = reply.extensions?.cost;
        const t = cost?.throttleStatus;
        const need = cost?.requestedQueryCost ?? 0;
        if (t && t.restoreRate > 0 && t.currentlyAvailable < need)
          await sleep(Math.ceil(((need - t.currentlyAvailable) / t.restoreRate) * 1000));
      }
      return { currency: first.shop?.currencyCode ?? null, products: [...products.values()] };
    },
  };
}

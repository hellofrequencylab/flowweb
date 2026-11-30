import { describe, expect, test } from 'vitest';
import { createShopifyCatalog, type ShopifyFetch } from '../src/index.ts';

const STORE = 'unit-store.myshopify.com';

describe('createShopifyCatalog', () => {
  const page = (nodes: unknown[], more: boolean, cursor: string | null, cost?: object) => ({
    data: { productVariants: { pageInfo: { hasNextPage: more, endCursor: cursor }, nodes } },
    ...(cost ? { extensions: { cost } } : {}),
  });
  const node = (n: number) => ({
    id: `v${n}`,
    title: 'T',
    sku: '',
    price: '1.00',
    compareAtPrice: null,
    product: { id: 'p1', title: 'P', status: 'ACTIVE' },
  });
  const scopes = {
    data: { currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] }, shop: {} },
  };
  const serve = (...replies: unknown[]): ShopifyFetch => {
    let i = 0;
    return async () => ({ status: 200, text: async () => JSON.stringify(replies[i++]) });
  };

  test('refuses a bad store address, an empty token and a bad API version', () => {
    expect(() => createShopifyCatalog({ store: 'example.com', token: 't' })).toThrow(/myshopify/);
    expect(() => createShopifyCatalog({ store: STORE, token: '' })).toThrow(/token/);
    expect(() => createShopifyCatalog({ store: STORE, token: 't', apiVersion: '../x' })).toThrow(/version/);
  });

  test('waits for the rate limit to restore before the next page', async () => {
    const waits: number[] = [];
    const cost = { requestedQueryCost: 200, throttleStatus: { currentlyAvailable: 50, restoreRate: 100 } };
    const catalog = await createShopifyCatalog({
      store: STORE,
      token: 't',
      fetch: serve(scopes, page([node(1)], true, 'c1', cost), page([node(2)], false, null)),
      sleep: async (ms) => void waits.push(ms),
    }).readCatalog();
    expect(waits).toEqual([1500]);
    expect(catalog).toEqual({
      currency: null,
      products: [
        {
          id: 'p1',
          title: 'P',
          status: 'active',
          variants: [
            { id: 'v1', title: 'T', sku: null, price: '1.00', compare_at_price: null },
            { id: 'v2', title: 'T', sku: null, price: '1.00', compare_at_price: null },
          ],
        },
      ],
    });
  });

  test('a store that repeats its cursor, or errors, fails the reading without the token', async () => {
    const stuck = createShopifyCatalog({
      store: STORE,
      token: 't',
      fetch: serve(scopes, page([node(1)], true, 'c1'), page([node(2)], true, 'c1')),
    });
    await expect(stuck.readCatalog()).rejects.toThrow(/no new place to continue/);
    const refused = createShopifyCatalog({
      store: STORE,
      token: 'secret-token',
      fetch: serve({ errors: [{ message: 'access denied for secret-token' }] }),
    });
    const err = await refused.readCatalog().catch((e: Error) => e);
    expect((err as Error).message).toMatch(/refused the read/);
    expect((err as Error).message).not.toContain('secret-token');
  });
});

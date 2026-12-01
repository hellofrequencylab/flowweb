import { describe, expect, test } from 'vitest';
import { type Catalog, catalogHash, describeCatalogChange, diffCatalog } from '../src/index.ts';

const v = (id: string, price: string, extra: object = {}) => ({
  id,
  title: `Option ${id}`,
  sku: null,
  price,
  compare_at_price: null,
  ...extra,
});
const cat = (...products: Catalog['products']): Catalog => ({ currency: 'USD', products });

describe('catalog diff', () => {
  test('order does not matter to the hash or the diff', () => {
    const a = cat(
      { id: 'p1', title: 'A', status: 'active', variants: [v('1', '1.00'), v('2', '2.00')] },
      { id: 'p2', title: 'B', status: 'active', variants: [v('3', '3.00')] },
    );
    const b = cat(
      { id: 'p2', title: 'B', status: 'active', variants: [v('3', '3.00')] },
      { id: 'p1', title: 'A', status: 'active', variants: [v('2', '2.00'), v('1', '1.00')] },
    );
    expect(catalogHash(a)).toBe(catalogHash(b));
    expect(diffCatalog(a, b)).toEqual([]);
  });

  test('variants added and removed, renames, SKU and compare-at changes are each named', () => {
    const before = cat({
      id: 'p1',
      title: 'A',
      status: 'active',
      variants: [v('1', '1.00'), v('2', '2.00')],
    });
    const after = cat({
      id: 'p1',
      title: 'A2',
      status: 'active',
      variants: [v('1', '1.00', { sku: 'X', compare_at_price: '4.00' }), v('3', '3.00')],
    });
    const lines = diffCatalog(before, after).map((c) => describeCatalogChange(c, 'USD'));
    expect(lines).toEqual([
      'Name of "A2" changed from A to A2',
      'SKU of "A2" (Option 1) changed from none to X',
      'Compare-at price of "A2" (Option 1) changed from none to 4.00 USD',
      'Option "A2" (Option 3) was added at 3.00 USD',
      'Option "A2" (Option 2) was removed at 2.00 USD',
    ]);
    expect(describeCatalogChange({ kind: 'removed', product_id: 'p9', product: 'Z' })).toBe(
      'Product "Z" was removed',
    );
  });
});

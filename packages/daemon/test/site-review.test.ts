import { describe, expect, it } from 'vitest';
import { cleanReview, reviewerFor } from '../src/flows/site-review.ts';

describe('FW-C-278 second review', () => {
  it('asks the vendor that did not build the change', () => {
    expect(reviewerFor('claude', null)).toBe('codex');
    expect(reviewerFor('codex', undefined)).toBe('claude');
    expect(reviewerFor('fake', null)).toBe('fake');
    expect(reviewerFor(undefined, null)).toBeNull();
    expect(reviewerFor('claude', 'codex')).toBe('codex');
  });

  it('keeps only a usable review', () => {
    expect(cleanReview({ verdict: 'concur', summary: 'Looks right.', concerns: [] })).toEqual({
      verdict: 'concur',
      summary: 'Looks right.',
      concerns: [],
    });
    expect(cleanReview({ verdict: 'object', summary: 'No.', concerns: [] })).toBeNull();
    expect(cleanReview({ verdict: 'merge', summary: 'x' })).toBeNull();
    expect(cleanReview({ verdict: 'concur', summary: '' })).toBeNull();
    const many = cleanReview({
      verdict: 'object',
      summary: 's',
      concerns: Array.from({ length: 12 }, (_, i) => `c${i}`),
    });
    expect(many?.concerns).toHaveLength(8);
  });
});

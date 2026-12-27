import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appendFeedbackPage } from './feedback.js';

const row = (id: string, no: number, yes = 0) => ({ id, title: `Article ${id}`, yes, no });

describe('appendFeedbackPage (#88)', () => {
  it('appends the next page and takes its cursor', () => {
    const merged = appendFeedbackPage({ items: [row('a', 5), row('b', 3)], nextCursor: 'one' }, { items: [row('c', 1)], nextCursor: null });
    assert.deepEqual(merged, { items: [row('a', 5), row('b', 3), row('c', 1)], nextCursor: null });
  });

  it('keeps only the newer row of an article that comes again after its counts changed', () => {
    const merged = appendFeedbackPage({ items: [row('a', 5), row('b', 3)], nextCursor: 'one' }, { items: [row('a', 2), row('c', 1)], nextCursor: 'two' });
    assert.deepEqual(merged.items, [row('b', 3), row('a', 2), row('c', 1)]);
    assert.equal(new Set(merged.items.map((item) => item.id)).size, merged.items.length);
    assert.equal(merged.nextCursor, 'two');
  });
});

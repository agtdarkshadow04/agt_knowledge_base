import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { imageInsertErrors } from './imageInsert.js';

describe('imageInsertErrors', () => {
  const maxBytes = 1000;

  it('accepts a file within the limit with alt text', () => {
    assert.deepEqual(imageInsertErrors({ file: { size: 1000 }, altText: 'A portal', maxBytes, editing: false }), {});
  });

  it('requires a file and alt text for a new image', () => {
    assert.deepEqual(imageInsertErrors({ file: null, altText: '  ', maxBytes, editing: false }), { file: 'required', altText: 'required' });
    assert.deepEqual(imageInsertErrors({ file: { size: 0 }, altText: 'A portal', maxBytes, editing: false }), { file: 'required' });
  });

  it('refuses a file over the limit before uploading it', () => {
    assert.deepEqual(imageInsertErrors({ file: { size: 1001 }, altText: 'A portal', maxBytes, editing: false }), { file: 'too_large' });
  });

  it('checks only the alt text of an image already in the article', () => {
    assert.deepEqual(imageInsertErrors({ file: null, altText: 'A portal', maxBytes, editing: true }), {});
    assert.deepEqual(imageInsertErrors({ file: null, altText: '', maxBytes, editing: true }), { altText: 'required' });
  });
});

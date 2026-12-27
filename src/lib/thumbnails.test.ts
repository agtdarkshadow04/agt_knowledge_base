import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contentImages, THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH, thumbnailCrop, thumbnailId } from './thumbnails.js';

const a = '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71';
const b = '6f9d1c2a-5b3e-4d7f-8a91-2c4e6b8d0f13';

describe('article thumbnails (3.1.0)', () => {
  it('crops the centred 16:9 part of any image', () => {
    assert.equal(THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT, 16 / 9);
    assert.deepEqual(thumbnailCrop(1600, 900), { x: 0, y: 0, width: 1600, height: 900 });
    assert.deepEqual(thumbnailCrop(2000, 900), { x: 200, y: 0, width: 1600, height: 900 });
    assert.deepEqual(thumbnailCrop(800, 800), { x: 0, y: 175, width: 800, height: 450 });
    assert.deepEqual(thumbnailCrop(300, 1000), { x: 0, y: 415, width: 300, height: 169 });
    assert.deepEqual(thumbnailCrop(1, 1), { x: 0, y: 0, width: 1, height: 1 });
  });

  it('finds the uploaded images the Markdown shows, in order, each once, with their alt text', () => {
    const content = [
      `# Guide\n\n![Glyph chart](/api/images/${a.toUpperCase()})`,
      `![](/api/images/${b} "A title")`,
      `![Again](/api/images/${a})`,
      '![External](https://example.com/x.png) and [a link](/api/images/not-an-id) and ![bad](/api/images/00000000-0000-0000-0000-000000000000)',
      '![With \\] bracket](/api/images/' + 'nope' + ')',
    ].join('\n\n');
    assert.deepEqual(contentImages(content), [{ id: a, alt: 'Glyph chart' }, { id: b, alt: '' }]);
    assert.deepEqual(contentImages(`![A \\[note\\]](/api/images/${b})`), [{ id: b, alt: 'A [note]' }]);
    assert.deepEqual(contentImages('No images.'), []);
  });

  it('reads the upload ID of a thumbnail URL path', () => {
    assert.equal(thumbnailId(`/api/images/${a.toUpperCase()}`), a);
    for (const value of [null, '', `/api/images/${a}/x`, 'https://example.com/api/images/' + a, '/api/images/00000000-0000-0000-0000-000000000000']) {
      assert.equal(thumbnailId(value), null, String(value));
    }
  });
});

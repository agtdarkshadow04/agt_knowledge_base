import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectiveSort, searchParamsWith } from './articleSearch.js';

const params = (query: string) => new URLSearchParams(query);

describe('searchParamsWith (#82)', () => {
  it('sorts a new search by relevance unless the reader picked a sort', () => {
    assert.equal(searchParamsWith(params('tagId=x'), ' portal glyphs ').toString(), 'tagId=x&search=portal+glyphs&sort=relevance');
    assert.equal(searchParamsWith(params('sort=title'), 'portal').toString(), 'sort=title&search=portal');
  });

  it('keeps the sort while the search changes', () => {
    assert.equal(searchParamsWith(params('search=portal&sort=relevance'), 'glyphs').toString(), 'search=glyphs&sort=relevance');
    assert.equal(searchParamsWith(params('search=portal&sort=createdAt'), 'glyphs').toString(), 'search=glyphs&sort=createdAt');
  });

  it('drops relevance with the search, back to the previous sort', () => {
    assert.equal(searchParamsWith(params('search=portal&sort=relevance&direction=asc'), '  ').toString(), 'direction=asc');
    assert.equal(searchParamsWith(params('search=portal&sort=title'), '').toString(), 'sort=title');
  });

  it('starts again from the first page', () => {
    assert.equal(searchParamsWith(params('page=3'), 'portal').get('page'), null);
  });
});

describe('effectiveSort (#82)', () => {
  it('asks for relevance only with a search term', () => {
    assert.equal(effectiveSort('portal', 'relevance'), 'relevance');
    assert.equal(effectiveSort(' ', 'relevance'), 'modifiedAt');
    assert.equal(effectiveSort('', 'title'), 'title');
    assert.equal(effectiveSort('', null), 'modifiedAt');
    assert.equal(effectiveSort('', 'nonsense'), 'modifiedAt');
  });
});

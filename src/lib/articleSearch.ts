import type { ArticleSort } from './api.js';

/**
 * How searching changes the article list's sort (#82). A new search sorts by
 * relevance unless the reader has picked a sort; clearing the search drops
 * relevance again, which brings back the default order. The choice stays in
 * the address (FE-4).
 */
export function searchParamsWith(current: URLSearchParams, search: string): URLSearchParams {
  const next = new URLSearchParams(current);
  const term = search.trim();
  if (term) {
    next.set('search', term);
    if (!current.get('search') && !current.has('sort')) next.set('sort', 'relevance');
  } else {
    next.delete('search');
    if (next.get('sort') === 'relevance') next.delete('sort');
  }
  next.delete('page');
  return next;
}

/** The sort to ask for: relevance only with a search term (the server refuses it without one). */
export function effectiveSort(search: string, sort: string | null): ArticleSort {
  if (sort === 'relevance') return search.trim() ? 'relevance' : 'modifiedAt';
  return sort === 'createdAt' || sort === 'title' ? sort : 'modifiedAt';
}

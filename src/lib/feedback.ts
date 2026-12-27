import type { FeedbackList } from './api.js';

/**
 * #88: the Feedback list after **Load more**. The order follows live counts,
 * so an article already listed can come again on the next page, after members
 * changed their answers: its earlier row goes and the newer one stays, so no
 * article is listed twice with contradictory counts.
 */
export function appendFeedbackPage(current: FeedbackList, next: FeedbackList): FeedbackList {
  const again = new Set(next.items.map((item) => item.id));
  return { ...next, items: [...current.items.filter((item) => !again.has(item.id)), ...next.items] };
}

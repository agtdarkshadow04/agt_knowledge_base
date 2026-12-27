import { useEffect, useId, useState } from 'react';
import type { FeedbackList } from '../lib/api';
import { appendFeedbackPage } from '../lib/feedback';
import { listArticleFeedback } from '../lib/memberApi';
import { routeHref } from '../lib/routes';
import { useI18n } from './I18n';
import { Link } from './Navigation';

/**
 * #88: the Moderators' Feedback page (`?view=feedback`). The articles the
 * Moderator may read that members answered "Was this helpful?" for, with the
 * Yes and No counts, most No first, a page at a time (API-8). Who answered is
 * never shown; the server refuses everyone but Moderators (`403`).
 */
export function FeedbackPage() {
  const { t, number, error: describe } = useI18n();
  const titleId = useId();
  const [list, setList] = useState<FeedbackList | null>(null);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    listArticleFeedback('', controller.signal).then(setList).catch((cause) => {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(describe(cause));
      setLoadFailed(true);
    });
    return () => controller.abort();
  }, [describe]);

  async function loadMore() {
    const started = list;
    if (!started?.nextCursor) return;
    setLoadingMore(true);
    setError('');
    try {
      const next = await listArticleFeedback(started.nextCursor);
      setList((current) => (current === started ? appendFeedbackPage(started, next) : current));
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="page feedback-page">
      <section className="feedback-panel" aria-labelledby={titleId}>
        <header className="settings-header">
          <div>
            <p className="eyebrow">{t.feedback.eyebrow}</p>
            <h1 id={titleId}>{t.feedback.title}</h1>
          </div>
        </header>
        {error && <p className="error-note" role="alert">{error}</p>}
        <div className="settings-section">
          <p className="field-help">{t.feedback.help}</p>
          {!list ? (!loadFailed && <p className="field-help" role="status">{t.feedback.loading}</p>)
            : list.items.length === 0 ? <p className="field-help">{t.feedback.empty}</p>
              : (
                <table className="feedback-table">
                  <caption className="sr-only">{t.feedback.title}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t.feedback.article}</th>
                      <th scope="col" className="feedback-count">{t.feedback.yes}</th>
                      <th scope="col" className="feedback-count">{t.feedback.no}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.items.map((item) => (
                      <tr key={item.id}>
                        <th scope="row"><Link to={routeHref({ page: 'article', id: item.id })}>{item.title}</Link></th>
                        <td className="feedback-count">{number(item.yes)}</td>
                        <td className="feedback-count">{number(item.no)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          {list?.nextCursor && (
            <nav className="pagination" aria-label={t.feedback.title}>
              <button className="button button-secondary" type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? t.common.loading : t.feedback.loadMore}</button>
            </nav>
          )}
        </div>
      </section>
    </div>
  );
}

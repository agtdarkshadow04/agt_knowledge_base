import { useEffect, useId, useState } from 'react';
import type { VoteValue } from '../lib/api';
import { deleteArticleVote, getArticleVote, setArticleVote } from '../lib/memberApi';
import { useI18n } from './I18n';
import { ThumbsDownIcon, ThumbsUpIcon } from './Icons';

/**
 * #88: "Was this helpful?" at the end of an article, for members only (no
 * anonymous writes, §11). Yes and No are toggle buttons (`aria-pressed`):
 * pressing the chosen one again takes the answer back. The counts are only on
 * the Moderators' Feedback page; nothing here shows them.
 */
export function ArticleFeedback({ articleId }: { articleId: string }) {
  const { t, error: describe } = useI18n();
  const questionId = useId();
  const hintId = useId();
  const [value, setValue] = useState<VoteValue | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    getArticleVote(articleId, controller.signal)
      .then((vote) => { setValue(vote.value); setLoaded(true); })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setFailure(describe(cause));
      });
    return () => controller.abort();
  }, [articleId, describe]);

  async function answer(next: VoteValue) {
    // Repeat presses wait for the answer in flight; the buttons stay enabled, so focus stays on them (A11Y-2).
    if (busy) return;
    setBusy(true);
    setNotice('');
    setFailure('');
    try {
      if (value === next) {
        await deleteArticleVote(articleId);
        setValue(null);
        setNotice(t.feedback.removed);
      } else {
        setValue((await setArticleVote(articleId, next)).value);
        setNotice(t.feedback.thanks);
      }
    } catch (cause) {
      setFailure(describe(cause));
    } finally {
      setBusy(false);
    }
  }

  const choice = (option: VoteValue, label: string, icon: React.ReactNode) => (
    <button
      className="button button-secondary compact toggle-button"
      type="button"
      aria-pressed={value === option}
      aria-describedby={hintId}
      disabled={!loaded}
      aria-busy={busy || undefined}
      onClick={() => void answer(option)}
    >{icon}{label}</button>
  );

  return (
    <section className="article-feedback" aria-labelledby={questionId}>
      <h2 id={questionId} className="article-feedback-question">{t.feedback.question}</h2>
      <div className="article-feedback-choices">
        {choice('yes', t.feedback.yes, <ThumbsUpIcon />)}
        {choice('no', t.feedback.no, <ThumbsDownIcon />)}
      </div>
      <p id={hintId} className="field-help">{t.feedback.hint}</p>
      <div role="status" aria-live="polite">{notice && <p className="success-note">{notice}</p>}</div>
      {failure && <p className="error-note" role="alert">{failure}</p>}
    </section>
  );
}

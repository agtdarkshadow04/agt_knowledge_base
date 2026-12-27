-- Article feedback (#88): a member's "Was this helpful?" answer, one per
-- member and article, changeable and withdrawable. Deleting the article or
-- the member deletes their answers, so the counts never include anyone's who
-- no longer exists.
CREATE TABLE article_votes (
  article_id uuid NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES local_users (id) ON DELETE CASCADE,
  value text NOT NULL CHECK (value IN ('yes', 'no')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, user_id)
);

CREATE INDEX article_votes_user_idx ON article_votes (user_id);

-- Idea-thread comments for /log/<thread>/. DRAFT: written, NOT applied.
-- Apply once, on purpose, after Chris approves:
--   npx wrangler d1 migrations apply blackbarnlabs-notify --remote
--
-- What a visitor's comment stores: the thread, the name they typed, the comment, a time.
-- No email, no IP address, no user agent. New comments start as 'pending' and are
-- only shown publicly once Chris approves them.
CREATE TABLE IF NOT EXISTS log_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread     TEXT    NOT NULL CHECK (thread IN ('rosie', 'sentry-turret', 'mycelium', 'openbci', 'greenhouse-capsule')),
  parent_id  INTEGER REFERENCES log_comments (id) ON DELETE CASCADE,
  name       TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  body       TEXT    NOT NULL CHECK (length(body) BETWEEN 1 AND 1500),
  is_owner   INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_log_comments_thread ON log_comments (thread, status, created_at);
CREATE INDEX IF NOT EXISTS idx_log_comments_status ON log_comments (status, created_at);

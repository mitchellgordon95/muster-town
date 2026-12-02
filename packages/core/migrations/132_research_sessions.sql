-- UX research mode (grant gr_00h0bqmpiv step 1): an admin mints a one-use link for a friend (core research.ts). The link's
-- token is never stored, only its sha256. Opening it makes a guest user (no GitHub, town `visitor` only) and binds the link
-- to that browser; the friend then agrees (recording may start) or declines. One row per link, never deleted here.
CREATE TABLE research_sessions (
  id TEXT PRIMARY KEY,
  tokenHash TEXT NOT NULL UNIQUE,
  friendName TEXT NOT NULL,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  expiresAt TEXT NOT NULL,
  openedAt TEXT,
  userId TEXT,
  status TEXT NOT NULL DEFAULT 'invited',
  consentedAt TEXT,
  declinedAt TEXT,
  endedAt TEXT
);
CREATE INDEX research_sessions_user ON research_sessions (userId);

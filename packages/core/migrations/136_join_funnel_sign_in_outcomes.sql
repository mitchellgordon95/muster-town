-- The join funnel counts how each Sign in ends (grant gr_ns65hva100, findings dc_x4oaipkjxm): signInDone is a callback
-- that set a session (a new or a returning account), signInFailed a callback that did not. A failure's kind (denied, github,
-- state, exchange) is a join_funnel_sources row with step "signInFailed". Additive; counts only, no login, no IP.
ALTER TABLE join_funnel ADD COLUMN signInDone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE join_funnel ADD COLUMN signInFailed INTEGER NOT NULL DEFAULT 0;

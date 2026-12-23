-- Server errors (grant gr_v3vnp2goqj step 1): the browser-errors table also keeps the server's own error kinds (a 500, a
-- failed tick phase or background job, an unhandled rejection). `side` is browser or server; `site` is where on the server
-- it was caught (the route pattern of a 500, the runtime's label of a tick phase or job), null for a browser kind.
ALTER TABLE client_errors ADD COLUMN side TEXT NOT NULL DEFAULT 'browser';
ALTER TABLE client_errors ADD COLUMN site TEXT;
CREATE INDEX client_errors_side_first_seen ON client_errors (side, firstSeen);

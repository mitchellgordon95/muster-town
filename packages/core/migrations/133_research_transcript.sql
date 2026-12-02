-- UX research mode (grant gr_00h0bqmpiv step 2): the research session's transcript (core research-guide.ts). One row per line:
-- what the friend typed to the guide, the guide's answer, or a note (the guide could not answer). `at` is the server's clock,
-- so a line lines up with the session's recording; `screen` is what the friend had open when they asked. Admin-only to read.
CREATE TABLE research_transcript (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  researchId TEXT NOT NULL,
  at TEXT NOT NULL,
  speaker TEXT NOT NULL,
  text TEXT NOT NULL,
  screen TEXT
);
CREATE INDEX research_transcript_session ON research_transcript (researchId, id);

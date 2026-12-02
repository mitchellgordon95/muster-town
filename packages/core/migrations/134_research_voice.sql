-- UX research mode (grant gr_00h0bqmpiv step 3): a transcript line said aloud (core research-guide.ts). 1 = the friend spoke
-- it (the speech service or the browser wrote it down) or the guide said it aloud; 0 = typed. "Voice on" notes are 1 too.
ALTER TABLE research_transcript ADD COLUMN voice INTEGER NOT NULL DEFAULT 0;

-- The Planner's `plan` write side (1:1 mt_8vinx8akae): a goal proposal folded into a duplicate names the survivor.
-- Status gains "withdrawn" and "folded" (the column is plain TEXT, no constraint to change).
ALTER TABLE goal_proposals ADD COLUMN foldedInto TEXT;

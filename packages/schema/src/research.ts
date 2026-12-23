/**
 * The research guest's first session (grant gr_7u3lm88fqt step 1): three tasks shown in the research bar, and the two
 * closing questions asked when they press Stop. Shared by the server (core research-tasks.ts saves the ticks and the
 * answers to the session's transcript) and the web (research.tsx shows them), so both use the same words.
 */
export const FIRST_SESSION_TASKS = [
  "Find what this collective works on.",
  "Find what one grant built and what it cost.",
  "Find where you would fund it or ask to join.",
] as const;

export const CLOSING_QUESTIONS = [
  "What is this, in your own words?",
  "Would you use it or fund it? Why or why not?",
] as const;

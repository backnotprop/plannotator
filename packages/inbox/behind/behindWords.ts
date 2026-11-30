/**
 * Every word Fallen behind shows the person (design M1, `.ops/keep/janitor-dialog-3-20261130/NOTES.md`), in one place.
 * What the nudged agent reads is packages/shared/inbox/behind.ts (`behindReason`, `behindNudgeText`).
 */
export const BEHIND_WORDS = {
  pill: (n: number) => `${n === 1 ? 'thread' : 'threads'} fallen behind`,
  title: 'Fallen behind',
  how: 'How this decides',
  howYes: 'Nudges when',
  howNo: 'Never when',
  nudge: 'Nudge',
  nudged: 'Nudged',
  stuck: 'Nudged 3×',
  ended: 'Session ended',
  resume: (agent: string) => `Resume ${agent}`,
  starting: 'Starting',
  all: (n: number) => (n === 1 ? 'Nudge' : `Nudge all ${n}`),
  sent: (n: number) => `${n} nudged`,
  failed: 'That did not work; try again.',
};

/** "How this decides": the design's card. Its line on nudging by itself (3 nudges over a day) waits for piece 2. */
export const BEHIND_HOW_YES = [
  'A checklist is unfinished and the agent is idle (2 hours), or nothing moved on it for a day.',
  'A PR is a draft or open and stuck: checks failed, a conflict, changes requested, no push for a day, or green and unmerged for a day.',
  'Everything is done, PRs merged or closed, and the thread is still open a day later.',
];
export const BEHIND_HOW_NO = [
  'It waits on you: a question, an action item, a step marked waiting.',
  'The agent wrote or pushed in the last 2 hours, or checks are still running.',
  'It is archived or snoozed.',
  'It was nudged 3 times with no change; then it waits here for you.',
  'Its session ended: there is no one to nudge. Resume starts that session again.',
];

import { BEHIND_NUDGES_MAX } from '../../shared/inbox/behind';

/**
 * Every word Fallen behind shows the person (owner-approved design M1), in one place.
 * What the nudged agent reads is packages/shared/inbox/behind.ts (`behindReason`, `behindNudgeText`).
 */
export const BEHIND_WORDS = {
  /** The thread's quiet line for a nudge (behind/NudgeNote.tsx), beside Tidy's "Tidy sent to <agent>". */
  sentTo: (agent: string) => `Nudge sent to ${agent}`,
  pill: (n: number) => `${n === 1 ? 'thread' : 'threads'} fallen behind`,
  title: 'Fallen behind',
  how: 'How this decides',
  howYes: 'Nudges when',
  howNo: 'Never when',
  nudge: 'Nudge',
  nudged: 'Nudged',
  stuck: `Nudged ${BEHIND_NUDGES_MAX}×`,
  ended: 'Session ended',
  resume: (agent: string) => `Resume ${agent}`,
  starting: 'Starting',
  all: (n: number) => (n === 1 ? 'Nudge' : `Nudge all ${n}`),
  sent: (n: number) => `${n} nudged`,
  failed: 'That did not work; try again.',
  /** The switch (design M1) and its one line (the owner, 2026-11-30: "from now on out the system will nudge agents"). */
  autoLabel: 'Nudge on its own',
  autoLine: 'From now on, the system will nudge agents.',
};

/** "How this decides": the design's card. */
export const BEHIND_HOW_YES = [
  'A checklist is unfinished and the agent is idle (2 hours), or nothing moved on it for a day.',
  'A PR is a draft or open and stuck: checks failed, a conflict, changes requested, no push for a day, or green and unmerged for a day.',
  'Everything is done, PRs merged or closed, and the thread is still open a day later.',
];
/** Under "Nudges when": the schedule "Nudge on its own" keeps (shared/inbox/behind.ts `BEHIND_AUTO_GAPS_MS`). */
export const BEHIND_HOW_SCHEDULE = 'At most 3 nudges per thread: after 2 quiet hours, then 8 hours later, then a day after that.';
export const BEHIND_HOW_NO = [
  'It waits on you: a question, an action item, a step marked waiting.',
  'The agent wrote or pushed in the last 2 hours, or checks are still running.',
  'It is archived or snoozed.',
  'It was nudged 3 times with no change; then it waits here for you.',
  'Its session ended: there is no one to nudge. Resume starts that session again.',
];

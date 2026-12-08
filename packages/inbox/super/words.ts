/**
 * Every word the super thread pieces show (Step 1), in one place so the owner can read and change them together.
 */
import type { InboxSuperGrouping } from '@plannotator/core/inbox-types';
import type { SuperGitHub } from './superStore';

export const SUPER_WORDS = {
  newTitle: 'New super thread',
  aboutLabel: 'What is a super thread?',
  about: 'A super thread watches a source, like GitHub, and brings what happens there into your Inbox as threads you can read and reply to.',
  // The two kinds, said on the first step. Step 1 builds Every event only: the server refuses `reach: needs_me`
  // (422), so An agent decides is words, never a choice.
  kindEvery: 'Every event',
  kindEveryWhat: 'each thing that happens there comes into your Inbox. No AI.',
  kindAgent: 'An agent decides',
  kindAgentWhat: 'it reads each event and brings you only what needs you. Coming later.',
  sourcesTitle: 'Start from one of your sources',
  githubWhat: 'PRs, checks, issues',
  startersTitle: 'Or start from a ready-made one',
  defaultName: 'GitHub',
  loading: 'Super thread',
  iconLabel: 'Icon',
  nameLabel: 'Name',
  moreLabel: (name: string) => `More for ${name}`,
  pause: 'Pause',
  turnOn: 'Turn on',
  paused: 'Paused',
  delete: 'Delete',
  connection: (gh: SuperGitHub): string =>
    !gh.connected
      ? 'Not signed in to GitHub. Run gh auth login in a terminal on this computer, then open this again.'
      : gh.via === 'gh'
        ? 'Signed in to GitHub through the GitHub CLI.'
        : gh.via === 'env'
          ? 'Signed in to GitHub with the token in GITHUB_TOKEN.'
          : 'Signed in to GitHub.',
  connectionReading: 'Checking GitHub…',
  repos: 'Repos',
  reposHint: 'Every repo, or some: acme/harbor, acme/fern-api',
  reasons: 'Notifications',
  reasonReview: 'Review requests',
  reasonMention: 'Mentions',
  reasonAssign: 'Assigned to you',
  reasonAuthor: 'Yours',
  reasonChecks: 'Checks',
  reasonsAll: 'None picked: every notification.',
  reasonsSome: 'Only these.',
  threads: 'Threads',
  perItem: 'One per PR or issue',
  rolling: 'One for all',
  perDay: 'One per day',
  groupingSays: {
    per_item: 'Each PR or issue gets its own thread; news about it lands there.',
    rolling: 'One thread that keeps updating; each event is a new message in it.',
    per_day: 'A new thread each day, with that day’s events.',
  } satisfies Record<InboxSuperGrouping, string>,
  recent: 'Recent',
  recentNone: 'Nothing yet.',
  recentMore: 'Show more',
  recentUnread: 'Could not read them.',
  back: 'Back',
  cancel: 'Cancel',
  start: 'Start watching',
  save: 'Save',
  everyEvent: 'every event, no AI',
  today: (n: string) => `${n} today`,
  settings: 'Settings',
  settingsOf: (name: string) => `${name} settings`,
  pauseOf: (name: string) => `Pause ${name}`,
  turnOnOf: (name: string) => `Turn on ${name}`,
  groupLabel: 'Super threads',
  groupNew: (n: number) => `${n} new`,
  starterReviews: 'Review requests',
  starterReviewsWhat: 'PRs waiting on your review',
  starterMentions: 'Mentions',
  starterMentionsWhat: 'Where someone mentions you',
  starterChecks: 'Checks',
  starterChecksWhat: 'CI on your PRs, in one thread',
  starterDaily: 'GitHub today',
  starterDailyWhat: 'Everything, one thread a day',
  // A refusal, by its code (inbox-super-routes.ts, inbox-super.ts); any other says the server's own words.
  errOff: 'Super threads are off on this computer.',
  errGone: 'This super thread was deleted.',
  errWindow: 'Super threads are changed in the Inbox window.',
  errName: 'Give it a name, up to 80 characters.',
} as const;

import { inboxPullStacks, type InboxPull, type InboxPullStack, type InboxReviewChanges, type InboxReviewChangesAnswer, type InboxReviewLinkAnswer, type InboxReviewRow, type InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { handoffStack, inboxPullLabel, openLayers, stackProjects, stackTitle, type PullHandoffAsk } from '../pulls/model';
import type { ReviewWhere } from './reviewWhereModel';

/**
 * New review (approval "inbox-reviews-page", DESIGN r2 section 2): the New message dialog with rows above To. This is
 * what those rows choose and the words a choice sends. Local words are general on purpose: how to curate is the
 * /review-curate skill's.
 */

/** What the box's Review row says it reviews. */
export type ReviewKind = 'local' | 'pr' | 'walkthrough';

/** How the read behind the box's pull requests went. */
export type ReviewPullsRead = 'reading' | 'read' | 'failed';

/** What the box reviews: `pick` fills it in, from a pull request's own page. */
export interface ReviewBoxRequest {
  pick?: ReviewBoxPull | null;
  /** Branch reviews' safety net: a local branch nobody reported, reviewed whole against its base, in its project. */
  branch?: ReviewBoxBranch | null;
  /** Reviews' "On this computer": a project's uncommitted changes, reviewed in that project. */
  project?: string | null;
  /** Which of the project's changes the box opens on (the review page's Send to an agent); absent: as before. */
  changes?: InboxReviewChanges;
  /**
   * The person's own comments from the review page (pulls/LocalReview.tsx): shown as "Your review: N comments", sent in
   * the first message after New review's words, only when the person presses Start review, and only while the box
   * reviews the work they were written on (reviewBoxComments.ts). `onSent`: they went (or wait in the outbox).
   */
  comments?: ReviewBoxComments | null;
  ask?: 'picture_it';
  /** The review page's worktree, branch by ref or base (reviewWhereModel.ts), with `project` or `branch`; absent: as before. */
  where?: ReviewWhere | null;
}

/** The review page's comments as the box carries them: the work they are on, how many, the words they send. */
export interface ReviewBoxComments {
  work: { project: string; changes: InboxReviewChanges; branch: string | null };
  count: number;
  feedback: string;
  onSent: () => void;
}

/** The New review box's line for the comments it carries: "Your review: 2 comments". */
export const yourReviewWords = (count: number) => `Your review: ${count === 1 ? '1 comment' : `${count} comments`}`;

export const reviewBoxPullAsk = (ask: ReviewBoxRequest['ask'], body: string): PullHandoffAsk => (ask === 'picture_it' ? { kind: 'picture_it', words: body } : body.trim() ? { kind: 'custom', words: body } : { kind: 'guide' });

export interface ReviewBoxBranch {
  name: string;
  projectId: string;
}

/**
 * The words in the box and a thread name typed there, kept in memory when it closes without starting, as the Feedback
 * dialog keeps its own. Opened again, they are there. Cleared once a review starts.
 */
const NOTHING_TYPED = { body: '', threadName: null as string | null, kind: 'local' as ReviewKind, pick: null as ReviewBoxPull | null, link: '' };
let unsent = NOTHING_TYPED;
/**
 * What comes back when the box opens, through `door`: the PR whose page opened it, if any. Words go only to what they
 * were written for: another PR's door opens empty. The plain door reopens the same box, on what it was on.
 */
export const unsentReview = (door?: ReviewBoxPull | null): typeof NOTHING_TYPED => {
  if (door ? unsent.pick?.id !== door.id : !unsent.body.trim() && !unsent.threadName) return NOTHING_TYPED;
  return unsent;
};
export const keepUnsentReview = (typed: typeof NOTHING_TYPED) => {
  unsent = typed;
};
export const forgetUnsentReview = () => {
  unsent = NOTHING_TYPED;
};

/** A pull request the box offers. */
export interface ReviewBoxPull {
  /** The stack's id. */
  id: string;
  /** What a new review is of: the PR, or a stack's chain (`handoffStack`). */
  stack: InboxPullStack;
  label: string;
  title: string;
  /** The Inbox projects its repository is: To offers only these. */
  projects: readonly string[];
  /** It has a review thread: picking it opens that, so a PR never gets a second one. */
  thread: { id: string; agent: string | null } | null;
  /** The first project's name, as the picker shows it. */
  project: string | null;
}

const labelOf = (stack: InboxPullStack, open: readonly InboxPull[]): string => {
  if (open.length <= 1) return open[0] ? inboxPullLabel(open[0]) : inboxPullLabel(stack.layers[stack.layers.length - 1]!);
  return `${inboxPullLabel(open[0]!)} to ${inboxPullLabel(open[open.length - 1]!)}`;
};

/** One row's stacks as the picker lists them: not reviewed first, then the ones already in a review. */
export function reviewBoxPulls(answer: InboxReviewsAnswer | null, projectNames: ReadonlyMap<string, string>): ReviewBoxPull[] {
  if (!answer) return [];
  const links = Object.fromEntries(answer.rows.flatMap((row) => (row.link ? row.pull_keys.map((key) => [key, row.link!] as const) : [])));
  const out: ReviewBoxPull[] = [];
  const seen = new Set<string>();
  for (const row of answer.rows) {
    for (const stack of row.stacks) {
      if (seen.has(stack.id) || openLayers(stack).length === 0) continue;
      seen.add(stack.id);
      const projects = stackProjects({ projects: answer.projects }, stack);
      // A PR of a repository that is no project: nowhere to review it from this list (Pull request link takes it).
      if (projects.length === 0) continue;
      const pull = reviewBoxPull(stack, row, links, projects);
      out.push({ ...pull, project: projectNames.get(projects[0]!) ?? null });
    }
  }
  return [...out.filter((pull) => !pull.thread), ...out.filter((pull) => pull.thread)];
}

/** A stack as the box takes it. An agent that ended left no thread to go back to: a new one can start. */
export function reviewBoxPull(stack: InboxPullStack, row: Pick<InboxReviewRow, 'reviewed' | 'thread_id' | 'link' | 'review'>, links: Parameters<typeof handoffStack>[1], projects: readonly string[]): ReviewBoxPull {
  const ended = row.link?.agent?.ended === true;
  // In review as the page says it: a thread that only named the PR, or was archived before its review, isn't.
  const inReview = row.reviewed && !!row.thread_id && !ended;
  const handed = (row.link ? handoffStack(stack, links, row.link.thread_id) : null) ?? handoffStack(stack, links) ?? stack;
  return {
    id: stack.id,
    stack: handed,
    label: labelOf(handed, openLayers(handed)),
    title: stackTitle(handed, links),
    projects,
    thread: inReview ? { id: row.thread_id!, agent: row.review?.agent?.name ?? row.link?.agent?.name ?? null } : null,
    project: null,
  };
}

/**
 * The box's pick is in review already: the list (`reviewBoxPulls`) has it with a live review thread, on any of its
 * layers. Its Send would re-tie that thread's layers to a new one, so the box lets go of it (the picker then offers
 * that thread). A thread that only named a PR, or whose agent ended, is none.
 */
export function reviewPickInReview(pick: Pick<ReviewBoxPull, 'id'>, listed: readonly ReviewBoxPull[] | undefined): boolean {
  return !!listed?.find((pull) => pull.id === pick.id)?.thread;
}

/** A link's PR when the picker lists it too: it then goes the picker's way. A stack's merged layer isn't what the stack hands off, so it's reviewed on its own. */
export function reviewLinkListed(link: Extract<InboxReviewLinkAnswer, { ok: true }>, pulls: readonly ReviewBoxPull[]): ReviewBoxPull | null {
  const key = link.pull.key.toLowerCase();
  return pulls.find((pull) => openLayers(pull.stack).some((layer) => layer.key.toLowerCase() === key)) ?? null;
}

/** A link's PR as the hand-off takes it: alone, and as it is, merged or closed included. */
export function reviewLinkStack(pull: InboxPull): InboxPullStack {
  const stack = inboxPullStacks([{ ...pull, state: 'open' }])[0]!;
  return { ...stack, layers: stack.layers.map((layer) => ({ ...layer, state: pull.state })) };
}

/** The line under the Link field: how it was read, or why it wasn't. */
export function reviewLinkWords(link: InboxReviewLinkAnswer): string {
  if (link.ok) return `Read with ${link.cli}, signed in to ${link.pull.host}`;
  if (link.reason === 'unreadable') return `${link.cli} couldn't read it. Check the link, and that ${link.cli} is signed in to ${link.host}.`;
  if (link.reason === 'bitbucket') return "Bitbucket links aren't supported yet.";
  if (link.reason === 'failed') return "Couldn't check that link. Try again.";
  return link.reason === 'host' ? "Plannotator can't read that host yet." : "That isn't a pull request link.";
}

const CHANGES_WORDS: Record<InboxReviewChanges, string> = {
  uncommitted: 'the uncommitted changes',
  last: 'the last commit',
  branch: 'the whole branch',
};

/**
 * What a local Send asks for, from the same inputs as its message (`localReviewMessage`), so the two never disagree:
 * Picture it; the person's own comments (`comments`: no review asked for, so nobody is curating); their words (a custom
 * curation); else a guided review.
 */
export function localReviewAsk(input: { ask?: ReviewBoxRequest['ask']; words: string; feedback?: string }): 'picture_it' | 'comments' | 'custom' | 'guide' {
  if (input.ask === 'picture_it') return 'picture_it';
  if (input.feedback?.trim()) return 'comments';
  return input.words.trim() ? 'custom' : 'guide';
}

/**
 * The hand-off for local changes. The person's words sit with the ask; the second line is what feedback means here.
 * `folder`: a worktree New review's Branch row picked (not the project's own checkout), named after the branch.
 */
export function localReviewMessage(input: { changes: InboxReviewChanges; project: string | null; branch: string | null; base: string | null; folder?: string | null; notOut?: boolean; words: string; ask?: ReviewBoxRequest['ask']; feedback?: string }): string {
  const where = input.project ? ` in ${input.project}` : '';
  // A worktree on no branch (its summary names `HEAD`): "no branch", never a branch called HEAD. A branch that is not
  // checked out says so, so an agent never reviews its own checkout in its place.
  const branch = input.folder && input.branch === 'HEAD' ? 'no branch' : input.branch;
  const tail = input.folder ? `, in ${input.folder}` : input.notOut ? ', not checked out' : '';
  const on = branch ? (input.changes === 'branch' && input.base ? ` (${branch}, against ${input.base}${tail})` : branch === 'no branch' ? ` (no branch${tail})` : ` (on ${branch}${tail})`) : input.folder ? ` (in ${input.folder})` : '';
  const words = input.words.trim();
  // The person's own comments from the review page come last, as a review's feedback does after its words.
  const feedback = input.feedback?.trim() ?? '';
  if (localReviewAsk(input) === 'picture_it') return [`Please send me a Picture page of ${CHANGES_WORDS[input.changes]}${where}${on}, using /picture-it.`, words, 'If I ask for changes, make them and send me the updated page in this thread.', feedback].filter(Boolean).join('\n\n');
  // The person's own comments are the review: the agent acts on them, and is never asked for a guided review as well.
  if (localReviewAsk(input) === 'comments') return [`Please work through my comments on ${CHANGES_WORDS[input.changes]}${where}${on}.`, words, feedback].filter(Boolean).join('\n\n');
  return [`Please send me a guided review of ${CHANGES_WORDS[input.changes]}${where}${on}, using /review-curate.`, words, 'If I ask for changes, make them and send me the updated review in this thread.', feedback]
    .filter(Boolean)
    .join('\n\n');
}

/** The hand-off for a walkthrough: the person's words say what, and come first, so a row's preview shows them. */
export function walkthroughMessage(words: string): string {
  return [words.trim(), 'Please walk me through this, using /review-walkthrough. Don\'t change any code.'].join('\n\n');
}

/** Skill invocations come from the person's words and the requested review, never from interpolated PR or diff text. */
export function reviewSkillTexts(words: string, kind: ReviewKind, ask?: ReviewBoxRequest['ask'], feedback?: string): string[] {
  if (kind === 'walkthrough') return [words, '/review-walkthrough'];
  if (ask === 'picture_it') return [words, '/picture-it'];
  if (kind === 'local' && localReviewAsk({ words, ask, feedback }) === 'comments') return [words];
  return [words, '/review-curate'];
}

/** The thread's suggested name: "Review web-app: uncommitted on main". */
export function localReviewName(changes: InboxReviewChanges, project: string | null, branch: string | null, base: string | null): string {
  const what = changes === 'uncommitted' ? 'uncommitted' : changes === 'last' ? 'last commit' : 'whole branch';
  const on = branch ? (changes === 'branch' && base ? ` ${branch} against ${base}` : ` on ${branch}`) : '';
  const named = changes === 'branch' && on ? on.trim() : `${what}${on}`;
  return project ? `Review ${project}: ${named}` : `Review: ${named}`;
}

/** Who To names when the box opens: the current project's agent, the one last sent to, any live one; else a new session. */
export function reviewDefaultTo(
  targets: readonly { session: string; project: { id: string | null } }[],
  launch: { agents: readonly { agent: string }[]; projects: readonly { id: string; exists?: boolean }[] } | null | undefined,
  current: string | null,
  lastSent: string | null,
  /** A PR in none of the person's projects: a new session in this scratch pick, where launching can. */
  scratch?: string,
): { session: string } | { agent: string; projectId: string } | null {
  if (scratch && launch?.agents[0]) return { agent: launch.agents[0].agent, projectId: scratch };
  const live = targets.find((t) => current && t.project.id === current) ?? targets.find((t) => t.session === lastSent) ?? targets[0];
  if (live) return { session: live.session };
  const agent = launch?.agents[0];
  const project = launch?.projects.find((p) => p.id === current) ?? launch?.projects[0];
  return agent && project ? { agent: agent.agent, projectId: project.id } : null;
}

/**
 * Local changes, when the agent To was filled in with has none to review: another live agent whose project has some,
 * the one last sent to first, else in list order. `files`: each project's changed files for the chosen kind (a project
 * missing from it was not read). Null when no other project has changes.
 */
export function reviewToWithChanges(targets: readonly { session: string; project: { id: string | null } }[], files: ReadonlyMap<string, number>, lastSent: string | null): string | null {
  const has = (t: { project: { id: string | null } }) => !!t.project.id && (files.get(t.project.id) ?? 0) > 0;
  return (targets.find((t) => t.session === lastSent && has(t)) ?? targets.find(has))?.session ?? null;
}

/** The change summary, once read. */
export type ReviewSummary = InboxReviewChangesAnswer | null;

/**
 * The branch and base a local review's words name: the summary's once read. With none (not read yet, or a branch diff
 * that could not be read or is past its cap), the branch the box was opened for, in its own project, so the words
 * never name the checked-out branch in its place.
 */
export function reviewWorkOf(summary: ReviewSummary, box: ReviewBoxRequest | null | undefined, changes: InboxReviewChanges, projectId: string | null | undefined): { branch: string | null; base: string | null } {
  if (summary) return { branch: summary.branch, base: summary.base };
  return { branch: changes === 'branch' && box?.branch && box.branch.projectId === projectId ? box.branch.name : null, base: null };
}

/**
 * The review page's comments go only with the work they were written on. New review lets the person change what it
 * reviews (Changes: Uncommitted, Last commit, Whole branch; To: an agent in another project): while the box's project,
 * kind and branch are the page's, it carries them ("Your review: N comments", sent on Start review, cleared once
 * sent); otherwise it carries none, and they stay kept for their own work. Switching back brings them back.
 */
export function reviewBoxCommentsHere(comments: ReviewBoxRequest['comments'], kind: ReviewKind, projectId: string | null | undefined, changes: InboxReviewChanges, branch: string | null): ReviewBoxComments | null {
  if (!comments || kind !== 'local' || !projectId) return null;
  const { work } = comments;
  if (work.project !== projectId || work.changes !== changes) return null;
  return work.changes !== 'branch' || work.branch === branch ? comments : null;
}

/**
 * The branch and base a local review's words name (`reviewWorkOf`), and the page's comments it carries, if any.
 * `to`: To's project, or null while To is empty (no live agent chosen, none to start). An empty To has not moved the
 * box off the work it was opened on, so its comments still show (nothing can be sent until an agent is chosen). A To
 * whose project has no id (a folder the Inbox has not seen yet) is not that work: it carries none.
 */
export function reviewWorkHere(summary: ReviewSummary, box: ReviewBoxRequest | null | undefined, changes: InboxReviewChanges, to: { projectId: string | null } | null, kind: ReviewKind) {
  const work = reviewWorkOf(summary, box, changes, to?.projectId);
  if (to) return { ...work, comments: reviewBoxCommentsHere(box?.comments, kind, to.projectId, changes, work.branch) };
  const own = box?.branch?.projectId ?? box?.project ?? null;
  return { ...work, comments: reviewBoxCommentsHere(box?.comments, kind, own, changes, reviewWorkOf(null, box, changes, own).branch) };
}

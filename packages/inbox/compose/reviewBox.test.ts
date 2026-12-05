import { describe, expect, test } from 'bun:test';
import { inboxPullStacks, inboxReviewRows, type InboxPull, type InboxPullLink, type InboxReviewRow, type InboxReviewsAnswer } from '@plannotator/core/inbox-types';
import { composeActions, type ComposeTarget } from './model';
import { pullHandoffMessage, pullHandoffThreadName } from '../pulls/model';
import { forgetUnsentReview, keepUnsentReview, localReviewAsk, localReviewMessage,localReviewName, reviewBoxCommentsHere, reviewBoxPull, reviewBoxPullAsk, reviewBoxPulls, reviewDefaultTo, reviewLinkListed, reviewLinkStack, reviewLinkWords, reviewPickInReview, reviewToWithChanges, reviewWorkHere, unsentReview, type ReviewBoxComments, type ReviewBoxPull } from './reviewBox';

const pull = (number: number, over: Partial<InboxPull> = {}): InboxPull =>
  ({
    key: `github.com/o/web#${number}`,
    host: 'github.com',
    repo: 'o/web',
    platform: 'github',
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/web/pull/${number}`,
    state: 'open',
    head_repo: null,
    head: `b${number}`,
    base: 'main',
    author: 'dana',
    mine: true,
    requested: false,
    assigned: false,
    review: null,
    checks: null,
    reviewers: [],
    updated_at: '2026-11-04T10:00:00.000Z',
    ...over,
  }) as InboxPull;

const row = (stack: ReturnType<typeof inboxPullStacks>[number], over: Partial<InboxReviewRow> = {}): InboxReviewRow =>
  ({ id: stack.id, reviewed: false, move: 'not_reviewed', reason: 'open', thread_id: null, review: null, stacks: [stack], pull_keys: stack.layers.map((l) => l.key), link: null, pull_reason: null, landed: [], updated_at: '', ...over }) as InboxReviewRow;

const answerOf = (rows: InboxReviewRow[], projects: Record<string, string[]> = { 'github.com/o/web': ['prj_1'] }): InboxReviewsAnswer => ({ rows, projects }) as unknown as InboxReviewsAnswer;

describe('what is kept when the box closes', () => {
  const [one] = inboxPullStacks([pull(1)]);
  const [two] = inboxPullStacks([pull(2)]);
  const a = { id: one!.id } as ReviewBoxPull;
  const b = { id: two!.id } as ReviewBoxPull;

  test('words typed for one PR open with that PR and the plain door, never another PR', () => {
    keepUnsentReview({ body: 'focus on the retries', threadName: 'My own name', kind: 'pr', pick: a, link: '' });
    try {
      expect(unsentReview(a).body).toBe('focus on the retries');
      expect(unsentReview(null)).toMatchObject({ body: 'focus on the retries', kind: 'pr', pick: a });
      expect(unsentReview(b)).toMatchObject({ body: '', threadName: null, pick: null });
    } finally {
      forgetUnsentReview();
    }
  });

  test("words typed on local changes stay away from a PR's door; a box left empty reopens as new", () => {
    keepUnsentReview({ body: 'focus on the retries', threadName: null, kind: 'local', pick: null, link: '' });
    expect(unsentReview(a).body).toBe('');
    expect(unsentReview(null).body).toBe('focus on the retries');
    keepUnsentReview({ body: '  ', threadName: null, kind: 'pr', pick: a, link: '' });
    expect(unsentReview(null)).toMatchObject({ kind: 'local', pick: null });
    forgetUnsentReview();
  });
});

describe('the picker', () => {
  const [one] = inboxPullStacks([pull(1)]);
  const [two] = inboxPullStacks([pull(2)]);
  const agent = { host: 'claude-code', session: 's', name: 'Claude Code', ended: false };
  const names = new Map([['prj_1', 'web-app']]);

  test('in review only as the page says it: a thread that merely named the PR is not, and picking starts one', () => {
    const link = { thread_id: 't', via: 'url', agent } as never;
    expect(reviewBoxPull(one!, row(one!, { reviewed: false, thread_id: 't', link }), {}, ['prj_1']).thread).toBeNull();
    expect(reviewBoxPull(one!, row(one!, { reviewed: true, thread_id: 't', link }), {}, ['prj_1']).thread?.id).toBe('t');
  });

  test('not reviewed comes first, whatever the order of the rows; one in review knows its thread, so it can open it', () => {
    const inReview = row(one!, { reviewed: true, thread_id: 't_1', link: { thread_id: 't_1', agent } as never });
    const pulls = reviewBoxPulls(answerOf([inReview, row(two!)]), names);
    expect(pulls.map((p) => [p.label, p.thread?.id ?? null])).toEqual([['#2', null], ['#1', 't_1']]);
    expect(pulls[0]!.project).toBe('web-app');
  });

  test("a thread whose agent ended is no thread to go back to: the PR can start a new one", () => {
    const ended = row(one!, { reviewed: true, thread_id: 't_1', link: { thread_id: 't_1', agent: { ...agent, ended: true } } as never });
    expect(reviewBoxPulls(answerOf([ended]), names)[0]!.thread).toBeNull();
  });

  test('a PR of a repository that is no project is left out: no agent could review it from this list', () => {
    expect(reviewBoxPulls(answerOf([row(one!)], {}), names)).toEqual([]);
  });

  test('a pick is let go while a live review thread holds any of its layers, so its Send never re-ties them to a new thread', () => {
    // main ← #10 ← #11 ← #12, the stack page's whole-stack pick; Reviews' rows as the server makes them.
    const layers = [pull(10), pull(11, { base: 'b10' }), pull(12, { base: 'b11' })];
    const [stack] = inboxPullStacks(layers);
    const link = (thread: string, via: InboxPullLink['via'] = 'owner', ended = false): InboxPullLink => ({ via, thread_id: thread, thread_subject: null, project_id: 'prj_1', agent: { ...agent, ended }, last: null, guide: null });
    const listed = (links: Record<string, InboxPullLink>, pulls = layers) => reviewBoxPulls(answerOf(inboxReviewRows({ threads: [], stacks: inboxPullStacks(pulls), links, pulls })), names);
    const pick = reviewBoxPull(stack!, row(stack!), {}, ['prj_1']);
    expect(pick.label).toBe('#10 to #12');
    // One live review thread on one layer, or two threads on different layers: in review, let go.
    expect(reviewPickInReview(pick, listed({ [layers[1]!.key]: link('t_1') }))).toBe(true);
    expect(reviewPickInReview(pick, listed({ [layers[0]!.key]: link('t_1'), [layers[1]!.key]: link('t_2'), [layers[2]!.key]: link('t_2') }))).toBe(true);
    // No thread, a thread that only named a layer, an ended agent's thread: the pick stays.
    expect(reviewPickInReview(pick, listed({}))).toBe(false);
    expect(reviewPickInReview(pick, listed({ [layers[1]!.key]: link('t_1', 'url') }))).toBe(false);
    expect(reviewPickInReview(pick, listed({ [layers[1]!.key]: link('t_1', 'owner', true) }))).toBe(false);
    // A single PR: in review once its thread holds it.
    const single = pull(20);
    const one20 = reviewBoxPull(inboxPullStacks([single])[0]!, row(inboxPullStacks([single])[0]!), {}, ['prj_1']);
    expect(reviewPickInReview(one20, listed({ [single.key]: link('t_3') }, [single]))).toBe(true);
    expect(reviewPickInReview(one20, listed({}, [single]))).toBe(false);
    expect(reviewPickInReview(one20, undefined)).toBe(false);
  });

  test('a stack listed by two rows is offered once, and nothing listed yet is an empty list', () => {
    expect(reviewBoxPulls(answerOf([row(one!), row(one!, { reviewed: true, thread_id: 't' })]), names)).toHaveLength(1);
    expect(reviewBoxPulls(null, names)).toEqual([]);
  });
});

describe('the words and the name', () => {
  const base = { changes: 'uncommitted' as const, project: 'web-app', branch: 'jitter', base: 'main', words: '' };

  test('the skill is always named, and what feedback means is always said, with or without the words', () => {
    for (const words of ['', 'Start with the retries.']) {
      const text = localReviewMessage({ ...base, words });
      expect(text).toContain('/review-curate');
      expect(text).toContain('make them');
    }
  });

  test("the person's words stay, between the ask and what comes after it, and blank ones add nothing", () => {
    const parts = localReviewMessage({ ...base, words: '  Start with the retries. ' }).split('\n\n');
    expect(parts).toHaveLength(3);
    expect(parts[1]).toBe('Start with the retries.');
    expect(localReviewMessage({ ...base, words: '   ' }).split('\n\n')).toHaveLength(2);
  });

  test('each choice asks for its own changes; an unknown branch or project is left out rather than guessed', () => {
    const asks = (['uncommitted', 'last', 'branch'] as const).map((changes) => localReviewMessage({ ...base, changes }));
    expect(new Set(asks).size).toBe(3);
    expect(asks[2]).toContain('against main');
    const unknown = localReviewMessage({ ...base, project: null, branch: null, base: null });
    expect(unknown).not.toContain('null');
    expect(unknown).not.toContain('()');
  });

  test("the person's own comments: the agent is asked to act on them, never for a guided review; their words sit between", () => {
    const feedback = '# Feedback on these changes\n\nI left these comments on the diff.';
    const parts = localReviewMessage({ ...base, words: ' Start with the retries. ', feedback }).split('\n\n');
    expect(parts[0]).toBe('Please work through my comments on the uncommitted changes in web-app (on jitter).');
    expect(parts[1]).toBe('Start with the retries.');
    expect(parts.slice(2).join('\n\n')).toBe(feedback);
    expect(parts.join('\n\n')).not.toMatch(/guided review|review-curate|updated review/);
    // Blank feedback is no comments: today's ask.
    expect(localReviewMessage({ ...base, feedback: '  ' })).toContain('/review-curate');
  });

  test('what a Send asks for and its message follow the same comments: never `comments` with a guided-review message, or the reverse', () => {
    const cases = [
      { words: '', feedback: '# Feedback on these changes\n\nI left these comments on the diff.' },
      { words: 'Start with the retries.', feedback: '# Feedback' },
      { words: 'Start with the retries.', feedback: '   ' },
      { words: '', feedback: undefined },
    ];
    const asks = cases.map((c) => localReviewAsk(c));
    expect(asks).toEqual(['comments', 'comments', 'custom', 'guide']);
    cases.forEach((c, i) => expect([asks[i], localReviewMessage({ ...base, ...c }).startsWith('Please work through my comments')]).toEqual([asks[i], asks[i] === 'comments']));
    expect(localReviewAsk({ ask: 'picture_it', words: '', feedback: '# Feedback' })).toBe('picture_it');
  });

  test('the name tells the choices apart, and reads without a branch', () => {
    expect(localReviewName('uncommitted', 'web-app', 'main', 'main')).toBe('Review web-app: uncommitted on main');
    expect(localReviewName('branch', 'web-app', 'jitter', 'main')).toBe('Review web-app: jitter against main');
    expect(localReviewName('last', 'web-app', null, null)).toBe('Review web-app: last commit');
    expect(localReviewName('uncommitted', null, null, null)).not.toContain('null');
  });
});

describe('who To names', () => {
  const live = (session: string, id: string) => ({ session, project: { id } });
  const launch = { agents: [{ agent: 'claude-code' }], projects: [{ id: 'prj_a' }, { id: 'prj_b' }] };

  test('the project in view comes before the session last sent to, and that before any other', () => {
    const targets = [live('s1', 'prj_a'), live('s2', 'prj_b'), live('s3', 'prj_c')];
    expect(reviewDefaultTo(targets, launch, 'prj_b', 's3')).toEqual({ session: 's2' });
    expect(reviewDefaultTo(targets, launch, null, 's3')).toEqual({ session: 's3' });
    expect(reviewDefaultTo(targets, launch, null, null)).toEqual({ session: 's1' });
  });

  test('with no live agent, a new session in the project in view; with nothing to start, nobody', () => {
    expect(reviewDefaultTo([], launch, 'prj_b', null)).toEqual({ agent: 'claude-code', projectId: 'prj_b' });
    expect(reviewDefaultTo([], launch, 'prj_gone', null)).toEqual({ agent: 'claude-code', projectId: 'prj_a' });
    expect(reviewDefaultTo([], null, 'prj_b', null)).toBeNull();
    expect(reviewDefaultTo([], { agents: [], projects: launch.projects }, null, null)).toBeNull();
  });
});

describe('the palette', () => {
  const none: ComposeTarget[] = [];
  const kinds = (q: string, reviews: boolean) => composeActions(q, none, null, reviews).map((a) => a.kind);

  test('New review… is there only while Code review is on', () => {
    expect(kinds('', true)).toEqual(['new', 'review']);
    expect(kinds('', false)).toEqual(['new']);
    expect(kinds('review', false)).toEqual([]);
  });

  test('"review" and "new review" call it alone; "new" offers both', () => {
    expect(kinds('review', true)).toEqual(['review']);
    expect(kinds('new review', true)).toEqual(['review']);
    expect(kinds('new', true)).toEqual(['new', 'review']);
  });
});

describe('a pull request link', () => {
  const read = (number: number, over: Partial<InboxPull> = {}) => ({ ok: true as const, cli: 'gh' as const, pull: pull(number, over), projects: [], thread_id: null });
  const listed = (stack: InboxPull[]) => [{ id: 's', stack: inboxPullStacks(stack)[0]!, label: '', title: '', projects: ['p'], thread: null, project: null }];

  test('an open layer goes the way of its stack; a merged one is reviewed on its own', () => {
    const merged = pull(411, { state: 'merged', head: 'b411' });
    const stack = [merged, pull(412, { base: 'b411' }), pull(413, { base: 'b412' })];
    expect(reviewLinkListed(read(412), listed(stack))?.id).toBe('s');
    expect(reviewLinkListed(read(411, { state: 'merged' }), listed(stack))).toBeNull();
  });

  test('a merged or closed PR hands off as itself, and stays what it is', () => {
    for (const state of ['open', 'merged', 'closed'] as const) {
      const stack = reviewLinkStack(pull(411, { state }));
      expect(stack.layers.map((layer) => [layer.number, layer.state])).toEqual([[411, state]]);
      expect(pullHandoffThreadName(stack, null)).toBe('Review #411: PR 411');
      expect(pullHandoffMessage(stack)).toContain('PR 411');
    }
  });

  test('its line names the tool and the host it was read from', () => {
    const line = reviewLinkWords({ ...read(8, { host: 'gitlab.example.com' }), cli: 'glab' });
    expect(line).toContain('glab');
    expect(line).toContain('gitlab.example.com');
  });
});

describe('To moves to an agent with changes to review', () => {
  const t = (session: string, project: string | null) => ({ session, project: { id: project } });
  const targets = [t('ses_a', 'prj_a'), t('ses_b', 'prj_b'), t('ses_c', 'prj_c'), t('ses_x', null)];
  test('the agent last sent to first, else list order; a project with no changes, or not read, is never picked', () => {
    expect(reviewToWithChanges(targets, new Map([['prj_b', 2], ['prj_c', 5]]), 'ses_c')).toBe('ses_c');
    expect(reviewToWithChanges(targets, new Map([['prj_b', 2], ['prj_c', 5]]), 'ses_a')).toBe('ses_b');
    expect(reviewToWithChanges(targets, new Map([['prj_a', 0], ['prj_c', 1]]), null)).toBe('ses_c');
    expect(reviewToWithChanges(targets, new Map([['prj_a', 0], ['prj_b', 0]]), 'ses_b')).toBeNull();
    expect(reviewToWithChanges([], new Map(), null)).toBeNull();
  });
});

describe('Picture it from the review box', () => {
  test('a local change asks for a Picture page through /picture-it, the words after it, never /review-curate', () => {
    const parts = localReviewMessage({ changes: 'uncommitted', project: 'web', branch: 'main', base: null, words: ' the retry path ', ask: 'picture_it' }).split('\n\n');
    expect(parts[0]).toBe('Please send me a Picture page of the uncommitted changes in web (on main), using /picture-it.');
    expect(parts[1]).toBe('the retry path');
    expect(parts.join('\n')).not.toContain('/review-curate');
  });

  test("the box's ask: Picture it keeps it whatever the words; otherwise words make a custom curation, none a guided review", () => {
    expect(reviewBoxPullAsk('picture_it', '')).toEqual({ kind: 'picture_it', words: '' });
    expect(reviewBoxPullAsk('picture_it', 'x')).toEqual({ kind: 'picture_it', words: 'x' });
    expect(reviewBoxPullAsk(undefined, 'x')).toEqual({ kind: 'custom', words: 'x' });
    expect(reviewBoxPullAsk(undefined, '  ')).toEqual({ kind: 'guide' });
  });
});

// The review page's comments ride only with the work they were written on: another project's agent in To, another
// branch, another kind of changes, or a PR or walkthrough carries none (they stay kept for their own work).
describe("the review page's comments in the box", () => {
  const onBranch: ReviewBoxComments = { work: { project: 'prj_h', changes: 'branch', branch: 'charlie/berths' }, count: 2, feedback: 'x', onSent: () => {} };
  test('only the same project, kind and branch', () => {
    expect(reviewBoxCommentsHere(onBranch, 'local', 'prj_h', 'branch', 'charlie/berths')).toBe(onBranch);
    expect(reviewBoxCommentsHere(onBranch, 'local', 'prj_fern', 'branch', 'charlie/berths')).toBeNull();
    expect(reviewBoxCommentsHere(onBranch, 'local', 'prj_h', 'branch', 'main')).toBeNull();
    expect(reviewBoxCommentsHere(onBranch, 'local', 'prj_h', 'uncommitted', 'charlie/berths')).toBeNull();
    expect(reviewBoxCommentsHere(onBranch, 'pr', 'prj_h', 'branch', 'charlie/berths')).toBeNull();
    expect(reviewBoxCommentsHere(onBranch, 'local', null, 'branch', 'charlie/berths')).toBeNull();
    // Uncommitted changes are the project's, whatever branch is checked out.
    const uncommitted = { ...onBranch, work: { project: 'prj_h', changes: 'uncommitted' as const, branch: null } };
    expect(reviewBoxCommentsHere(uncommitted, 'local', 'prj_h', 'uncommitted', 'main')).toBe(uncommitted);
  });
  test("a branch box: the branch the box reviews in To's project, before and after its summary is read", () => {
    const box = { branch: { name: 'charlie/berths', projectId: 'prj_h' }, comments: onBranch };
    expect(reviewWorkHere(null, box, 'branch', { projectId: 'prj_h' }, 'local').comments).toBe(onBranch);
    // To moved to an agent in another project: that project's checked-out branch is not this work.
    expect(reviewWorkHere(null, box, 'branch', { projectId: 'prj_fern' }, 'local').comments).toBeNull();
    expect(reviewWorkHere({ git: true, files: 1, additions: 1, deletions: 0, branch: 'charlie/berths', base: 'main' }, box, 'branch', { projectId: 'prj_h' }, 'local').comments).toBe(onBranch);
  });
  const uncommitted: ReviewBoxComments = { ...onBranch, work: { project: 'prj_h', changes: 'uncommitted', branch: null } };
  const folder = { project: 'prj_h', changes: 'uncommitted' as const, comments: uncommitted };
  test('To empty (no live agent, none to start): the box still carries the comments of the work it was opened on, and only those', () => {
    const empty = null;
    expect(reviewWorkHere(null, folder, 'uncommitted', empty, 'local').comments).toBe(uncommitted);
    expect(reviewWorkHere(null, folder, 'last', empty, 'local').comments).toBeNull();
    expect(reviewWorkHere(null, folder, 'uncommitted', empty, 'walkthrough').comments).toBeNull();
    const branchBox = { branch: { name: 'charlie/berths', projectId: 'prj_h' }, comments: onBranch };
    expect(reviewWorkHere(null, branchBox, 'branch', empty, 'local').comments).toBe(onBranch);
    expect(reviewWorkHere(null, branchBox, 'uncommitted', empty, 'local').comments).toBeNull();
  });
  test('To an agent in a folder the Inbox has not seen (its project has no id): not this work, so no comments go', () => {
    expect(reviewWorkHere(null, folder, 'uncommitted', { projectId: null }, 'local').comments).toBeNull();
    const branchBox = { branch: { name: 'charlie/berths', projectId: 'prj_h' }, comments: onBranch };
    expect(reviewWorkHere(null, branchBox, 'branch', { projectId: null }, 'local').comments).toBeNull();
  });
});

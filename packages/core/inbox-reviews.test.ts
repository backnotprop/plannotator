/**
 * Reviews in the Inbox: whose move a review is, and the rows. What regresses:
 *  - a review waiting on the person not On you, or still On you after they
 *    sent feedback or approved (the audit's "an approved linked PR stays On
 *    you": the pulls rule alone keeps it there);
 *  - an approval lost once the person writes again ("Thanks!"), sticking the
 *    row in With your agents;
 *  - an approved review shown Ready to land while the forge still holds the
 *    person's PR (changes asked, checks failing or running);
 *  - a teammate's PR put in Ready to land, or its review request lost from On you;
 *  - a review thread listed twice (once as a thread, once as its PR), a PR the
 *    person handed over shown as not reviewed, or a listed PR shown as reviewed;
 *  - an archived review thread listed with no open PR left, or a review sent
 *    after the archive (the Inbox brings the thread back) hidden;
 *  - a review whose PR merged still listed as Ready to land or On you, or a
 *    newer review sent after the merge hidden;
 *  - a teammate's PR (a fork's, or on a long-lived branch) claimed by branch
 *    into the person's local review, hiding its row or the review;
 *  - a PR merely mentioned in a review thread claimed into its row, hiding a
 *    teammate's "Review requested" row;
 *  - a source field that an agent made multi-line or unbounded.
 */
import { describe, expect, test } from "bun:test";
import { inboxPullMove, inboxPullStacks, type InboxPull, type InboxPullLink } from "./inbox-pulls";
import { inboxReviewLinkOf, INBOX_REVIEW_SOURCE_FIELD_MAX, inboxReviewPatchSize, inboxReviewStartOf, inboxReviewGroups, inboxReviewIsOf, inboxReviewLandingChanges, inboxReviewLandingOf, inboxReviewMove, inboxReviewRows, inboxReviewSourceOf, type InboxReviewLanding, type InboxReviewThread } from "./inbox-reviews";
import type { InboxShipMergedPull } from "./inbox-ship";

function pr(fields: Partial<InboxPull> & { number: number }): InboxPull {
  const repo = "northwind/billing-svc";
  return {
    key: `github.com/${repo}#${fields.number}`,
    platform: "github",
    host: "github.com",
    repo,
    url: `https://github.com/${repo}/pull/${fields.number}`,
    title: `PR ${fields.number}`,
    author: "dana",
    mine: true,
    requested: false,
    state: "open",
    base: "main",
    head: `branch-${fields.number}`,
    head_repo: repo,
    additions: 1,
    deletions: 1,
    files: 1,
    review: "review_required",
    approved_by: null,
    reviewers: [],
    checks: "success",
    updated_at: "2026-11-04T09:00:00.000Z",
    merged_at: null,
    ...fields,
  };
}

function review(fields: Partial<InboxReviewThread> & { thread_id: string }): InboxReviewThread {
  return {
    project_id: "prj_1",
    subject: "Retry worker cleanup",
    first_review_id: `${fields.thread_id}_r1`,
    latest_review_id: `${fields.thread_id}_r1`,
    round: 1,
    title: "Retry failed charges",
    files: 5,
    additions: 115,
    deletions: 1,
    agent: { host: "claude-code", session: "ses_1", name: "Claude Code" },
    source: { kind: "local", branch: "retry-jitter", base: "main" },
    verdict: null,
    answered: null,
    reviewed_at: "2026-11-04T10:00:00.000Z",
    updated_at: "2026-11-04T10:00:00.000Z",
    resolved_at: null,
    ...fields,
  };
}

const approved = (thread: string, at = "2026-11-04T11:00:00.000Z") => ({
  verdict: { verdict: "approved" as const, comments: 0, message_id: `${thread}_v`, at },
  answered: { message_id: `${thread}_v`, at },
});
const changes = (thread: string) => ({
  verdict: { verdict: "changes_requested" as const, comments: 3, message_id: `${thread}_v`, at: "2026-11-04T11:00:00.000Z" },
  answered: { message_id: `${thread}_v`, at: "2026-11-04T11:00:00.000Z" },
});

function link(threadId: string, via: InboxPullLink["via"] = "url"): InboxPullLink {
  return { via, thread_id: threadId, thread_subject: null, project_id: "prj_1", agent: null, last: null, guide: null };
}

describe("inboxReviewMove", () => {
  test("the person's answer moves a local review: waiting on them, feedback sent, approved", () => {
    expect(inboxReviewMove(review({ thread_id: "t" }))).toEqual({ move: "on_you", reason: "review_ready" });
    expect(inboxReviewMove(review({ thread_id: "t", ...changes("t") }))).toEqual({ move: "agents", reason: "feedback_sent" });
    // Comments or words sent without a verdict are feedback too.
    expect(inboxReviewMove(review({ thread_id: "t", answered: { message_id: "m", at: "2026-11-04T11:00:00.000Z" } }))).toEqual({ move: "agents", reason: "feedback_sent" });
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t") }))).toEqual({ move: "ready", reason: "approved" });
    // The person wrote again after approving ("Thanks!", a yes to the agent): the verdict still decides.
    const chat = { message_id: "later", at: "2026-11-04T12:00:00.000Z" };
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t"), answered: chat }))).toEqual({ move: "ready", reason: "approved" });
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t"), answered: chat }), [pr({ number: 9, checks: "failure" })])).toEqual({ move: "on_you", reason: "failing" });
    expect(inboxReviewMove(review({ thread_id: "t", ...changes("t"), answered: chat }))).toEqual({ move: "agents", reason: "feedback_sent" });
  });

  test("a teammate's PR assigned to the person leaves On you once they've answered or posted, and a request still holds it", () => {
    const pull = pr({ number: 412, mine: false, assigned: true } as never);
    const words = { answered: { message_id: "m", at: "2026-11-04T11:00:00.000Z" } };
    expect(inboxReviewMove(review({ thread_id: "t" }), [pull])).toEqual({ move: "on_you", reason: "review_ready" });
    expect(inboxReviewMove(review({ thread_id: "t", ...words }), [pull])).toEqual({ move: "waiting", reason: "others" });
    expect(inboxReviewMove(review({ thread_id: "t" }), [pull], true)).toEqual({ move: "waiting", reason: "others" });
    expect(inboxReviewMove(review({ thread_id: "t" }), [{ ...pull, requested: true }], true)).toEqual({ move: "on_you", reason: "requested" });
    // The person's own PR still takes their verdict here: a post on it answers nothing.
    expect(inboxReviewMove(review({ thread_id: "t" }), [pr({ number: 9 })], true)).toEqual({ move: "on_you", reason: "review_ready" });
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t") }), [pull])).toEqual({ move: "waiting", reason: "others" });
    expect(inboxReviewMove(review({ thread_id: "t", ...changes("t") }), [pull])).toEqual({ move: "waiting", reason: "others" });
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t") }), [{ ...pull, requested: true }])).toEqual({ move: "on_you", reason: "requested" });
  });

  test("an approved review of the person's linked PR leaves On you, where the pulls rule alone keeps it", () => {
    const pull = pr({ number: 412 });
    // The audit's finding: linked and checks done is On you whatever the person answered.
    expect(inboxPullMove(pull, true).move).toBe("on_you");
    expect(inboxReviewMove(review({ thread_id: "t" }), [pull]).move).toBe("on_you");
    expect(inboxReviewMove(review({ thread_id: "t", ...approved("t") }), [pull])).toEqual({ move: "ready", reason: "approved" });
  });

  test("after an approval the forge can still hold the person's own PR", () => {
    const a = review({ thread_id: "t", ...approved("t") });
    expect(inboxReviewMove(a, [pr({ number: 1, review: "changes_requested" })])).toEqual({ move: "on_you", reason: "changes" });
    expect(inboxReviewMove(a, [pr({ number: 2, checks: "failure" })])).toEqual({ move: "on_you", reason: "failing" });
    expect(inboxReviewMove(a, [pr({ number: 3, checks: "pending" })])).toEqual({ move: "waiting", reason: "checks_running" });
    expect(inboxReviewMove(a, [pr({ number: 4, state: "draft" })])).toEqual({ move: "waiting", reason: "draft" });
    expect(inboxReviewMove(a, [pr({ number: 5, reviewers: ["jun"] })])).toEqual({ move: "waiting", reason: "forge_review" });
    // A merged layer under the stack holds nothing.
    expect(inboxReviewMove(a, [pr({ number: 6, state: "merged", checks: "failure" }), pr({ number: 7 })])).toEqual({ move: "ready", reason: "approved" });
  });

  test("a teammate's PR is never Ready to land: answered, it is On you while their review is asked of the person", () => {
    const theirs = pr({ number: 880, mine: false, author: "tomas" });
    expect(inboxReviewMove(review({ thread_id: "t" }), [theirs])).toEqual({ move: "on_you", reason: "review_ready" });
    expect(inboxReviewMove(review({ thread_id: "t", answered: { message_id: "m", at: "x" } }), [theirs])).toEqual({ move: "waiting", reason: "others" });
    expect(inboxReviewMove(review({ thread_id: "t", answered: { message_id: "m", at: "x" } }), [{ ...theirs, requested: true }])).toEqual({ move: "on_you", reason: "requested" });
  });

  test("a PR handed to an agent with no review yet is with the agents", () => {
    expect(inboxReviewMove(null, [pr({ number: 1 })])).toEqual({ move: "agents", reason: "curating" });
  });
});

describe("inboxReviewRows", () => {
  test("one row per review thread, its PRs attached; listed PRs are rows of their own, not reviewed", () => {
    const low = pr({ number: 412, head: "retry/schedule" });
    const top = pr({ number: 413, head: "retry/backoff", base: "retry/schedule" });
    const theirs = pr({ number: 880, mine: false, requested: true, author: "tomas" });
    const lone = pr({ number: 869 });
    const handed = pr({ number: 875 });
    const stacks = inboxPullStacks([low, top, theirs, lone, handed]);
    const rows = inboxReviewRows({
      threads: [review({ thread_id: "t_review", source: { kind: "pr", pr: { url: top.url } } }), review({ thread_id: "t_local", source: { kind: "local" } })],
      stacks,
      // The agent's own thread names #413 and reviewed it; #875 was handed to a thread whose review has not arrived.
      links: { [top.key]: link("t_review"), [handed.key]: link("t_handed", "owner") },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(rows).toHaveLength(5);
    // The stack is under its review thread, once: no row of its own.
    expect(byId.get("t_review")).toMatchObject({ reviewed: true, thread_id: "t_review", pull_keys: [top.key], move: "on_you", reason: "review_ready" });
    expect(byId.get("t_review")!.stacks.map((s) => s.id)).toEqual([top.key]);
    expect(rows.some((row) => !row.reviewed && row.stacks[0]?.layers.some((l) => l.key === low.key))).toBe(false);
    expect(byId.get("t_local")).toMatchObject({ reviewed: true, stacks: [], move: "on_you" });
    expect(byId.get("t_handed")).toMatchObject({ reviewed: true, review: null, move: "agents", reason: "curating", pull_keys: [handed.key] });
    expect(byId.get(lone.key)).toMatchObject({ reviewed: false, thread_id: null, move: "not_reviewed" });
    // A teammate's review request stays On you, not reviewed.
    expect(byId.get(theirs.key)).toMatchObject({ reviewed: false, move: "on_you", reason: "requested" });
  });

  test("a thread started from the PR's page (ask `thread`) is no curating: the PR keeps the group its own state gives it; a guided review asked there moves it to the agents", () => {
    const theirs = pr({ number: 880, mine: false, requested: true, author: "tomas" });
    const own = pr({ number: 412 });
    const owner = (ask: InboxPullLink["ask"], page?: true): InboxPullLink => ({ ...link("t_pr", "owner"), ask, ...(page ? { page } : {}) });
    const rowFor = (pull: InboxPull, l: InboxPullLink) => inboxReviewRows({ threads: [], stacks: inboxPullStacks([pull]), links: { [pull.key]: l } })[0];
    expect(rowFor(theirs, owner("thread"))).toMatchObject({ reviewed: true, thread_id: "t_pr", move: "on_you", reason: "requested" });
    expect(rowFor(own, owner("thread"))).toMatchObject({ reviewed: true, thread_id: "t_pr", move: "not_reviewed" });
    expect(rowFor(theirs, owner("guide", true))).toMatchObject({ reviewed: true, move: "agents", reason: "curating" });
  });

  test("a URL link to a thread with no review leaves the PR not reviewed, naming that thread", () => {
    const pull = pr({ number: 412 });
    const [row] = inboxReviewRows({ threads: [], stacks: inboxPullStacks([pull]), links: { [pull.key]: link("t_agent") } });
    expect(row).toMatchObject({ reviewed: false, thread_id: "t_agent", move: "not_reviewed" });
  });

  test("an archived review thread leaves Reviews unless it still owns an open PR", () => {
    const pull = pr({ number: 412 });
    const threads = [
      review({ thread_id: "t_done", resolved_at: "2026-11-04T12:00:00.000Z" }),
      review({ thread_id: "t_pr", resolved_at: "2026-11-04T12:00:00.000Z", source: { kind: "pr", pr: { url: pull.url } } }),
    ];
    const rows = inboxReviewRows({ threads, stacks: inboxPullStacks([pull]), links: { [pull.key]: link("t_pr") } });
    expect(rows.map((r) => r.id)).toEqual(["t_pr"]);
  });

  test("a review sent after the archive brings the thread back to Reviews, as the Inbox brings it back", () => {
    const back = review({ thread_id: "t_back", round: 2, latest_review_id: "t_back_r2", reviewed_at: "2026-11-04T13:00:00.000Z", updated_at: "2026-11-04T13:00:00.000Z", resolved_at: "2026-11-04T12:00:00.000Z" });
    const rows = inboxReviewRows({ threads: [back], stacks: [], links: {} });
    expect(rows.map((r) => [r.id, r.move])).toEqual([["t_back", "on_you"]]);
  });

  test("a review whose PR landed leaves Reviews, answered or not; an open stack layer above it stays a row", () => {
    const merged = pr({ number: 412, head: "retry/schedule", state: "merged", merged_at: "2026-11-04T12:00:00.000Z" });
    const open = pr({ number: 413, head: "retry/backoff", base: "retry/schedule" });
    const lone = pr({ number: 500, head: "docs", state: "merged", merged_at: "2026-11-04T12:00:00.000Z" });
    const threads = [
      review({ thread_id: "t_stack", source: { kind: "pr", pr: { url: merged.url } }, ...approved("t_stack") }),
      review({ thread_id: "t_lone", source: { kind: "pr", pr: { url: lone.url } } }),
    ];
    // The list keeps merged PRs (`pulls`); a merged PR under no open stack is in no stack.
    const rows = inboxReviewRows({
      threads,
      pulls: [merged, open, lone],
      stacks: inboxPullStacks([merged, open, lone]),
      links: { [merged.key]: link("t_stack"), [lone.key]: link("t_lone", "owner") },
    });
    expect(rows.map((r) => [r.id, r.reviewed])).toEqual([[open.key, false]]);
  });

  test("a review newer than its thread's merged PR stays: round 2 after the merge waits on the person", () => {
    const merged = pr({ number: 10, head: "feature", state: "merged", merged_at: "2026-11-04T11:00:00.000Z" });
    const round2 = review({ thread_id: "t", round: 2, latest_review_id: "t_r2", reviewed_at: "2026-11-04T12:00:00.000Z", updated_at: "2026-11-04T12:00:00.000Z" });
    const rows = inboxReviewRows({ threads: [round2], pulls: [merged], stacks: inboxPullStacks([merged]), links: { [merged.key]: link("t", "owner") } });
    expect(rows.map((r) => [r.id, r.move, r.pull_keys])).toEqual([["t", "on_you", []]]);
  });

  test("a teammate's fork PR on the review's branch is not the review's (B1): it keeps its own row", () => {
    const fork = pr({ number: 77, head: "main", head_repo: "tomas/billing-svc", mine: false, author: "tomas" });
    const rows = inboxReviewRows({
      // A local review of `main`, approved, in a thread that names #77.
      threads: [review({ thread_id: "t", source: { kind: "local", branch: "main", repo: "billing-svc" }, ...approved("t") })],
      stacks: inboxPullStacks([fork]),
      links: { [fork.key]: link("t") },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get("t")).toMatchObject({ move: "ready", reason: "approved", pull_keys: [] });
    expect(byId.get(fork.key)).toMatchObject({ reviewed: false, move: "not_reviewed" });
  });

  test("a teammate's merged fork PR on the review's branch does not hide the person's own review (B2)", () => {
    const fork = pr({ number: 78, head: "patch-1", head_repo: "tomas/billing-svc", mine: false, state: "merged", merged_at: "2026-11-04T12:00:00.000Z" });
    const rows = inboxReviewRows({
      threads: [review({ thread_id: "t", source: { kind: "local", branch: "patch-1" } })],
      pulls: [fork],
      stacks: inboxPullStacks([fork]),
      links: { [fork.key]: link("t") },
    });
    expect(rows.map((r) => [r.id, r.move])).toEqual([["t", "on_you"]]);
  });

  test("the branch rule: only the person's own PR, from the repository itself, never a long-lived branch", () => {
    const own = { kind: "local" as const, branch: "retry-jitter" };
    expect(inboxReviewIsOf(own, pr({ number: 1, head: "retry-jitter" }))).toBe(true);
    expect(inboxReviewIsOf(own, pr({ number: 2, head: "retry-jitter", mine: false }))).toBe(false);
    expect(inboxReviewIsOf(own, pr({ number: 3, head: "retry-jitter", head_repo: "dana/billing-svc" }))).toBe(false);
    expect(inboxReviewIsOf({ kind: "local", branch: "main" }, pr({ number: 4, head: "main" }))).toBe(false);
    // Naming the PR itself still matches whoever wrote it.
    expect(inboxReviewIsOf({ kind: "pr", pr: { url: "https://github.com/northwind/billing-svc/pull/5" } }, pr({ number: 5, mine: false }))).toBe(true);
  });

  test("a PR merely mentioned in a review thread is not claimed; one the review is of, or handed over, is", () => {
    const theirs = pr({ number: 880, mine: false, requested: true, author: "tomas", head: "rtl" });
    const mine = pr({ number: 412, head: "retry-jitter" });
    const handed = pr({ number: 413, head: "other" });
    const rows = inboxReviewRows({
      // A local review of branch retry-jitter whose thread also names tomas's PR.
      threads: [review({ thread_id: "t_local" }), review({ thread_id: "t_handed", source: { kind: "local", branch: "elsewhere" } })],
      stacks: inboxPullStacks([theirs, mine, handed]),
      links: { [theirs.key]: link("t_local"), [mine.key]: link("t_local"), [handed.key]: link("t_handed", "owner") },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(theirs.key)).toMatchObject({ reviewed: false, move: "on_you", reason: "requested" });
    // The review's branch is #412's head: that PR is the review's.
    expect(byId.get("t_local")!.pull_keys).toEqual([mine.key]);
    expect(byId.get("t_handed")!.pull_keys).toEqual([handed.key]);
    expect(rows).toHaveLength(3);
  });

  test("a verdict moves the row between groups", () => {
    const groupOf = (thread: InboxReviewThread) => {
      const groups = inboxReviewGroups(inboxReviewRows({ threads: [thread], stacks: [], links: {} }));
      return Object.entries(groups).find(([, rows]) => rows.length > 0)![0];
    };
    expect(groupOf(review({ thread_id: "t" }))).toBe("on_you");
    expect(groupOf(review({ thread_id: "t", ...changes("t") }))).toBe("agents");
    // Round 2 arrives: the earlier verdict no longer answers it.
    expect(groupOf(review({ thread_id: "t", round: 2, latest_review_id: "t_r2" }))).toBe("on_you");
    expect(groupOf(review({ thread_id: "t", round: 2, latest_review_id: "t_r2", ...approved("t") }))).toBe("ready");
  });
});

describe("inboxReviewSourceOf", () => {
  test("keeps the snapshot's source and base, each on one bounded line; an unknown kind is no source", () => {
    const source = inboxReviewSourceOf({
      source: { kind: "pr", repo: "northwind/billing-svc", branch: "retry\nschedule", headSha: "abc", pr: { url: "https://github.com/northwind/billing-svc/pull/412", number: 412, platform: "github" } },
      review: { gitRef: "PR #412", base: "x".repeat(1000) },
    });
    expect(source).toMatchObject({ kind: "pr", repo: "northwind/billing-svc", branch: "retry schedule", git_ref: "PR #412", head_sha: "abc", pr: { number: 412, platform: "github" } });
    expect(source!.base!.length).toBe(INBOX_REVIEW_SOURCE_FIELD_MAX);
    expect(inboxReviewSourceOf({ source: { kind: "pr", pr: { url: "javascript:alert(1)" } } })!.pr).toBeUndefined();
    expect(inboxReviewSourceOf({ source: { kind: "elsewhere" } })).toBeNull();
  });
});

describe("a teammate's PR assigned to the person", () => {
  test("is on them, as a request is; a request's own words win", () => {
    const assigned = pr({ number: 1, mine: false, assigned: true });
    const rows = (p: InboxPull) => inboxReviewRows({ threads: [], stacks: inboxPullStacks([p]), links: {}, pulls: [p] });
    expect(rows(assigned).map((r) => [r.move, r.reason])).toEqual([["on_you", "assigned"]]);
    expect(rows({ ...assigned, requested: true }).map((r) => r.reason)).toEqual(["requested"]);
    expect(rows({ ...assigned, assigned: false }).map((r) => r.move)).toEqual(["not_reviewed"]);
  });

  test("a posted review answers the reviews before it, not a later one; with no thread it clears the assignment, never a request", () => {
    const pull = pr({ number: 1, mine: false, assigned: true });
    const stacks = inboxPullStacks([pull]);
    const link = { via: "owner", thread_id: "t", thread_subject: null, project_id: "p", agent: null, last: null, guide: null } as InboxPullLink;
    const threaded = (at: string) => inboxReviewRows({ threads: [review({ thread_id: "t", reviewed_at: "2026-11-04T10:00:00.000Z" })], stacks, links: { [pull.key]: link }, pulls: [pull], posted: new Map([[pull.key, { at, head: null }]]) })[0]!;
    expect(threaded("2026-11-04T11:00:00.000Z").move).toBe("waiting");
    expect(threaded("2026-11-04T09:00:00.000Z")).toMatchObject({ move: "on_you", reason: "review_ready" });
    const bare = (p: InboxPull) => inboxReviewRows({ threads: [], stacks: inboxPullStacks([p]), links: {}, pulls: [p], posted: new Map([[p.key, { at: "2026-11-04T11:00:00.000Z", head: null }]]) })[0]!;
    expect(bare(pull)).toMatchObject({ reviewed: false, move: "waiting", reason: "others" });
    expect(bare({ ...pull, requested: true })).toMatchObject({ move: "on_you", reason: "requested" });
  });

  test("a thread on two of them leaves On you only once both are posted", () => {
    const one = pr({ number: 1, mine: false, assigned: true });
    const two = pr({ number: 2, mine: false, assigned: true, head: "other" });
    const link = { via: "owner", thread_id: "t", thread_subject: null, project_id: "p", agent: null, last: null, guide: null } as InboxPullLink;
    const at = { at: "2026-11-04T11:00:00.000Z", head: null };
    const rowOf = (posted: [string, typeof at][]) => inboxReviewRows({ threads: [review({ thread_id: "t", reviewed_at: "2026-11-04T10:00:00.000Z" })], stacks: inboxPullStacks([one, two]), links: { [one.key]: link, [two.key]: link }, pulls: [one, two], posted: new Map(posted) }).find((row) => row.id === "t")!;
    expect(rowOf([[one.key, at]])).toMatchObject({ move: "on_you", reason: "review_ready" });
    expect(rowOf([[one.key, at], [two.key, at]])).toMatchObject({ move: "waiting" });
  });

  test("with no thread, a push past the posted review puts it back on the person; a record with no head still counts", () => {
    const pull = pr({ number: 1, mine: false, assigned: true, head_sha: "new" });
    const rowOf = (head: string | null) => inboxReviewRows({ threads: [], stacks: inboxPullStacks([pull]), links: {}, pulls: [pull], posted: new Map([[pull.key, { at: "2026-11-04T11:00:00.000Z", head }]]) })[0]!;
    expect(rowOf("old")).toMatchObject({ move: "on_you", reason: "assigned" });
    expect(rowOf("new")).toMatchObject({ move: "waiting", reason: "others" });
    expect(rowOf(null)).toMatchObject({ move: "waiting", reason: "others" });
  });
});

describe("landed PRs", () => {
  const MERGED_AT = "2026-11-04T12:00:00.000Z";
  const merged = () => pr({ number: 10, head: "feature", state: "merged", merged_at: MERGED_AT });
  const landing = (fields: Partial<InboxReviewLanding> = {}): InboxReviewLanding => ({
    key: "github.com/northwind/billing-svc#10",
    thread_id: "t",
    state: "merged",
    at: MERGED_AT,
    url: "https://github.com/northwind/billing-svc/pull/10",
    number: 10,
    title: "PR 10",
    platform: "github",
    head: "feature",
    through_review: "t_r1",
    ...fields,
  });
  /** The merged ships still showing, by PR key (as core `shipsMergedShown` makes them). */
  const shipsOf = (...keys: string[]): Map<string, InboxShipMergedPull> => new Map(keys.map((key) => [key, { key, url: `https://github.com/${key.replace(/^github\.com\//, "").replace("#", "/pull/")}`, number: Number(key.split("#")[1]), title: `PR ${key.split("#")[1]}`, at: MERGED_AT }]));

  test("past the list's window the record still takes the thread out of Reviews, where it would read as a local review", () => {
    const thread = review({ thread_id: "t", source: { kind: "pr", pr: { url: landing().url } } });
    expect(inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [] })).toHaveLength(1);
    expect(inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [], landed: [landing()] })).toEqual([]);
  });

  test("a thread whose ship merged keeps its row while Merged shows, in its group, with its agent ended; then it leaves", () => {
    // A review thread's PR, shipped and merged.
    const thread = review({ thread_id: "t", source: { kind: "pr", pr: { url: landing().url } } });
    // By the PR's key: the ship may be on a linked computer, in a thread there; this computer's thread on the PR keeps its row.
    const reviewed = (shipMerged?: ReadonlyMap<string, InboxShipMergedPull>) => inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [merged()], landed: [landing()], shipMerged });
    expect(reviewed(shipsOf(landing().key)).map((r) => [r.id, r.landed.map((l) => l.key)])).toEqual([["t", [landing().key]]]);
    expect(reviewed(shipsOf("github.com/northwind/billing-svc#99"))).toEqual([]);
    expect(reviewed()).toEqual([]);
    // A PR with no review, shipped from its row in a thread tied to it ("Open, not reviewed"); its agent ended after the merge.
    const pull = merged();
    const tied: InboxPullLink = { ...link("s", "owner"), ask: "thread", agent: { host: "claude-code", session: "ses", name: "Claude Code", ended: true } };
    const owners = new Map([[pull.key, { thread_id: "s" }]]);
    const handed = (shipMerged?: ReadonlyMap<string, InboxShipMergedPull>) => inboxReviewRows({ threads: [], stacks: [], links: { [pull.key]: tied }, pulls: [pull], landed: [landing({ thread_id: "s", through_review: null })], owners, shipMerged });
    expect(handed(shipsOf(pull.key)).map((r) => [r.id, r.reviewed, r.move, r.reason, r.pull_keys, r.landed.map((l) => l.key)])).toEqual([["s", true, "not_reviewed", "not_reviewed", [], [pull.key]]]);
    expect(handed()).toEqual([]);
  });


  test("a teammate's PR, off the list once merged: its ship's record is its landing, with no forge read", () => {
    const key = landing().key;
    // A thread with no review tied to it ("Open, not reviewed" while open); the server links it from the tie.
    const tied: InboxPullLink = { ...link("s", "owner"), ask: "thread" };
    const handed = (shipMerged?: ReadonlyMap<string, InboxShipMergedPull>) => inboxReviewRows({ threads: [], stacks: [], links: { [key]: tied }, pulls: [], owners: new Map([[key, { thread_id: "s" }]]), shipMerged });
    expect(handed(shipsOf(key)).map((r) => [r.id, r.move, r.link?.thread_id, r.landed.map((l) => [l.key, l.number, l.title, l.state, l.at])])).toEqual([["s", "not_reviewed", "s", [[key, 10, "PR 10", "merged", MERGED_AT]]]]);
    expect(handed()).toEqual([]);
    // A review thread on it, answered on the forge: Merged at once (no landing read yet), never On you.
    const thread = review({ thread_id: "t", source: { kind: "pr", pr: { url: landing().url } } });
    const posted = new Map([[key, { at: "2026-11-04T11:00:00.000Z", head: null }]]);
    const reviewed = (shipMerged?: ReadonlyMap<string, InboxShipMergedPull>) => inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [], posted, shipMerged })[0]!;
    expect(reviewed(shipsOf(key))).toMatchObject({ id: "t", move: "waiting", landed: [{ key, through_review: "t_r1" }] });
    expect(reviewed()).toMatchObject({ id: "t", move: "on_you", landed: [] });
  });

  test("a PR seen landed while its ship still ships (not marked merged yet) keeps its row in between, calm", () => {
    const thread = review({ thread_id: "t", source: { kind: "pr", pr: { url: landing().url } } });
    const rows = (shipActive?: ReadonlySet<string>) => inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [merged()], landed: [landing()], shipActive });
    expect(rows(new Set([landing().key])).map((r) => [r.id, r.move])).toEqual([["t", "waiting"]]);
    expect(rows(new Set(["github.com/northwind/billing-svc#99"]))).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("a row kept for its ship's Merged words never moves to On you; an approval stays Ready to land", () => {
    // A teammate's PR, reviewed in a thread and answered on the forge only (Waiting on others while open), then shipped and merged.
    const theirs = pr({ number: 10, head: "feature", state: "merged", merged_at: MERGED_AT, mine: false });
    const source = { kind: "pr" as const, pr: { url: landing().url } };
    const posted = new Map([[theirs.key, { at: "2026-11-04T11:00:00.000Z", head: null }]]);
    const kept = (thread: InboxReviewThread) => inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [theirs], landed: [landing()], posted, shipMerged: shipsOf(theirs.key) });
    const rows = kept(review({ thread_id: "t", source }));
    expect(rows.map((r) => [r.id, r.move])).toEqual([["t", "waiting"]]);
    expect(inboxReviewGroups(rows).on_you).toEqual([]);
    expect(kept(review({ thread_id: "t", source, ...approved("t") })).map((r) => [r.id, r.move, r.reason])).toEqual([["t", "ready", "approved"]]);
  });

  test("a thread whose ship merged one layer of its stack, its agent ended: the open layer is its own row, not the thread's", () => {
    const top = pr({ number: 11, head: "feature-2", base: "feature" });
    const tied: InboxPullLink = { ...link("s", "owner"), ask: "thread", agent: { host: "claude-code", session: "ses", name: "Claude Code", ended: true } };
    const pulls = [merged(), top];
    const rows = inboxReviewRows({ threads: [], stacks: inboxPullStacks(pulls), links: { [merged().key]: tied, [top.key]: tied }, pulls, landed: [landing({ thread_id: "s", through_review: null })], owners: new Map(pulls.map((p) => [p.key, { thread_id: "s" }])), shipMerged: shipsOf(merged().key) });
    expect(rows.map((r) => [r.id === "s", r.reviewed, r.move, r.pull_keys])).toEqual([[false, false, "not_reviewed", [top.key]]]);
  });

  test("a closed PR leaves too, and a later review comes back with a link to the PR", () => {
    const closed = landing({ state: "closed" });
    const round2 = review({ thread_id: "t", round: 2, latest_review_id: "t_r2" });
    const rows = inboxReviewRows({ threads: [round2], stacks: [], links: {}, pulls: [], landed: [closed] });
    expect(rows.map((r) => [r.id, r.move, r.landed.map((l) => [l.state, l.url])])).toEqual([["t", "on_you", [["closed", closed.url]]]]);
  });

  test("a later review the person approved has nothing left to land: it never reads Ready to land", () => {
    const round2 = review({ thread_id: "t", round: 2, latest_review_id: "t_r2", source: { kind: "pr", pr: { url: landing().url } }, ...approved("t") });
    expect(inboxReviewRows({ threads: [round2], stacks: [], links: {}, pulls: [], landed: [landing()] })).toEqual([]);
  });

  test("a clock a few minutes fast does not make a review sent before the merge look newer; a later one by an hour is", () => {
    const of = (reviewedAt: string) => inboxReviewLandingOf(landing(), "t", { latest_review_id: "t_r1", reviewed_at: reviewedAt });
    expect(of("2026-11-04T12:03:00.000Z").through_review).toBe("t_r1");
    expect(of("2026-11-04T13:00:00.000Z").through_review).toBeNull();
  });

  test("the record compares reviews by id: a new review counts however the clocks disagree", () => {
    // By this machine's clock the new review is older than the merge.
    const thread = review({ thread_id: "t", round: 2, latest_review_id: "t_r2", reviewed_at: "2026-11-04T11:00:00.000Z" });
    expect(inboxReviewRows({ threads: [thread], stacks: [], links: {}, pulls: [], landed: [landing()] }).map((r) => r.id)).toEqual(["t"]);
  });

  test("a PR seen merged is recorded once, against the review it was first seen with; seen open again it is forgotten", () => {
    const threads = [review({ thread_id: "t" })];
    const pull = merged();
    const links = { [pull.key]: link("t", "owner") };
    const first = inboxReviewLandingChanges({ threads, pulls: [pull], links, landed: [] });
    expect(first.record.map((l) => [l.key, l.thread_id, l.through_review])).toEqual([[pull.key, "t", "t_r1"]]);
    expect(inboxReviewLandingChanges({ threads: [review({ thread_id: "t", latest_review_id: "t_r2" })], pulls: [pull], links, landed: first.record }).record).toEqual([]);
    const reopened = pr({ number: 10, head: "feature" });
    expect(inboxReviewLandingChanges({ threads, pulls: [reopened], links, landed: first.record }).forget).toEqual([pull.key]);
  });

  test("Curating only while someone can: an ended agent hands the PR back to its own row, not reviewed", () => {
    const pull = pr({ number: 412 });
    const stacks = inboxPullStacks([pull]);
    const link = (agent: InboxPullLink["agent"]): InboxPullLink => ({ via: "owner", thread_id: "t", thread_subject: null, project_id: "p", agent, last: null, guide: null } as InboxPullLink);
    const rowsOf = (agent: InboxPullLink["agent"]) => inboxReviewRows({ threads: [], stacks, links: { [pull.key]: link(agent) }, pulls: [pull] });
    const live = { host: "claude-code", session: "s", name: null };
    expect(rowsOf(live).map((r) => [r.reviewed, r.reason])).toEqual([[true, "curating"]]);
    const rows = rowsOf({ ...live, ended: true });
    expect(rows.length).toBe(1);
    expect(rows[0]!.reviewed).toBe(false);
    expect(rows[0]!.reason).not.toBe("curating");
    // A review already there is not curating: an ended agent doesn't take it off the page.
    const reviewed = inboxReviewRows({ threads: [review({ thread_id: "t" })], stacks, links: { [pull.key]: link({ ...live, ended: true }) }, pulls: [pull] });
    expect(reviewed[0]!.reviewed).toBe(true);
  });

  test("a thread with a PR off the list and no record stays: it may be open (a teammate's stack, its bottom merged)", () => {
    const owners = new Map([[landing().key, { thread_id: "t" }], ["github.com/northwind/billing-svc#999", { thread_id: "t" }]]);
    const rows = inboxReviewRows({ threads: [review({ thread_id: "t" })], stacks: [], links: {}, pulls: [], landed: [landing()], owners });
    expect(rows.map((r) => r.id)).toEqual(["t"]);
    expect(inboxReviewRows({ threads: [review({ thread_id: "t" })], stacks: [], links: {}, pulls: [], landed: [landing(), landing({ key: "github.com/northwind/billing-svc#999", number: 999 })], owners })).toEqual([]);
  });

  test("two threads on one PR each get a record, against their own review", () => {
    const pull = merged();
    const first = inboxReviewLandingChanges({ threads: [review({ thread_id: "a", source: { kind: "pr", pr: { url: pull.url } } })], pulls: [pull], links: { [pull.key]: link("a") }, landed: [] }).record;
    const second = inboxReviewLandingChanges({ threads: [review({ thread_id: "b", source: { kind: "pr", pr: { url: pull.url } } })], pulls: [pull], links: { [pull.key]: link("b") }, landed: first }).record;
    expect(second.map((l) => l.thread_id)).toEqual(["b"]);
  });

  test("an approved local review on another branch, in a thread with an old landing, reads Ready to land", () => {
    const local = review({ thread_id: "t", latest_review_id: "t_r2", source: { kind: "local", branch: "other" }, ...approved("t") });
    expect(inboxReviewRows({ threads: [local], stacks: [], links: {}, pulls: [], landed: [landing()] }).map((r) => [r.id, r.move])).toEqual([["t", "ready"]]);
    const ofIt = review({ thread_id: "t", latest_review_id: "t_r2", source: { kind: "local", branch: "feature" }, ...approved("t") });
    expect(inboxReviewRows({ threads: [ofIt], stacks: [], links: {}, pulls: [], landed: [landing()] })).toEqual([]);
  });

  test("a reopened PR's record no longer hides its thread", () => {
    const open = pr({ number: 10, head: "feature" });
    const rows = inboxReviewRows({ threads: [review({ thread_id: "t" })], stacks: inboxPullStacks([open]), links: { [open.key]: link("t", "owner") }, pulls: [open], landed: [landing()] });
    expect(rows.map((r) => r.id)).toEqual(["t"]);
  });
});


describe("New review on local changes", () => {
  const start = { host: "claude-code", project_id: "prj_1", at: "2026-11-04T10:00:00.000Z" };

  test("a Send's review field is taken only when it says what it reviews; refs that aren't short strings are dropped, the ask defaults to a guided review", () => {
    expect(inboxReviewStartOf({ kind: "local", changes: "last", branch: "main", base: "main", ask: "custom" }, start)).toMatchObject({ changes: "last", branch: "main", ask: "custom", project_id: "prj_1" });
    expect(inboxReviewStartOf({ kind: "local", changes: "branch", branch: 7, base: "x".repeat(201) }, start)).toMatchObject({ branch: null, base: null, ask: "guide" });
    expect(inboxReviewStartOf({ kind: "local", changes: "uncommitted", branch: null, base: null, ask: "picture_it" }, start)).toMatchObject({ ask: "picture_it" });
    for (const bad of [null, "local", {}, { kind: "pr", changes: "last" }, { kind: "local", changes: "everything" }]) expect(inboxReviewStartOf(bad, start)).toBeNull();
  });

  test("its thread has a row, With your agents and curating, before any review; once the review arrives it is that one row, On you, still knowing what was asked", () => {
    const begun = inboxReviewStartOf({ kind: "local", changes: "uncommitted", branch: "main", base: "main" }, start)!;
    const started = new Map([["t_new", begun]]);
    const before = inboxReviewRows({ threads: [], stacks: [], links: {}, started });
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ id: "t_new", thread_id: "t_new", reviewed: true, review: null, move: "agents", reason: "curating", started: begun, updated_at: begun.at });
    // Its agent ended before any card: curated by no one, so no row. A card that did arrive keeps its row.
    expect(inboxReviewRows({ threads: [], stacks: [], links: {}, started, ended: () => true })).toEqual([]);
    expect(inboxReviewRows({ threads: [review({ thread_id: "t_new" })], stacks: [], links: {}, started, ended: () => true })).toHaveLength(1);
    const after = inboxReviewRows({ threads: [review({ thread_id: "t_new" })], stacks: [], links: {}, started });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ move: "on_you", reason: "review_ready", started: begun });
  });

  test("the person's own comments sent (`comments`): no review asked for, so nobody is curating; With your agents as after an answer, until a review comes or the agent ends", () => {
    const begun = inboxReviewStartOf({ kind: "local", changes: "last", branch: "main", base: "main", ask: "comments" }, start)!;
    expect(begun.ask).toBe("comments");
    // Only a local review carries the person's comments: a link's unknown ask is still a guided review.
    expect(inboxReviewStartOf({ kind: "link", url: "https://github.com/northwind/payments/pull/231", title: "", mine: true, ask: "comments" }, start)?.ask).toBe("guide");
    const started = new Map([["t_mine", begun]]);
    const before = inboxReviewRows({ threads: [], stacks: [], links: {}, started });
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ move: "agents", reason: "feedback_sent", review: null, started: begun });
    expect(inboxReviewRows({ threads: [], stacks: [], links: {}, started, ended: () => true })).toEqual([]);
    // A review the agent sends anyway is the person's to read, as any review.
    expect(inboxReviewRows({ threads: [review({ thread_id: "t_mine" })], stacks: [], links: {}, started })[0]).toMatchObject({ move: "on_you", reason: "review_ready" });
  });

  test("a patch's size counts files and the lines in its hunks, never a file's own --- and +++ lines, and a changed line that looks like one", () => {
    const patch = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,2 +1,2 @@", " same", "-old", "+new", "--- looks like a header", "diff --git a/new b/new", "new file mode 100644", "--- /dev/null", "+++ b/new", "@@ -0,0 +1 @@", "+only"].join("\n");
    expect(inboxReviewPatchSize(patch)).toEqual({ files: 2, additions: 2, deletions: 2 });
    expect(inboxReviewPatchSize("")).toEqual({ files: 0, additions: 0, deletions: 0 });
  });
});

describe("a pull request link", () => {
  test("a web address or owner/repo#123 is that PR, on its own host; the rest of the address doesn't matter", () => {
    const of = (text: string) => inboxReviewLinkOf(text) as { url: string; ref: { key: string; platform: string } };
    expect(of("  northwind/payments#231 ")).toMatchObject({ url: "https://github.com/northwind/payments/pull/231", ref: { key: "github.com/northwind/payments#231", platform: "github" } });
    expect(of("https://github.com/northwind/payments/pull/231/files?diff=split").url).toBe("https://github.com/northwind/payments/pull/231");
    expect(of("https://gitlab.example.com/group/sub/app/-/merge_requests/9").ref).toMatchObject({ key: "gitlab.example.com/group/sub/app#9:pull", platform: "gitlab" });
    expect(of("https://ghe.corp.example/o/r/pull/4").ref.key).toBe("ghe.corp.example/o/r#4");
  });

  test("Bitbucket and hosts it can't read say so; anything else isn't a link", () => {
    // The key is the list's own, so a listed PR is found whatever its capitals; and what reads as a flag isn't a link.
    const of = (text: string) => inboxReviewLinkOf(text) as { ref: { key: string } };
    expect(of("https://gitlab.com/Northwind/Ledger/-/merge_requests/61").ref.key).toBe("gitlab.com/northwind/ledger#61:pull");
    expect(of("Acme/Caps#8").ref.key).toBe(of("acme/caps#8").ref.key);
    for (const text of ["https://--hostname/o/r/pull/1", "https://github.com/-o/r/pull/1", "https://github.com/o/-r/pull/1", "-o/r#1"]) expect(inboxReviewLinkOf(text)).toBeNull();
    expect(inboxReviewLinkOf("https://bitbucket.org/acme/mobile/pull-requests/88")).toEqual({ unsupported: "bitbucket" });
    expect(inboxReviewLinkOf("https://dev.azure.com/o/p/_git/r/pullrequest/5")).toEqual({ unsupported: "host" });
    for (const text of ["", "retries", "https://github.com/northwind/payments", "file:///etc/pull/1", "o/r#x"]) expect(inboxReviewLinkOf(text)).toBeNull();
  });

  test("a Send's link start keeps the PR named by its own address, whatever else it says", () => {
    const where = { host: "pi", project_id: "p", at: "2026-11-05T10:00:00.000Z" };
    const start = inboxReviewStartOf({ kind: "link", url: "https://github.com/northwind/payments/pull/231", title: "Idempotent refunds", mine: true, ask: "custom", key: "github.com/other/repo#1", number: 1 }, where);
    expect(start).toMatchObject({ kind: "link", ask: "custom", pull: { key: "github.com/northwind/payments#231", number: 231, title: "Idempotent refunds", mine: true } });
    expect(inboxReviewStartOf({ kind: "link", url: "https://example.com/not-a-pull" }, where)).toBeNull();
    expect(inboxReviewStartOf({ kind: "link" }, where)).toBeNull();
  });
});

/**
 * The thread-pulls reader's facts for Fallen behind (packages/shared/inbox/behind.ts): a conflict, the head commit's
 * time, and the latest changes-requested review, from the same one `gh api graphql` per repository it already ran.
 * The forge is a stand-in runner: no gh runs.
 *
 * What regresses: a second gh call per PR for these facts (the reader's cost grows with every thread), a fact the
 * forge did not give read as "no conflict" or "pushed long ago" (unknown must stay unknown), and a failed read whose
 * old facts still count as current.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createThreadPullStates, githubThreadPullRead } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const BY = { kind: "agent" as const, session: "ses_a", host: "claude-code", name: "Claude Code" };

/** GitHub's node for one PR, as the batch query asks for it. */
const node = (over: Record<string, unknown> = {}) => ({
  state: "OPEN",
  isDraft: false,
  title: "Retry the ledger export",
  baseRefName: "main",
  headRefName: "retry",
  reviewDecision: "CHANGES_REQUESTED",
  mergeable: "CONFLICTING",
  mergeStateStatus: "DIRTY",
  reviews: { nodes: [{ submittedAt: "2026-11-29T08:00:00Z" }] },
  commits: { nodes: [{ commit: { committedDate: "2026-11-28T17:30:00Z", statusCheckRollup: { state: "SUCCESS" } } }] },
  ...over,
});

describe("githubThreadPullRead: Fallen behind's facts", () => {
  test("a conflict, the head commit's time and the latest changes request", () => {
    expect(githubThreadPullRead(node())?.signals).toEqual({ conflict: true, pushedAt: "2026-11-28T17:30:00Z", changesRequestedAt: "2026-11-29T08:00:00Z" });
    expect(githubThreadPullRead(node({ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }))?.signals?.conflict).toBe(false);
  });

  test("what GitHub did not say stays unknown", () => {
    const read = githubThreadPullRead(node({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", reviews: { nodes: [] }, commits: { nodes: [] } }));
    expect(read?.signals).toEqual({ conflict: null, pushedAt: null, changesRequestedAt: null });
  });
});

describe("the reader's cost", () => {
  test("one gh call per repository carries every PR's facts; a failed read keeps none of them current", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-behind-"));
    roots.push(dir);
    let now = Date.parse("2026-11-30T12:00:00.000Z");
    const store = InboxStore.open(dir, { now: () => new Date(now) });
    const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the PRs.", subject: "Ledger export" }).message.id;
    const calls: string[][] = [];
    let fail = false;
    const run = async (_cli: string, args: string[]) => {
      if (args[0] !== "api") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account charlie (keyring)\n", exitCode: 0 };
      calls.push(args);
      if (fail) return { stdout: "", stderr: "gh: timed out", exitCode: 1, timedOut: true };
      const numbers = [...args.join(" ").matchAll(/n(\d+): pullRequest/g)].map((m) => Number(m[1]));
      const repository = Object.fromEntries(numbers.map((n) => [`n${n}`, node(n === 2 ? { mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", reviews: { nodes: [] } } : {})]));
      return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
    };
    const reader = createThreadPullStates({ store, run: run as never, now: () => now });
    const parsed = parseInboxThreadPullRefs(["acme/ledger#1", "acme/ledger#2", "acme/ledger#3"], "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by: BY });
    await reader.refresh(store.allThreadPulls());
    await settle();

    expect(calls).toHaveLength(1);
    const query = calls[0]!.join(" ");
    for (const field of ["mergeable", "mergeStateStatus", "reviews(last: 1, states: CHANGES_REQUESTED)", "committedDate", "statusCheckRollup"]) expect(query).toContain(field);
    expect(reader.live("github.com/acme/ledger#1")).toMatchObject({ review: "changes_requested", signals: { conflict: true, pushedAt: "2026-11-28T17:30:00Z", changesRequestedAt: "2026-11-29T08:00:00Z" } });
    expect(reader.live("github.com/acme/ledger#2")?.signals?.conflict).toBe(false);

    // Every later read fails: the facts are no longer current.
    fail = true;
    now += 60 * 60_000;
    await reader.refresh(store.allThreadPulls(), { refresh: true, retry: true });
    await settle();
    const after = reader.live("github.com/acme/ledger#1");
    expect(after?.problem).toBeDefined();
    expect(after?.signals ?? null).toBeNull();
  });
});

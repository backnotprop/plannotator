/**
 * What a thread's PR shows when its reads fail, and what it takes from another thread that holds the same PR
 * (inbox-thread-pulls.ts, `borrow`). The forge is a stand-in runner: no gh runs.
 *
 * The failures these guard: a PR known merged on one thread read again, and shown unknown, on another thread (across a
 * failed read, a restart and an agent's first read_thread); a failed read whose old checks an agent or Grid takes as
 * current, or that the window's card loses beside its problem; a closed state taken from another thread that stops the
 * one read a reopened PR needs; a copy written on every view; a same-numbered PR in another repo or on another host
 * taken as this one; an issue number re-read every minute it is viewed; a rate-limit answer that is read into again
 * before its hold ends; and a PR added while reads fail that is not read once they work again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { inboxThreadPullsSummary, parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { registerInboxThreadPullsTool, threadPullsText } from "./inbox-mcp-pulls";
import { createThreadPullStates, threadPullsAnswer } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const BY = { kind: "agent" as const, session: "ses_a", host: "claude-code", name: "Claude Code" };
const DAY = 24 * 60 * 60_000;

type Mode = "ok" | "rate" | "failed";
type Node = { state: "OPEN" | "MERGED" | "CLOSED"; isDraft?: boolean; checks?: "SUCCESS" | "FAILURE" };
type Result = { content: { text: string }[]; structuredContent?: { pulls?: { ref: string; state: string; checks?: string }[] } };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-kept-"));
  roots.push(dir);
  const t0 = Date.parse("2026-11-08T10:00:00.000Z");
  let now = t0;
  const open = () => InboxStore.open(dir, { now: () => new Date(now) });
  let store = open();
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  const first = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the retry PR.", subject: "Invoice retries" }).message.id;
  const second = store.sendMessage({ project_id: project.id, author: AGENT, body: "Follow-up.", subject: "Invoice retries, part two" }).message.id;
  let mode: Mode = "ok";
  const nodes = new Map<number, Node>();
  /** Numbers that are issues on GitHub: the pullRequest alias answers null. */
  const issues = new Set<number>();
  const calls: string[][] = [];
  const run = async (cli: string, args: string[]) => {
    calls.push([cli, ...args]);
    if (args[0] === "auth") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account dana (keyring)\n", exitCode: 0 };
    if (mode === "rate") return { stdout: "", stderr: "GraphQL: API rate limit exceeded for user ID 1. (HTTP 403)\n", exitCode: 1 };
    if (mode === "failed") return { stdout: "", stderr: 'Post "https://api.github.com/graphql": dial tcp: no route to host\n', exitCode: 1 };
    const repository: Record<string, unknown> = {};
    for (const m of args.join(" ").matchAll(/n(\d+): pullRequest/g)) {
      const n = Number(m[1]);
      if (issues.has(n)) {
        repository[`n${n}`] = null;
        continue;
      }
      const node = nodes.get(n) ?? { state: "OPEN" };
      repository[`n${n}`] = {
        state: node.state,
        isDraft: node.isDraft === true,
        title: `PR ${n}`,
        baseRefName: "main",
        headRefName: `b${n}`,
        reviewDecision: null,
        commits: { nodes: node.checks ? [{ commit: { statusCheckRollup: { state: node.checks } } }] : [] },
      };
    }
    return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
  };
  let states = createThreadPullStates({ store, run: run as never, now: () => now });
  let writes = 0;
  /** Count the state records the store writes (a call that changes nothing writes none). */
  const counted = () => {
    const s = store;
    const set = s.setThreadPullState.bind(s);
    s.setThreadPullState = (...args) => {
      const record = set(...args);
      if (record) writes++;
      return record;
    };
  };
  counted();
  const add = (thread: string, ...values: string[]) => {
    const parsed = parseInboxThreadPullRefs(values, "add");
    if ("error" in parsed) throw new Error(parsed.error);
    return store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by: BY }).added;
  };
  const reads = () => calls.filter((c) => c[1] === "api").length;
  /** A window's view of a thread at `ms` after the start (older than 30 s is read), let land. */
  const viewAt = async (thread: string, ms: number) => {
    now = t0 + ms;
    await states.refresh(store.threadPulls(thread), { refresh: true });
    await settle();
  };
  const stateOn = (thread: string) => store.threadPulls(thread).map((pull) => pull.state);
  /** What read_thread says of a thread's PRs, with the Inbox's own reader (its read behind the answer runs too). */
  const text = (thread: string) => threadPullsText({ store, pulls: states }, thread, null);
  /** The `thread_pulls` tool's answer for a thread (a list: nothing changes). */
  const tool = async (thread: string): Promise<Result> => {
    let handler: ((input: Record<string, unknown>) => Promise<Result>) | null = null;
    const fake = { registerTool: (_name: string, _config: unknown, run: typeof handler) => (handler = run) } as unknown as McpServer;
    registerInboxThreadPullsTool(fake, { store, pulls: states, now: () => now });
    return handler!({ thread_id: thread });
  };
  /** Grid's row summary of a thread (the list route passes the reader's `live`). */
  const grid = (thread: string) => inboxThreadPullsSummary(store.threadPulls(thread), states.live)?.items ?? [];
  /** The window's thread card. */
  const card = (thread: string) => threadPullsAnswer(store, states, thread, now).pulls;
  /** The Inbox restarts: the store is opened again from its files, and the reader starts with nothing in memory. */
  const restart = () => {
    store = open();
    counted();
    states = createThreadPullStates({ store, run: run as never, now: () => now });
  };
  return {
    first,
    second,
    nodes,
    issues,
    add,
    reads,
    viewAt,
    stateOn,
    text,
    tool,
    grid,
    card,
    restart,
    writes: () => writes,
    states: () => states,
    store: () => store,
    setMode: (m: Mode) => (mode = m),
    at: (ms: number) => (now = t0 + ms),
  };
}

describe("a thread's PR keeps its last known state", () => {
  test("merged on one thread is merged on another at once, across a failed read and a restart, and never read again", async () => {
    const w = world();
    w.nodes.set(7, { state: "MERGED" });
    w.add(w.first, "o/r#7");
    await w.viewAt(w.first, 0);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    expect(w.reads()).toBe(1);

    // The account is rate limited when an agent puts the same PR on its follow-up thread.
    w.setMode("rate");
    w.at(10 * 60_000);
    const added = w.add(w.second, "o/r#7");
    await w.states().refresh(added);
    await settle();
    expect(w.stateOn(w.second)).toEqual(["merged"]);
    // It keeps the time it was read on the first thread.
    expect(w.store().threadPulls(w.second)[0]!.read_at).toBe(w.store().threadPulls(w.first)[0]!.read_at);
    await w.viewAt(w.second, 11 * 60_000);
    expect(w.reads()).toBe(1);
    expect(w.text(w.second)[1]).toStartWith("- o/r#7 merged · added by ");

    w.restart();
    await w.viewAt(w.first, 20 * 60_000);
    await w.viewAt(w.second, 21 * 60_000);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    expect(w.stateOn(w.second)).toEqual(["merged"]);
    expect(w.reads()).toBe(1);
  });

  test("a coupling left unknown before the fix takes merged from the other thread on its next view, with no read", async () => {
    const w = world();
    w.nodes.set(7, { state: "MERGED" });
    w.add(w.first, "o/r#7");
    await w.viewAt(w.first, 0);
    // Put on while no reader ran (an older Inbox): stored unknown.
    w.add(w.second, "o/r#7");
    expect(w.stateOn(w.second)).toEqual(["unknown"]);
    w.setMode("rate");
    w.restart();
    await w.viewAt(w.second, 60 * 60_000);
    expect(w.stateOn(w.second)).toEqual(["merged"]);
    expect(w.reads()).toBe(1);
  });

  test("an agent's first read_thread of a new coupling already says merged, and the copy is written once", async () => {
    const w = world();
    w.nodes.set(7, { state: "MERGED" });
    w.add(w.first, "o/r#7");
    await w.viewAt(w.first, 0);
    const before = w.writes();
    // No view and no refresh: the coupling is stored unknown when the agent reads the thread.
    w.add(w.second, "o/r#7");
    w.at(10 * 60_000);
    expect(w.text(w.second)[1]).toStartWith("- o/r#7 merged · added by ");
    expect((await w.tool(w.second)).structuredContent?.pulls?.[0]?.state).toBe("merged");
    for (let i = 1; i <= 4; i++) {
      await w.viewAt(w.second, 10 * 60_000 + i * 60_000);
      w.text(w.second);
    }
    await settle();
    expect(w.writes() - before).toBe(1);
    expect(w.reads()).toBe(1);
  });

  test("a draft taken from another thread while reads fail is written once, however often it is viewed", async () => {
    const w = world();
    w.nodes.set(5, { state: "OPEN", isDraft: true });
    w.add(w.first, "o/r#5");
    await w.viewAt(w.first, 0);
    w.setMode("rate");
    w.add(w.second, "o/r#5");
    const before = w.writes();
    for (let i = 1; i <= 5; i++) await w.viewAt(w.second, 6 * 60_000 + i * 20 * 60_000);
    expect(w.stateOn(w.second)).toEqual(["draft"]);
    expect(w.writes() - before).toBe(1);
  });

  test("a same-numbered PR in another repo or on another host takes nothing from this one", async () => {
    const w = world();
    w.nodes.set(8, { state: "MERGED" });
    w.add(w.first, "o/r#8");
    await w.viewAt(w.first, 0);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    w.setMode("rate");
    w.add(w.second, "o/other#8", "https://gitlab.com/o/r/-/merge_requests/8");
    await w.viewAt(w.second, 6 * 60_000);
    expect(w.stateOn(w.second)).toEqual(["unknown", "unknown"]);
    expect(w.text(w.second).slice(1).every((line) => line.includes(" state unknown · "))).toBe(true);
  });

  test("a closed PR another thread saw long ago, since reopened, added to a new thread is read once, and both read open", async () => {
    const w = world();
    w.nodes.set(9, { state: "CLOSED" });
    w.add(w.first, "o/r#9");
    await w.viewAt(w.first, 0);
    expect(w.stateOn(w.first)).toEqual(["closed"]);
    expect(w.reads()).toBe(1);

    // Ten days on, #9 is reopened and an agent puts it on a new thread.
    w.nodes.set(9, { state: "OPEN" });
    w.at(10 * DAY);
    const added = w.add(w.second, "o/r#9");
    await w.states().refresh(added);
    await settle();
    expect(w.reads()).toBe(2);
    expect(w.stateOn(w.second)).toEqual(["open"]);
    expect(w.stateOn(w.first)).toEqual(["open"]);
  });

  test("a closed state taken from another thread still gets the read an unknown one gets when that read fails first", async () => {
    const w = world();
    w.nodes.set(9, { state: "CLOSED" });
    w.add(w.first, "o/r#9");
    await w.viewAt(w.first, 0);
    w.nodes.set(9, { state: "OPEN" });
    w.setMode("failed");
    w.at(10 * DAY);
    await w.states().refresh(w.add(w.second, "o/r#9"));
    await settle();
    expect(w.reads()).toBe(2);
    // Meanwhile it shows what the other thread knows.
    expect(w.stateOn(w.second)).toEqual(["closed"]);
    w.setMode("ok");
    await w.viewAt(w.second, 10 * DAY + 61_000);
    expect(w.reads()).toBe(3);
    expect(w.stateOn(w.second)).toEqual(["open"]);
    expect(w.stateOn(w.first)).toEqual(["open"]);
  });

  test("after a failed read the window's card keeps the last checks beside the problem; read_thread, thread_pulls and Grid show none", async () => {
    const w = world();
    w.nodes.set(3, { state: "OPEN", isDraft: true, checks: "SUCCESS" });
    w.add(w.first, "o/r#3");
    await w.viewAt(w.first, 0);
    expect(w.text(w.first)[1]).toStartWith("- o/r#3 draft · checks passing · added by ");
    expect(w.grid(w.first)[0]?.checks).toBe("passing");

    w.setMode("failed");
    await w.viewAt(w.first, 6 * 60_000);
    expect(w.reads()).toBe(2);
    expect(w.stateOn(w.first)).toEqual(["draft"]);
    expect(w.card(w.first)[0]).toMatchObject({ state: "draft", checks: "passing", problem: { code: "tool.failed" } });
    expect(w.text(w.first)[1]).toStartWith("- o/r#3 draft · added by ");
    const listed = (await w.tool(w.first)).structuredContent?.pulls?.[0];
    expect(listed?.state).toBe("draft");
    expect(listed?.checks).toBeUndefined();
    expect(w.grid(w.first)[0]).toMatchObject({ state: "draft", checks: null });

    w.setMode("ok");
    w.nodes.set(3, { state: "MERGED" });
    await w.viewAt(w.first, 8 * 60_000);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    expect(w.card(w.first)[0]?.problem).toBeUndefined();
  });

  test("a rate-limit answer holds the host: views inside the hold run no gh, and the card keeps the last checks", async () => {
    const w = world();
    w.nodes.set(4, { state: "OPEN", checks: "FAILURE" });
    w.add(w.first, "o/r#4");
    await w.viewAt(w.first, 0);
    w.setMode("rate");
    const t = 6 * 60_000;
    await w.viewAt(w.first, t);
    expect(w.reads()).toBe(2);
    // Every view while the hold lasts (60 s, then 120 s after a second answer in a row) runs nothing.
    await w.viewAt(w.first, t + 30_000);
    await w.viewAt(w.first, t + 59_000);
    expect(w.reads()).toBe(2);
    await w.viewAt(w.first, t + 61_000);
    expect(w.reads()).toBe(3);
    await w.viewAt(w.first, t + 122_000);
    await w.viewAt(w.first, t + 175_000);
    expect(w.reads()).toBe(3);
    expect(w.card(w.first)[0]).toMatchObject({ checks: "failing", problem: { code: "tool.rate_limited" } });
    expect(w.text(w.first)[1]).toStartWith("- o/r#4 open · added by ");
  });

  test("an issue number added as a PR is read again only every 10 minutes it is viewed, and keeps showing unknown", async () => {
    const w = world();
    w.issues.add(12);
    w.add(w.first, "o/r#12");
    await w.viewAt(w.first, 0);
    expect(w.reads()).toBe(1);
    for (const min of [1.5, 3, 5, 9]) await w.viewAt(w.first, min * 60_000);
    expect(w.reads()).toBe(1);
    await w.viewAt(w.first, 10 * 60_000 + 1_000);
    expect(w.reads()).toBe(2);
    expect(w.stateOn(w.first)).toEqual(["unknown"]);
    expect(w.text(w.first)[1]).toStartWith("- o/r#12 state unknown · added by ");
    // The person's Try again still reads it at once.
    await w.states().refresh(w.store().threadPulls(w.first), { retry: true });
    await settle();
    expect(w.reads()).toBe(3);
  });

  test("a PR added while reads fail shows what another thread knows at once, and is read once reads work again", async () => {
    const w = world();
    w.nodes.set(5, { state: "OPEN", isDraft: true });
    w.add(w.first, "o/r#5");
    await w.viewAt(w.first, 0);
    w.setMode("rate");
    w.at(6 * 60_000);
    // #5 is known (a draft) on the first thread; #6 is known nowhere.
    const added = w.add(w.second, "o/r#5", "o/r#6");
    await w.states().refresh(added);
    await settle();
    expect(w.reads()).toBe(2);
    expect(w.stateOn(w.second)).toEqual(["draft", "unknown"]);

    // The limit lifts: the next view past the hold reads both, once, in one query.
    w.setMode("ok");
    w.nodes.set(5, { state: "MERGED" });
    w.nodes.set(6, { state: "OPEN" });
    await w.viewAt(w.second, 6 * 60_000 + 30_000);
    expect(w.reads()).toBe(2);
    await w.viewAt(w.second, 6 * 60_000 + 61_000);
    expect(w.reads()).toBe(3);
    expect(w.stateOn(w.second)).toEqual(["merged", "open"]);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    await w.viewAt(w.second, 20 * 60_000);
    expect(w.reads()).toBe(4);
    await w.viewAt(w.first, 20 * 60_000);
    expect(w.reads()).toBe(4);
  });
});

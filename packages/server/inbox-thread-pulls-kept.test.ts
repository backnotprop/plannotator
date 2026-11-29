/**
 * A thread's PR keeps its last known state (inbox-thread-pulls.ts). The account's gh is shared by many agent
 * sessions and often rate limited, and on one computer many merged PRs read "state unknown" for hours, and another
 * thread said "draft · checks passing" for a PR long merged. The forge is a stand-in runner: no gh runs.
 *
 * The failures these guard: a PR known merged on one thread read again, and shown unknown, on another thread (across a
 * failed read and a restart); a failed read that drops the last known checks; a rate-limit answer that is read into
 * again before its hold ends; and a PR added while reads fail that is not read once they work again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { threadPullsText } from "./inbox-mcp-pulls";
import { createThreadPullStates } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const BY = { kind: "agent" as const, session: "ses_a", host: "claude-code", name: "Claude Code" };

type Mode = "ok" | "rate" | "failed";
type Node = { state: "OPEN" | "MERGED" | "CLOSED"; isDraft?: boolean; checks?: "SUCCESS" | "FAILURE" };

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
  const calls: string[][] = [];
  const run = async (cli: string, args: string[]) => {
    calls.push([cli, ...args]);
    if (args[0] === "auth") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account dana (keyring)\n", exitCode: 0 };
    if (mode === "rate") return { stdout: "", stderr: "GraphQL: API rate limit exceeded for user ID 1. (HTTP 403)\n", exitCode: 1 };
    if (mode === "failed") return { stdout: "", stderr: 'Post "https://api.github.com/graphql": dial tcp: no route to host\n', exitCode: 1 };
    const repository: Record<string, unknown> = {};
    for (const m of args.join(" ").matchAll(/n(\d+): pullRequest/g)) {
      const n = Number(m[1]);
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
  /** What read_thread says of a thread's PRs (no reader of its own: the text only). */
  const text = (thread: string) => threadPullsText({ store, pulls: { live: (key) => states.live(key), refresh: async () => {} } }, thread, null);
  /** The Inbox restarts: the store is opened again from its files, and the reader starts with nothing in memory. */
  const restart = () => {
    store = open();
    states = createThreadPullStates({ store, run: run as never, now: () => now });
  };
  return {
    first,
    second,
    nodes,
    add,
    reads,
    viewAt,
    stateOn,
    text,
    restart,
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

  test("a failed read keeps the last known draft and its checks; the next read that answers replaces them", async () => {
    const w = world();
    w.nodes.set(3, { state: "OPEN", isDraft: true, checks: "SUCCESS" });
    w.add(w.first, "o/r#3");
    await w.viewAt(w.first, 0);
    expect(w.text(w.first)[1]).toStartWith("- o/r#3 draft · checks passing · added by ");

    w.setMode("failed");
    await w.viewAt(w.first, 6 * 60_000);
    expect(w.reads()).toBe(2);
    expect(w.stateOn(w.first)).toEqual(["draft"]);
    const live = w.states().live("github.com/o/r#3");
    expect(live?.checks).toBe("passing");
    expect(live?.problem?.code).toBe("tool.failed");
    expect(w.text(w.first)[1]).toStartWith("- o/r#3 draft · checks passing · added by ");

    w.setMode("ok");
    w.nodes.set(3, { state: "MERGED" });
    await w.viewAt(w.first, 8 * 60_000);
    expect(w.stateOn(w.first)).toEqual(["merged"]);
    expect(w.states().live("github.com/o/r#3")?.problem).toBeUndefined();
  });

  test("a rate-limit answer holds the host: views inside the hold run no gh and keep what is known", async () => {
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
    expect(w.states().live("github.com/o/r#4")).toMatchObject({ checks: "failing", problem: { code: "tool.rate_limited" } });
    expect(w.text(w.first)[1]).toStartWith("- o/r#4 open · checks failing · added by ");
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

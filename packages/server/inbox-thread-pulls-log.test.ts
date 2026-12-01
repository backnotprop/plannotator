/**
 * Why a thread's PR is not read, where someone can find it, and reads that do
 * not stop (inbox-thread-pulls.ts, inbox-thread-pull-log.ts). On one computer
 * every PR read "state unknown" for hours and nothing said why: a failed read
 * was logged nowhere, only a window's view started a read (an agent's never
 * did), and a rate-limit answer held the host 60 s, then tried again into the
 * same burst, for hours. The forge is a stand-in runner: no gh runs.
 *
 * The failures these guard: a failed read that writes no log line, or one per
 * read; a line that carries a token or runs long; a failure that sets no
 * problem and says nothing; a rate-limit hold that never grows, never resets,
 * or that Try again cannot get through; and an agent's read that starts no
 * read, or whose words change.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { registerInboxThreadPullsTool, threadPullsText } from "./inbox-mcp-pulls";
import { createThreadPullStates } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";

type Mode = "ok" | "rate" | "failed" | "throw" | "empty";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-log-"));
  roots.push(dir);
  const t0 = Date.parse("2026-11-08T10:00:00.000Z");
  let now = t0;
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  const thread = store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the retry PR.", subject: "Invoice retries" }).message.id;
  let mode: Mode = "ok";
  const calls: string[][] = [];
  const run = async (cli: string, args: string[]) => {
    calls.push([cli, ...args]);
    if (args[0] === "auth") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account dana (keyring)\n", exitCode: 0 };
    if (mode === "throw") throw new Error("spawn failed");
    if (mode === "rate") return { stdout: "", stderr: "GraphQL: API rate limit exceeded for user ID 1. (HTTP 403)\n", exitCode: 1 };
    if (mode === "failed") return { stdout: "", stderr: `Post "https://api.github.com/graphql": proxy said no, token ${TOKEN} ${"no route to host ".repeat(40)}\n`, exitCode: 1 };
    const numbers = [...args.join(" ").matchAll(/n(\d+): pullRequest/g)].map((m) => Number(m[1]));
    const repository: Record<string, unknown> = {};
    for (const n of numbers) {
      repository[`n${n}`] = mode === "empty" ? null : { state: "OPEN", isDraft: false, title: `PR ${n}`, baseRefName: "main", headRefName: `b${n}`, reviewDecision: null, commits: { nodes: [] } };
    }
    return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
  };
  const lines: string[] = [];
  const states = createThreadPullStates({ store, run: run as never, now: () => now, log: (line) => lines.push(line) });
  const add = (...values: string[]) => {
    const parsed = parseInboxThreadPullRefs(values, "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by: { kind: "agent", session: "ses_a", host: "claude-code", name: "Claude Code" } });
  };
  const ghCalls = () => calls.filter((c) => c[1] === "api").length;
  /** A view's read at `ms` after the start (as the window's GET reads: older than 30 s), let land. */
  const readAt = async (ms: number, retry = false) => {
    now = t0 + ms;
    await states.refresh(store.threadPulls(thread), { refresh: true, ...(retry ? { retry } : {}) });
    await settle();
  };
  /** The PR numbers the last gh read asked for. */
  const lastRead = () => [...(calls.filter((c) => c[1] === "api").at(-1) ?? []).join(" ").matchAll(/n(\d+): pullRequest/g)].map((m) => Number(m[1]));
  return { store, thread, states, lines, add, ghCalls, lastRead, readAt, setMode: (m: Mode) => (mode = m), advance: (ms: number) => (now += ms) };
}

describe("the Inbox's log line for a PR not read", () => {
  test("a problem appearing writes one line, the same problem again none, and its clearing one; no token in it, and bounded", async () => {
    const w = world();
    w.add("o/r#1");
    w.setMode("failed");
    await w.readAt(0);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatch(/^Inbox: PR o\/r#1 on github\.com not read: tool\.failed; exit 1 after \d+ ms: "Post /);
    expect(w.lines[0]).not.toContain(TOKEN);
    expect(w.lines[0]).not.toContain("ghp_");
    expect(w.lines[0]!.length).toBeLessThanOrEqual(420);
    // Read again past the failure's hold, failing the same way: nothing new to say.
    await w.readAt(61_000);
    expect(w.ghCalls()).toBe(2);
    expect(w.lines).toHaveLength(1);
    w.setMode("ok");
    await w.readAt(122_000);
    expect(w.lines).toEqual([w.lines[0], "Inbox: PR o/r#1 on github.com read again (was tool.failed)"]);
    // Read fine again: nothing.
    await w.readAt(153_000);
    expect(w.ghCalls()).toBe(4);
    expect(w.lines).toHaveLength(2);
  });

  test("a failure that sets no problem still writes one line saying which", async () => {
    const w = world();
    w.add("o/r#1");
    w.setMode("throw");
    await w.readAt(0);
    expect(w.lines).toEqual(["Inbox: PR o/r#1 on github.com not read: no problem set (read_threw)"]);
    expect(w.states.live("github.com/o/r#1")).toBeUndefined();
    w.setMode("empty");
    await w.readAt(61_000);
    expect(w.lines[1]).toBe("Inbox: PR o/r#1 on github.com not read: no problem set (no_entry)");
    // A stored key that does not match its URL is never read, and says so.
    const [pull] = w.store.threadPulls(w.thread);
    await w.states.refresh([{ ...pull!, pull: "github.com/o/r#9" }]);
    expect(w.lines[2]).toBe("Inbox: PR o/r#9 on github.com not read: no problem set (key_mismatch)");
    expect(w.lines).toHaveLength(3);
  });
});

describe("a rate-limit answer's hold", () => {
  test("grows 60 s, 120 s, 240 s with each answer in a row, and a read that gets through starts it at 60 s again", async () => {
    const w = world();
    w.add("o/r#1");
    w.setMode("rate");
    await w.readAt(0);
    expect(w.ghCalls()).toBe(1);
    // Held 60 s: read again just after.
    await w.readAt(60_001);
    expect(w.ghCalls()).toBe(2);
    // Held 120 s now (to 180.001 s): a read at 121 s runs nothing, one past it does.
    await w.readAt(121_000);
    expect(w.ghCalls()).toBe(2);
    expect(w.states.live("github.com/o/r#1")?.problem?.code).toBe("tool.rate_limited");
    await w.readAt(181_001);
    expect(w.ghCalls()).toBe(3);
    // Held 240 s (to 421.001 s).
    await w.readAt(242_000);
    await w.readAt(360_000);
    expect(w.ghCalls()).toBe(3);
    w.setMode("ok");
    await w.readAt(422_000);
    expect(w.ghCalls()).toBe(4);
    expect(w.store.threadPulls(w.thread)[0]!.state).toBe("open");
    // Limited again: 60 s, not 480 s.
    w.setMode("rate");
    await w.readAt(453_000);
    expect(w.ghCalls()).toBe(5);
    await w.readAt(513_001);
    expect(w.ghCalls()).toBe(6);
    // One line per change of the hold, each with its length; the clearing one between.
    expect(w.lines.map((line) => /hold (\d+) s/.exec(line)?.[1] ?? line)).toEqual([
      "60",
      "120",
      "240",
      "Inbox: PR o/r#1 on github.com read again (was tool.rate_limited)",
      "60",
      "120",
    ]);
    expect(w.lines[0]).toMatch(/^Inbox: PR o\/r#1 on github\.com not read: tool\.rate_limited \(hold 60 s\); exit 1 after \d+ ms: "GraphQL: API rate limit exceeded/);
  });

  test("the card offers Try again, held or just answered, and the person's Try again reads through the hold once", async () => {
    const w = world();
    w.add("o/r#1");
    w.setMode("rate");
    await w.readAt(0);
    expect(w.ghCalls()).toBe(1);
    expect(w.states.live("github.com/o/r#1")?.problem).toMatchObject({ code: "tool.rate_limited", retry: true });
    // Limited again: held 120 s (to 180.001 s). Reopening the thread in the hold runs nothing, and still offers it.
    await w.readAt(60_001);
    expect(w.ghCalls()).toBe(2);
    await w.readAt(121_000);
    expect(w.ghCalls()).toBe(2);
    expect(w.states.live("github.com/o/r#1")?.problem).toMatchObject({ code: "tool.rate_limited", retry: true });
    w.setMode("ok");
    await w.readAt(130_000, true);
    expect(w.ghCalls()).toBe(3);
    expect(w.store.threadPulls(w.thread)[0]!.state).toBe("open");
  });
});

describe("an agent's read of the thread", () => {
  test("starts the read the thread list's would, behind its answer, under the same limits; its words do not change", async () => {
    const w = world();
    w.add("o/r#1");
    const context = { store: w.store, pulls: w.states };
    // What an agent reads with no reader behind it (states as stored, nothing read).
    const stored = threadPullsText({ store: w.store }, w.thread, "ses_a");
    const text = threadPullsText(context, w.thread, "ses_a");
    expect(text).toEqual(stored);
    expect(text.join("\n")).toContain("state unknown");
    // Never waited on: nothing ran while the answer was built.
    expect(w.ghCalls()).toBe(0);
    await settle();
    expect(w.ghCalls()).toBe(1);
    expect(w.store.threadPulls(w.thread)[0]!.state).toBe("open");
    // Read fine within 5 min: an agent's read never reads it again (an open thread's would after 30 s).
    w.advance(60_000);
    threadPullsText(context, w.thread, "ses_a");
    await settle();
    w.advance(200_000);
    threadPullsText(context, w.thread, "ses_a");
    await settle();
    expect(w.ghCalls()).toBe(1);
    // A PR just added and never read is read at once.
    w.add("o/r#2");
    threadPullsText(context, w.thread, "ses_a");
    await settle();
    expect(w.ghCalls()).toBe(2);
    expect(w.lastRead()).toEqual([2]);
    expect(w.store.threadPulls(w.thread).map((p) => p.state)).toEqual(["open", "open"]);
    // The thread_pulls tool's read starts it too, once o/r#1's read is older than 5 min: only that one is read.
    let handler: ((input: Record<string, unknown>) => Promise<unknown>) | null = null;
    registerInboxThreadPullsTool({ registerTool: (_n: string, _c: unknown, h: typeof handler) => (handler = h) } as unknown as McpServer, context);
    w.advance(45_000);
    await handler!({ thread_id: w.thread, agent_session: "ses_a" });
    await settle();
    expect(w.ghCalls()).toBe(3);
    expect(w.lastRead()).toEqual([1]);
  });
});

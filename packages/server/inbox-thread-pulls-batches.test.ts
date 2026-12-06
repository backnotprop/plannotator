/**
 * How the thread-pulls reader (inbox-thread-pulls.ts) asks GitHub about many PRs of one repository when GitHub is
 * slow. The forge is a stand-in runner: no gh runs.
 *
 * The failures these guard: one query for every PR of a repository that passes the deadline and fails them all
 * together (and again on every next try); more gh at once than the cap; a read that timed out showing a known PR as
 * anything but what it was; and a timed-out PR that is not read again a minute later, or is read again sooner.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { CARD_MARKS_MAX_CONCURRENT } from "./inbox-card-marks";
import { createThreadPullStates, threadPullsAnswer, THREAD_PULLS_BATCH } from "./inbox-thread-pulls";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" };
const BY = { kind: "agent" as const, session: "ses_a", host: "claude-code", name: "Claude Code" };
const TIMED_OUT = { stdout: "", stderr: "gh: timed out", exitCode: 1, timedOut: true };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-pulls-batches-"));
  roots.push(dir);
  const t0 = Date.parse("2026-11-08T10:00:00.000Z");
  let now = t0;
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  // A thread holds at most 20 PRs: the list reads every thread's together, so ten PRs per thread.
  const threads = Array.from({ length: 5 }, (_, i) => store.sendMessage({ project_id: project.id, author: AGENT, body: "Opened the PRs.", subject: `Invoice retries ${i + 1}` }).message.id);
  /** GitHub's state of each number; any other number is an open PR. */
  const states = new Map<number, "OPEN" | "DRAFT" | "MERGED">();
  /** A query that asks about one of these numbers times out. */
  const slow = new Set<number>();
  /** The numbers each graphql query asked about, in order. */
  const queries: number[][] = [];
  let inFlight = 0;
  let mostAtOnce = 0;
  const run = async (_cli: string, args: string[]) => {
    if (args[0] !== "api") return { stdout: "", stderr: "github.com\n  ✓ Logged in to github.com account dana (keyring)\n", exitCode: 0 };
    const numbers = [...args.join(" ").matchAll(/n(\d+): pullRequest/g)].map((m) => Number(m[1]));
    queries.push(numbers);
    inFlight++;
    mostAtOnce = Math.max(mostAtOnce, inFlight);
    // Each query takes a few ms of real time, so queries that may overlap do.
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    if (numbers.some((n) => slow.has(n))) return TIMED_OUT;
    const repository: Record<string, unknown> = {};
    for (const n of numbers) {
      const state = states.get(n) ?? "OPEN";
      repository[`n${n}`] = { state: state === "DRAFT" ? "OPEN" : state, isDraft: state === "DRAFT", title: `PR ${n}`, baseRefName: "main", headRefName: `b${n}`, reviewDecision: null, commits: { nodes: [] } };
    }
    return { stdout: JSON.stringify({ data: { repository } }), stderr: "", exitCode: 0 };
  };
  const reader = createThreadPullStates({ store, run: run as never, now: () => now });
  /** PRs #1..#count, ten to a thread. */
  const add = (count: number) => {
    for (let first = 1; first <= count; first += 10) {
      const parsed = parseInboxThreadPullRefs(Array.from({ length: Math.min(10, count - first + 1) }, (_, i) => `acme/billing#${first + i}`), "add");
      if ("error" in parsed) throw new Error(parsed.error);
      store.changeThreadPulls({ thread_id: threads[(first - 1) / 10]!, add: parsed.refs, by: BY });
    }
  };
  /** The list's read of every thread's PRs at `ms` after the start (inbox.ts), let land. */
  const roundAt = async (ms: number) => {
    now = t0 + ms;
    await reader.refresh(store.allThreadPulls());
    await settle();
  };
  const threadOf = (n: number) => threads[Math.floor((n - 1) / 10)]!;
  const stateOf = (n: number) => store.threadPulls(threadOf(n)).find((pull) => pull.pull.endsWith(`#${n}`))!.state;
  const problemOf = (n: number) => threadPullsAnswer(store, reader, threadOf(n), now).pulls.find((pull) => pull.ref.endsWith(`#${n}`))?.problem?.code ?? null;
  return { states, slow, queries, add, roundAt, stateOf, problemOf, mostAtOnce: () => mostAtOnce };
}

describe("many PRs of one repository on a slow GitHub", () => {
  test("a query that times out fails only its own few PRs; the others are read", async () => {
    const w = world();
    w.add(23);
    await w.roundAt(0);
    expect(w.stateOf(1)).toBe("open");

    // Every PR has merged since; GitHub is slow to answer a query that carries #5.
    for (let n = 1; n <= 23; n++) w.states.set(n, "MERGED");
    w.slow.add(5);
    w.queries.length = 0;
    await w.roundAt(6 * 60_000);

    expect(w.queries.length).toBeGreaterThan(1);
    for (const query of w.queries) expect(query.length).toBeLessThanOrEqual(THREAD_PULLS_BATCH);
    const timedOut = w.queries.find((query) => query.includes(5))!;
    for (let n = 1; n <= 23; n++) {
      if (timedOut.includes(n)) {
        // Known open, not read: it stays open, with why beside it.
        expect(w.stateOf(n)).toBe("open");
        expect(w.problemOf(n)).toBe("tool.timed_out");
      } else {
        expect(w.stateOf(n)).toBe("merged");
      }
    }
  });

  test(`no more than ${CARD_MARKS_MAX_CONCURRENT} gh run at once`, async () => {
    const w = world();
    w.add(40);
    await w.roundAt(0);
    expect(w.queries.length).toBe(Math.ceil(40 / THREAD_PULLS_BATCH));
    expect(w.mostAtOnce()).toBe(CARD_MARKS_MAX_CONCURRENT);
    expect(w.stateOf(40)).toBe("open");
  });

  test("a PR whose read timed out keeps its state and is read again on the first view a minute later", async () => {
    const w = world();
    w.states.set(2, "DRAFT");
    w.add(2);
    await w.roundAt(0);
    expect([w.stateOf(1), w.stateOf(2)]).toEqual(["open", "draft"]);

    w.states.set(1, "MERGED");
    w.states.set(2, "MERGED");
    w.slow.add(1);
    await w.roundAt(6 * 60_000);
    // One query held both: both keep what they were, never unknown.
    expect([w.stateOf(1), w.stateOf(2)]).toEqual(["open", "draft"]);

    // GitHub answers again; a view 30 s after the timeout does not read yet.
    w.slow.clear();
    const before = w.queries.length;
    await w.roundAt(6 * 60_000 + 30_000);
    expect(w.queries.length).toBe(before);
    expect(w.stateOf(1)).toBe("open");

    // The first view a minute after it reads again.
    await w.roundAt(7 * 60_000 + 1_000);
    expect(w.queries.length).toBe(before + 1);
    expect([w.stateOf(1), w.stateOf(2)]).toEqual(["merged", "merged"]);
    expect(w.problemOf(1)).toBeNull();
  });
});

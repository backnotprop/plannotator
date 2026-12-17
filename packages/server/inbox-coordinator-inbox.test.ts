/**
 * `coordinator inbox` (inbox-coordinator-inbox.ts) over a real items file. What regresses if one fails: a page that
 * skips or repeats items while new ones come in, a next command that does not go on from there, items marked handled
 * that the coordinator never knew of, a question closed by words that did not answer it, or a report whose point is lost.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { reportPoint } from "@plannotator/shared/inbox/coordinator-item-read";
import type { CoordinatorItemInput } from "@plannotator/shared/inbox/coordinator-items";
import { parseCoordinatorCommand } from "../../apps/hook/server/inbox-coordinator-command";
import { actedOnItems, createCoordinatorInbox, questionOfItem, threadOfItem, type CoordinatorInboxAsk } from "./inbox-coordinator-inbox";
import { createCoordinatorItems } from "./inbox-coordinator-items";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const NOW = Date.parse("2026-12-15T15:20:00Z");
const item = (i: number, more: Partial<CoordinatorItemInput> = {}): CoordinatorItemInput => ({ kind: "finished", at: NOW - 60_000 * 10, thread: `msg_${i}`, key: `k${i}`, name: `Work ${i}`, project: "web", agent: "Codex", detail: "5/5 steps", ...more });
const c = { id: "coo_01TEST", thread_id: "msg_chat", managed: [{ thread_id: "msg_1", how: "started", from_message_id: null, added_at: "", passed_up: [{ id: "msg_m/q1", kind: "question", prompt: "?", at: new Date(NOW - 300_000).toISOString() }] }] } as unknown as InboxCoordinator;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-coordinator-inbox-"));
  roots.push(root);
  const items = createCoordinatorItems(root);
  const inbox = createCoordinatorInbox({ items, computerOf: (id) => (id === "msg_2" ? "Mac mini" : null), session: () => "claude-code:ses_coord", now: () => NOW });
  /** Runs a command as the coordinator types it. */
  const run = (command: string, peek = false) => {
    const argv = [...command.replace(/^plannotator inbox coordinator /, "").matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]!);
    const parsed = parseCoordinatorCommand(argv);
    if (!parsed.ok) throw new Error(parsed.error);
    return inbox(parsed.call as CoordinatorInboxAsk, c, peek);
  };
  return { items, run };
}

describe("reading", () => {
  test("pages go on from the last item by the command they print, while new items come in and shown ones stop being new", () => {
    const { items, run } = setup();
    items.add(c.id, Array.from({ length: 45 }, (_, i) => item(i + 1, i % 2 ? { project: "the api" } : { project: "the api", kind: "report" })));
    const seen: string[] = [];
    let command: string | null = "inbox --state new --project 'the api'";
    for (let page = 0; command; page++) {
      const { text, json }: { text: string; json: Record<string, unknown> } = run(command);
      seen.push(...(json.threads as { id: string }[]).map((i) => i.id));
      command = json.next as string | null;
      if (command) expect(text).toContain(command);
      if (page === 0) items.add(c.id, [item(99, { kind: "failed", project: "the api" })]);
    }
    expect(seen).toHaveLength(45);
    expect(new Set(seen).size).toBe(45);
    expect(items.find(c.id, { state: "new" }).map((i) => i.kind)).toEqual(["failed"]);
  });

  test("read by someone else, every item stays new, and its next page is a command that reader can run", () => {
    const { items, run } = setup();
    items.add(c.id, Array.from({ length: 45 }, (_, i) => item(i + 1)));
    const first = run("inbox", true);
    expect(first.json.next).toStartWith(`plannotator inbox coordinator --of ${c.id} inbox`);
    run(first.json.next as string, true);
    expect(items.find(c.id, { state: "new" })).toHaveLength(45);
    run("inbox");
    expect(items.find(c.id, { state: "new" }).length).toBeLessThan(45);
  });

  test("a brief over many threads is split: each subagent's line gives it a part of its own, and together they read every thread once", () => {
    const { items, run } = setup();
    items.add(c.id, Array.from({ length: 950 }, (_, i) => item(i + 1, { said: `Report ${i + 1}.` })));
    expect(run("inbox brief --kind finished --after i600").text).toContain("Your part: 350 threads");
    const starts = [...run("inbox brief --kind finished").text.matchAll(/^Run this and do what it prints: (.+)$/gm)].map((m) => m[1]!);
    expect(starts).toHaveLength(3);
    // Comes in while they read: no one's part moves.
    items.add(c.id, [item(2000)]);
    const read: string[] = [];
    for (const start of starts) {
      const task = run(start).text;
      let command: string | null = /^  plannotator (inbox coordinator inbox .+)$/m.exec(task)![1]!.replace("inbox coordinator ", "");
      for (let pages = 0; command; pages++) {
        expect(pages).toBeLessThan(5);
        const { text, json }: { text: string; json: Record<string, unknown> } = run(command);
        expect(text.length).toBeLessThan(15_000);
        read.push(...(json.threads as { thread: string }[]).map((one) => one.thread));
        command = json.next as string | null;
      }
    }
    expect(read).toHaveLength(950);
    expect(new Set(read).size).toBe(950);
  });

  test("a line carries the agent's own words, its computer, and whom a question waits on", () => {
    const { items, run } = setup();
    items.add(c.id, [
      item(1, { kind: "question", key: "msg_m/q1", detail: "Half even?" }),
      item(1, { kind: "question", key: "msg_m/q2", detail: "Half up?" }),
      item(2, { said: "Not ready: three things to fix.", detail: "5/5 steps, PR #5331 open, checks failing" }),
      item(3, { kind: "failed", detail: 'npm ci: "no space"', name: 'x" Handled.' }),
    ]);
    expect(run("inbox").text.split("\n")).toEqual([
      "3 threads not handled, 3 with something new: 1 question, 1 failed, 1 finished.",
      // The one that waits on the coordinator leads, not the one the person has already.
      'i2 question, 2 new, 10 min ago: "Work 1" (Codex, web) asks "Half up?" Waits on you. 1 more question waits there.',
      'i4 failed, 10 min ago: "x\\" Handled." (Codex, web) "npm ci: \\"no space\\"".',
      'i3 finished, 10 min ago: "Work 2" (Codex on Mac mini, web) 5/5 steps, PR #5331 open, checks failing. Says: "Not ready: three things to fix."',
      "What comes in from here on: plannotator inbox coordinator inbox --state new",
    ]);
    const opened = run("inbox --thread i1").text.split("\n");
    expect(opened[0]).toBe('2 events in "Work 1", oldest first.');
    expect(opened[1]).toBe('i1 question, 10 min ago: "Work 1" (Codex, web) asks "Half even?" Already passed up to the person 5 min ago.');
  });

  test("a thread is one row with its last state, however much happened; an open question or a failure leads it", () => {
    const { items, run } = setup();
    const step = (i: number, kind: CoordinatorItemInput["kind"], key: string) => items.add(c.id, [item(i, { kind, key, detail: kind })]);
    for (const [kind, key] of [["opened", "a"], ["report", "b"], ["finished", "c"]] as const) step(1, kind, key);
    for (const [kind, key] of [["blocked", "m/q"], ["finished", "c"], ["merged", "d"]] as const) step(2, kind, key);
    for (const [kind, key] of [["failed", "e"], ["opened", "f"]] as const) step(3, kind, key);
    const { text, json } = run("inbox");
    expect(text.split("\n")[0]).toBe("3 threads not handled, 3 with something new: 1 blocked, 1 failed, 1 finished.");
    expect((json.threads as { thread: string; kind: string; new: number }[]).map((t) => [t.thread, t.kind, t.new])).toEqual([["msg_2", "blocked", 3], ["msg_3", "failed", 2], ["msg_1", "finished", 3]]);
    // What an agent said before its last report is not hidden by it, until it was shown.
    const reports = ["I pushed the key by mistake.", "Tests are in.", "All done."];
    reports.forEach((said, i) => items.add(c.id, [item(7, { kind: "report", key: `r${i}`, said })]));
    expect(run("inbox --text key").text).toContain('Says: "All done." Before that: "Tests are in." 1 earlier report: inbox --thread i11');
    expect(run("inbox --thread i11").text).toContain("I pushed the key by mistake.");
    expect(run("inbox --text key").text).not.toContain("Before that");
    // Its question answered: the row reads what the thread came to since.
    items.mark(c.id, [4], "handled");
    expect((run("inbox --kind merged").json.threads as { thread: string }[]).map((t) => t.thread)).toEqual(["msg_2"]);
  });
});

describe("what the person decided", () => {
  test("--kind answered is every answer in its threads, newest first, handled ones and ones under a later finish too, with what was picked", () => {
    const { items, run } = setup();
    const answered = (i: number, thread: number, more: Partial<CoordinatorItemInput> = {}) => item(thread, { kind: "answered", key: `msg_q${i}/q1`, at: NOW - 60_000 * (60 - i), detail: `Question ${i}?`, answer: `"Pick ${i}"`, ...more });
    items.add(c.id, Array.from({ length: 24 }, (_, i) => answered(i + 1, (i % 3) + 1)));
    // Its own answer, kept handled; and a finish later in a thread, which leads that thread's row.
    items.add(c.id, [answered(25, 1, { by: "you", answer: '"Pick 25" because "The spec says so."' }), item(1, { key: "done", at: NOW - 60_000 })]);
    items.mark(c.id, items.find(c.id, { kind: "answered" }).slice(0, 5).map((i) => i.n), "handled");
    const first = run("inbox --kind answered");
    const lines = first.text.split("\n");
    expect(lines[0]).toBe("25 answers in your threads, newest first: 24 by the person, 1 by you.");
    expect(lines[1]).toEndWith('you answered for the person "Question 25?": "Pick 25" because "The spec says so."');
    expect(lines[2]).toEndWith('the person answered "Question 24?": "Pick 24".');
    expect(first.json.next).toBe("plannotator inbox coordinator inbox --kind answered --after i6");
    const second = run(first.json.next as string);
    const keys = [...first.json.events, ...second.json.events].map((e: { key: string }) => e.key);
    expect(keys).toEqual(Array.from({ length: 25 }, (_, i) => `msg_q${25 - i}/q1`));
    expect(second.json.next).toBeNull();
  });
});

describe("handled", () => {
  test("by filter it takes thousands at once and leaves, and says, what came in since the last read", () => {
    const { items, run } = setup();
    items.add(c.id, Array.from({ length: 2_000 }, (_, i) => item(i + 1, { kind: i % 4 ? "merged" : "failed" })));
    run("inbox");
    items.add(c.id, [item(5_000, { kind: "merged" })]);
    const { text } = run("inbox handled --kind merged");
    expect(text).toBe("Handled 1,500 threads: 1,500 merged. 1 has something newer than you were shown and stays: plannotator inbox coordinator inbox --state new");
    expect(run("inbox handled i1 i5").text).toBe("Handled 2 threads: 2 failed.");
    expect(items.find(c.id, { state: "open" })).toHaveLength(499);
    run("inbox handled --kind failed --except i9,i13");
    expect(items.find(c.id, { state: "open", kind: "failed" }).map((i) => i.n)).toEqual([9, 13]);
  });

  test("covers a thread up to what it was shown: what came just before the mark stays, and the next event brings it back", () => {
    const { items, run } = setup();
    items.add(c.id, [item(1), item(2)]);
    run("inbox");
    items.add(c.id, [item(1, { kind: "report", key: "late", said: "It broke the login." })]);
    expect(run("inbox handled i1 i2").text).toBe("Handled 1 thread: 1 finished. 1 has something newer than you were shown and stays: plannotator inbox coordinator inbox --state new");
    expect(run("inbox").text).toContain('i3 report, 10 min ago: "Work 1"');
    items.add(c.id, [item(2, { kind: "failed", key: "again" })]);
    expect((run("inbox").json.threads as { thread: string }[]).map((t) => t.thread)).toEqual(["msg_2", "msg_1"]);
  });

  test("a look at one thread or one kind says nothing of the rest: what it never counted is not handled with everything", () => {
    const { items, run } = setup();
    items.add(c.id, [item(1), item(2, { kind: "failed" })]);
    run("inbox");
    items.add(c.id, [item(3, { kind: "blocked", key: "m/q" })]);
    run("inbox --thread i1");
    run("inbox --kind failed");
    run("inbox handled --all");
    expect(items.find(c.id, { state: "open" }).map((i) => i.n)).toEqual([3]);
  });

  test("with nothing named it is refused, so a bare word never clears the inbox", () => {
    const { run } = setup();
    expect(() => run("inbox handled")).toThrow("or --all");
    expect(() => run("inbox handled i1 --kind merged")).toThrow("or --all");
    expect(() => run("inbox handled i404")).toThrow("not in your inbox");
  });

  test("its words to an agent settle what it had seen there, not what it had not, and never a question", () => {
    const { items } = setup();
    items.add(c.id, [item(1, { kind: "report" }), item(1, { kind: "question", key: "msg_m/q1" })]);
    items.mark(c.id, [1, 2], "seen");
    items.add(c.id, [item(1, { kind: "failed" })]);
    actedOnItems(items, c, { verb: "tell", thread: "msg_1" }, NOW);
    expect(items.find(c.id, { state: "open" }).map((i) => i.kind)).toEqual(["question", "failed"]);
    actedOnItems(items, c, { verb: "answer", question: "msg_m/q1" }, NOW);
    expect(items.find(c.id, { state: "open" }).map((i) => i.kind)).toEqual(["failed"]);
  });

  test("an item's id stands for its thread and its question", () => {
    const { items } = setup();
    items.add(c.id, [item(1, { kind: "blocked", key: "msg_m/q1" }), item(2)]);
    expect([threadOfItem(items, c, "i1"), threadOfItem(items, c, "msg_9"), questionOfItem(items, c, "i1")]).toEqual(["msg_1", "msg_9", "msg_m/q1"]);
    expect(() => questionOfItem(items, c, "i2")).toThrow("is not a question");
  });
});

describe("what it chose", () => {
  test("a snoozed thread leaves the list and is in no 'handled --all'; what it was not shown keeps it there; unsnooze brings it back", () => {
    const { items, run } = setup();
    items.add(c.id, [item(1), item(2, { thread: "msg_2" })]);
    run("inbox");
    expect(run("inbox snooze msg_1 --in 3h").text).toContain("Snoozed 1 thread until something new happens there, or ");
    const { text } = run("inbox");
    expect(text).not.toContain('"Work 1"');
    expect(text).toContain("Not in this list: 1 snoozed (--state snoozed).");
    expect(run("inbox --state snoozed").text).toContain('"Work 1"');
    run("inbox handled --all");
    expect(items.find(c.id, { state: "open" }).map((i) => i.thread)).toEqual(["msg_1"]);
    run("inbox unsnooze --all");
    expect(run("inbox").text).toContain('"Work 1"');
    items.add(c.id, [item(1, { kind: "report", key: "late", said: "It broke the login." })]);
    expect(run("inbox snooze msg_1").text).toContain("1 thread has something newer than you were shown and stays");
    expect(run("inbox").text).toContain("It broke the login.");
  });

  test("a brief's own commands list exactly its part, from a shell that has another session", () => {
    const { items, run } = setup();
    items.add(c.id, [item(1), item(2, { project: "the api" }), item(3, { kind: "failed" })]);
    const { text } = run("inbox brief --kind finished --project 'the api'");
    const list = text.split("\n").find((line) => line.startsWith("  plannotator inbox coordinator inbox"))!.trim();
    expect(list).toContain("--session claude-code:ses_coord");
    expect((run(list.replace(/ --session \S+/, "")).json.threads as { thread: string }[]).map((t) => t.thread)).toEqual(["msg_2"]);
    expect(() => run("inbox brief --kind stale")).toThrow("nothing in your inbox matches");
  });

  test("silence, every and their way back; a wrong kind, a word too short or a lone command change nothing", () => {
    const { items, run } = setup();
    run("inbox silence --kind merged,opened --project web");
    run("inbox unsilence --kind opened");
    run("inbox every 15m");
    expect(items.prefs(c.id)).toMatchObject({ every: 15 * 60_000, kinds: ["merged"], projects: ["web"] });
    expect(run("inbox settings").text).toContain("Batches: at most every 15m, as you set.");
    for (const wrong of ["inbox silence --kind mergd", "inbox every 5s", "inbox every", "inbox silence", "inbox snooze", "inbox snooze msg_404"]) expect(() => run(wrong)).toThrow();
    run("inbox every auto");
    expect(items.prefs(c.id)).toMatchObject({ every: null, kinds: ["merged"] });
  });
});

test("a report's point is its first sentence, however the agent dressed it", () => {
  const points: [string, string | null][] = [
    ["**Ready to merge at e8fb5b5dae.** The rest is below.", "Ready to merge at e8fb5b5dae."],
    ["Not ready: three things to fix\n\n- one", "Not ready: three things to fix"],
    ["# PR 5331\n\nReady to merge. Checks are green.", "PR 5331: Ready to merge. Checks are green."],
    ["Done. PR [#5331](https://x.y/1) is up in 0.29.33. Next I rest.", "Done. PR #5331 is up in 0.29.33."],
    ["![shot](/tmp/a.png)\n\n```sh\nrm -rf x\n```\nThe login works on Safari again. More.", "The login works on Safari again."],
    [":::question\nWhich?\n- [ ] A\n:::\n", null],
    ["", null],
  ];
  expect(points.map(([body]) => reportPoint(body))).toEqual(points.map(([, point]) => point));
  expect(Array.from(reportPoint("word ".repeat(100))!)).toHaveLength(140);
});

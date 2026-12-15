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
  const inbox = createCoordinatorInbox({ items, computerOf: (id) => (id === "msg_2" ? "Mac mini" : null), now: () => NOW });
  /** Runs a command as the coordinator types it. */
  const run = (command: string) => {
    const argv = [...command.replace(/^plannotator inbox coordinator /, "").matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]!);
    const parsed = parseCoordinatorCommand(argv);
    if (!parsed.ok) throw new Error(parsed.error);
    return inbox(parsed.call as CoordinatorInboxAsk, c);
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
      seen.push(...(json.items as { id: string }[]).map((i) => i.id));
      command = json.next as string | null;
      if (command) expect(text).toContain(command);
      if (page === 0) items.add(c.id, [item(99, { kind: "failed", project: "the api" })]);
    }
    expect(seen).toHaveLength(45);
    expect(new Set(seen).size).toBe(45);
    expect(items.find(c.id, { state: "new" }).map((i) => i.kind)).toEqual(["failed"]);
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
      "4 not handled, 4 of them new: 2 questions, 1 failed, 1 finished.",
      'i1 question, 10 min ago: "Work 1" (Codex, web) asks "Half even?" Already passed up to the person 5 min ago.',
      'i2 question, 10 min ago: "Work 1" (Codex, web) asks "Half up?" Waits on you.',
      'i4 failed, 10 min ago: "x\\" Handled." (Codex, web) "npm ci: \\"no space\\"".',
      'i3 finished, 10 min ago: "Work 2" (Codex on Mac mini, web) 5/5 steps, PR #5331 open, checks failing. Says: "Not ready: three things to fix."',
    ]);
  });
});

describe("handled", () => {
  test("by filter it takes thousands at once and leaves, and says, what came in since the last read", () => {
    const { items, run } = setup();
    items.add(c.id, Array.from({ length: 2_000 }, (_, i) => item(i + 1, { kind: i % 4 ? "merged" : "failed" })));
    run("inbox");
    items.add(c.id, [item(5_000, { kind: "merged" })]);
    const { text } = run("inbox handled --kind merged");
    expect(text).toBe("Handled 1,500: 1,500 merged. 1 came in after you last read your inbox and was left: plannotator inbox coordinator inbox --state new --kind merged");
    expect(run("inbox handled i1 i5").text).toBe("Handled 2.");
    expect(items.find(c.id, { state: "open" })).toHaveLength(499);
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

/**
 * An Archive or Mark read from a linked computer names the newest message it knew (`newest_at`), on every press. What
 * regresses: a kind of message that counts as newer though the row's time never moved, which would skip every archive of
 * that thread; and a question that arrived unseen archived with its thread, alone or in a whole project's press.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { archiveProject, markProjectRead } from "@plannotator/shared/inbox/project-batch";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { batchMovedOn, markMovedOn } from "./inbox-held-marks";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const agent = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: "claude-code", session, name: null });
const ASK = [":::question", "Roll back?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
const STEPS = [":::steps", "- [x] Build", "- [ ] Ship", ":::"].join("\n");

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-moved-on-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "billing", root: "/work/billing" }).id;
  const start = (subject: string) => store.sendMessage({ project_id: project, author: agent("ses_a"), subject, body: "Started." }).message.id;
  const add = (thread: string, body: string, more: object = {}, author = agent("ses_a")) => store.sendMessage({ project_id: project, author, body, reply_to: thread, ...more } as Parameters<InboxStore["sendMessage"]>[0]).message;
  const rowAt = (thread: string) => store.listRow(thread)!.last_at;
  return { store, project, start, add, rowAt };
}

test("every kind of message an agent or the Inbox writes: the row's time is never behind the one compared with", async () => {
  const { store, start, add, rowAt } = world();
  const note = (kind: string) => ({ body: "Look at the board.", to: { host: "claude-code", session: "ses_a" }, coordinator_note: { coordinator: "crd_1", name: "Lead", host: "claude-code", kind } }) as Parameters<InboxStore["tellAsCoordinator"]>[1];
  const kinds: Record<string, (thread: string) => unknown> = {
    words: (t) => add(t, "Done."),
    question: (t) => add(t, ASK),
    steps: (t) => add(t, STEPS),
    "an alert held back": (t) => add(t, ASK, { alert_hold_ms: 60_000 }),
    notice: (t) => add(t, "PR 7 merged.", { super_event: { super_id: "sch_01", source: "github", key: "gh:acme/api#7", grouping: "per_item" } }),
    "a routine's report": (t) => add(t, "Nightly check: all green.", {}, agent("ses_routine")),
    "a worker in a coordinator's thread": (t) => add(t, "Part 2 is ready.", {}, agent("ses_worker")),
    "a coordinator's words": (t) => store.tellAsCoordinator(t, note("tell")),
    "a coordinator's wake, drawn nowhere": (t) => store.tellAsCoordinator(t, note("watch")),
    "a set-aside note": (t) => (add(t, ASK), store.markRead(t, true)),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    const thread = start(kind);
    await Bun.sleep(3);
    make(thread);
    expect([kind, markMovedOn(store, thread, rowAt(thread))]).toEqual([kind, false]);
    // One that waits behind a drawn message too.
    await Bun.sleep(3);
    store.tellAsCoordinator(thread, note("watch"));
    expect([kind, markMovedOn(store, thread, rowAt(thread))]).toEqual([kind, false]);
    const before = rowAt(thread);
    await Bun.sleep(3);
    add(thread, ASK);
    expect([kind, markMovedOn(store, thread, before)]).toEqual([kind, true]);
  }
});

test("a note Claude Code told after the press: the thread stays, so the note is not archived unseen", async () => {
  const { store, start, rowAt } = world();
  const thread = start("noted");
  const before = rowAt(thread);
  await Bun.sleep(3);
  store.addSideNote(thread, { id: "ses_a:1", host: "claude-code", session: "ses_a", label: "Heads up", line: "The import skips rows.", explanation: "" });
  expect(markMovedOn(store, thread, before)).toBe(true);
  expect(markMovedOn(store, thread, rowAt(thread))).toBe(false);
});

for (const [press, run] of [["Archive all", archiveProject], ["Mark all as read", markProjectRead]] as const) {
  test(`${press}: a thread with news from after the press stays, a quieter one too, and the rest go`, async () => {
    const { store, project, start, add, rowAt } = world();
    const [quiet, loud, plain] = [start("quiet"), start("loud"), start("plain")];
    for (const id of [quiet, plain]) add(id, ASK);
    await Bun.sleep(3);
    add(loud, ASK);
    const known: Record<string, string> = Object.fromEntries([quiet, loud, plain].map((id) => [id, rowAt(id)]));
    // The loud thread's time is made the newest by far: one time for the project would let the quiet one's news past.
    known[loud] = "2999-01-01T00:00:00.000Z";
    await Bun.sleep(3);
    add(quiet, ASK);
    const fresh = start("new since");
    add(fresh, ASK);
    const { skipped, ...took } = run(store, project, batchMovedOn(store, known));
    expect((Object.values(took).flat() as string[]).sort()).toEqual([loud, plain].sort());
    expect(skipped!.sort()).toEqual([quiet, fresh].sort());
    for (const id of [quiet, fresh]) expect(store.listRow(id)).toMatchObject({ resolved_at: null, read_at: null, questions: { open: id === quiet ? 2 : 1 } });
  });
}

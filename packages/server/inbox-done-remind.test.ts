/**
 * The Done list's reminder, with a real Inbox store (no server) and a fake clock. What regresses here: an agent told
 * twice (again after a restart), told about work that ended before the update, told while the person or the agent is
 * at it, one that is gone told, or a note that starts an agent that stopped.
 */
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DONE_NOTE_WAKE_INSTRUCTION, DONE_REMINDER, inboxNoticeOf } from "@plannotator/core/inbox-pull-handoff";
import { isInboxUndrawnNote, parseInboxThreadPullRef, type InboxAuthor, type InboxThreadPullRef } from "@plannotator/core/inbox-types";
import { pressDone } from "@plannotator/shared/inbox/done-marks";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxDoneRemind, DONE_REMIND_FOR_MS, DONE_REMIND_QUIET_MS } from "./inbox-done-remind";

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_harbor", name: "Claude Code" };
const HOUR = 60 * 60_000;
const URL = "https://github.com/acme/harbor/pull/12";
const KEY = "github.com/acme/harbor#12";

function world() {
  const dir = mkdtempSync(join(tmpdir(), "done-remind-"));
  let now = Date.parse("2026-12-29T09:00:00Z");
  const live = new Set(["ses_harbor"]);
  const open = () => {
    const store = InboxStore.open(dir, { now: () => new Date(now) });
    return { store, control: createInboxDoneRemind({ store, file: join(dir, "done-reminder.json"), reachable: (s) => live.has(s), stepsOn: () => true, now: () => now }) };
  };
  let at = open();
  const project = at.store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = at.store.sendMessage({ project_id: project.id, author: AGENT, body: "The retry fix is up.", subject: "Retry fix", wakes: true }).message.id;
  at.store.changeThreadPulls({ thread_id: thread, add: [parseInboxThreadPullRef(URL) as InboxThreadPullRef], by: { kind: "person" } });
  const steps = (...statuses: string[]) => at.store.setThreadSteps({ thread_id: thread, agent: AGENT, steps: statuses.map((status, i) => ({ step: `Step ${i}`, status })) } as never);
  const pull = (state: "open" | "merged" | "closed") => at.store.setThreadPullState(thread, KEY, { state, title: null, base: null, head: null });
  const later = (ms: number) => {
    now += ms;
    at.control.tick();
  };
  const notes = () => at.store.threadMessageIds(thread).map((id) => at.store.message(id)!).filter((m) => m.ship_note?.kind === "done");
  const restart = () => void (at = open());
  return { get store() { return at.store; }, project, thread, live, steps, pull, later, notes, restart };
}

test("told once, after a quiet while, and never again: not on the next ticks, nor after a restart", () => {
  const w = world();
  w.steps("done", "todo");
  w.later(2 * HOUR);
  expect(w.notes()).toHaveLength(0);
  w.pull("merged");
  w.later(DONE_REMIND_QUIET_MS - 1);
  expect(w.notes()).toHaveLength(0);
  w.later(1);
  expect(w.notes().map((m) => [m.body, m.to?.session])).toEqual([[DONE_REMINDER, "ses_harbor"]]);
  w.later(HOUR);
  w.restart();
  w.later(HOUR);
  expect(w.notes()).toHaveLength(1);
});

test("what a first start reads as merged tells nobody, then or later", () => {
  const w = world();
  w.steps("done", "todo");
  w.later(10 * 60_000);
  w.pull("merged");
  for (let i = 0; i < 6; i++) w.later(HOUR);
  expect(w.notes()).toHaveLength(0);
});

test("nothing while a pull request is open, no step is left, a step or a question waits on the person, or their word is the last", () => {
  const cases: ((w: ReturnType<typeof world>) => void)[] = [
    (w) => void w.steps("done", "todo"),
    (w) => (w.steps("done", "dropped"), w.pull("merged")),
    (w) => (w.steps("todo", "waiting"), w.pull("merged")),
    (w) => (w.steps("todo"), w.pull("merged"), w.store.sendMessage({ project_id: w.project.id, author: AGENT, body: ":::question\nShip it?\n:::", reply_to: w.thread })),
    (w) => (w.steps("todo"), w.pull("merged"), w.store.sendReply(w.thread, { words: "One more thing", questions: [], idempotency_key: "r-1" })),
    (w) => (w.steps("todo"), w.pull("merged"), w.store.resolveThread(w.thread, true, "person")),
  ];
  for (const set of cases) {
    const w = world();
    w.later(2 * HOUR);
    set(w);
    w.later(HOUR);
    expect(w.notes()).toHaveLength(0);
  }
});

test("a thread the person moved to Done tells its agent nothing, steps left or not", () => {
  const w = world();
  w.later(2 * HOUR);
  w.steps("done", "todo");
  pressDone(w.store, w.thread, "press-0001");
  w.pull("merged");
  for (let i = 0; i < 3; i++) w.later(HOUR);
  expect(w.notes()).toHaveLength(0);
});

test("an agent that is gone is not told; back within a day it is, later it is not", () => {
  for (const [away, told] of [[HOUR, 1], [DONE_REMIND_FOR_MS, 0]] as const) {
    const w = world();
    w.later(2 * HOUR);
    w.steps("todo");
    w.pull("closed");
    w.live.clear();
    w.later(away);
    expect(w.notes()).toHaveLength(0);
    w.live.add("ses_harbor");
    w.later(60_000);
    expect(w.notes()).toHaveLength(told);
  }
});

test("the note is the Inbox's: its own first line, no window draws it, and the thread's row reads past it", () => {
  const w = world();
  w.later(2 * HOUR);
  w.steps("todo");
  w.pull("merged");
  const before = w.store.listRows()[0]!;
  w.later(HOUR);
  expect(inboxNoticeOf(w.notes()[0]!)).toEqual({ moved: true, notice: DONE_NOTE_WAKE_INSTRUCTION });
  expect(isInboxUndrawnNote(w.notes()[0]!)).toBe(true);
  const read = ({ section, unseen, unread, sent, last_at, last_author }: typeof before) => ({ section, unseen, unread, sent, last_at, last_author });
  expect(read(w.store.listRows()[0]!)).toEqual(read(before));
});

/** The person's Done and Not done on a real store in a temp dir: what a press changes, and what its Undo gives back. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { pressDone, pressNotDone, undoDonePress } from "./done-marks";
import { InboxStore } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const ASK = ":::question\nWhich port?\n- 80\n- 443\n:::";
const PRESS = "press-0001";

function world(body = ASK) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-done-marks-"));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const id = store.sendMessage({ project_id: project.id, author: AGENT, body }).message.id;
  return { dir, store, id, row: () => store.listRow(id)!, says: (text: string) => store.sendMessage({ project_id: project.id, author: AGENT, body: text, reply_to: id }).message };
}

test("Done on many threads at once: every mark is on disk when the Inbox stops", () => {
  const { dir, store, id } = world();
  const ids = [id, ...Array.from({ length: 5 }, (_, i) => store.sendMessage({ project_id: store.message(id)!.project_id, author: AGENT, body: `Thread ${i}` }).message.id)];
  for (const [i, one] of ids.entries()) pressDone(store, one, `press-010${i}`);
  store.flushDoneMarks();
  const again = InboxStore.open(dir);
  expect(ids.map((one) => again.doneMark(one)?.press)).toEqual(ids.map((_, i) => `press-010${i}`));
});

describe("Done", () => {
  test("sets the question aside, leaves Priority, ends the snooze, and its Undo gives all of it back unread", () => {
    const { store, id, row } = world();
    store.rankPriority(id, { why: "The release waits", urgency: "high" });
    store.setPriority(id, true);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    store.setSnooze(id, until);
    const before = row();
    expect(before.questions.open).toBe(1);

    pressDone(store, id, PRESS);
    expect(row().questions.open).toBe(0);
    expect(row().unread).toBe(false);
    expect(store.ranked(id)).toBe(false);
    expect(store.snoozes()).toHaveLength(0);

    expect(undoDonePress(store, id, PRESS)).toBe(true);
    expect(row()).toMatchObject({ unread: before.unread, unseen: before.unseen, section: before.section, questions: { open: 1 } });
    expect(store.ranked(id)).toBe(true);
    expect(store.snoozes()).toMatchObject([{ thread_id: id, until }]);
    expect(store.doneMark(id)).toBeNull();
    expect(store.tellSetAside(id, 0)).toHaveLength(0);
  });

  test("reads as the message's own words once its question is set aside", () => {
    const { store, id, row, says } = world("Starting.");
    says(`Two ports are free.\n\n${ASK}`);
    expect(row().latest_preview).toBe("Asked: Which port?");
    pressDone(store, id, PRESS);
    expect(row().latest_preview).toBe("Two ports are free.");
  });

  test("tells the agent once, and the same press sent again changes nothing", () => {
    const { store, id } = world();
    pressDone(store, id, PRESS);
    const mark = store.doneMark(id);
    pressDone(store, id, PRESS);
    expect(store.doneMark(id)).toEqual(mark);
    expect(store.tellSetAside(id, 0)).toHaveLength(1);
    expect(store.tellSetAside(id, 0)).toHaveLength(0);
  });

  test("an Undo of a press that never landed, or of an earlier one, changes nothing", () => {
    const { store, id } = world();
    expect(undoDonePress(store, id, PRESS)).toBe(false);
    pressDone(store, id, PRESS);
    pressNotDone(store, id, "press-0002");
    expect(undoDonePress(store, id, PRESS)).toBe(false);
    expect(store.doneMark(id)).toMatchObject({ done: false, press: "press-0002" });
  });

  test("Undos pressed newest first give all of it back, also after a restart", () => {
    const { dir, store, id, row } = world();
    store.setPriority(id, true);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    store.setSnooze(id, until);
    pressDone(store, id, PRESS);
    pressNotDone(store, id, "press-0002");
    expect(undoDonePress(store, id, "press-0002")).toBe(true);
    expect(row().questions.open).toBe(0);
    store.flushDoneMarks();

    const again = InboxStore.open(dir);
    expect(undoDonePress(again, id, PRESS)).toBe(true);
    expect(again.listRow(id)!.questions.open).toBe(1);
    expect(again.ranked(id)).toBe(true);
    expect(again.snoozes()).toMatchObject([{ thread_id: id, until }]);
    expect(again.doneMark(id)).toBeNull();
  });

  test("is kept over a restart", () => {
    const { dir, store, id } = world();
    pressDone(store, id, PRESS);
    expect(InboxStore.open(dir).doneMark(id)).toEqual(store.doneMark(id));
  });
});

describe("Not done", () => {
  test("opens the questions Done closed again and tells the agent; its Undo in time tells nothing", () => {
    const { store, id, row } = world();
    pressDone(store, id, PRESS);
    store.tellSetAside(id, 0);
    pressNotDone(store, id, "press-0002");
    expect(row().questions.open).toBe(1);
    expect(undoDonePress(store, id, "press-0002")).toBe(true);
    expect(row().questions.open).toBe(0);
    expect(store.tellSetAside(id, 0)).toHaveLength(0);

    pressNotDone(store, id, "press-0003");
    expect(row().questions.open).toBe(1);
    expect(store.tellSetAside(id, 0)).toMatchObject([{ reopened: [expect.any(String)] }]);
  });

  test("makes nothing unread where Done closed no question", () => {
    const { store, id, row } = world("The port is 443.");
    pressDone(store, id, PRESS);
    pressNotDone(store, id, "press-0002");
    expect(row().unread).toBe(false);
  });
});

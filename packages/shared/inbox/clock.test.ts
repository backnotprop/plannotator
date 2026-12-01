/**
 * Multiple Inboxes: every Inbox on a computer takes its seqs from one clock.
 *
 * The failures this guards: two Inboxes handing out the same seq (the window's stream, the phone relay and the
 * device door's cursor would skip or repeat a line), a seq going down after a restart, and an older Plannotator
 * that opens only the first Inbox handing out a seq a line in another Inbox already holds.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { ownSeqClock } from "./clock";
import { inboxDir } from "./schema";
import { InboxStore } from "./store";
import { flooringFirstInbox } from "./store-log/first-floor";
import { jsonlInboxLog } from "./store-log/jsonl-log";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_clock", name: null };

/** The first Inbox and a second one (`inboxes/box_…`) over one data folder, on one clock, as the router opens them. */
function openBoth(dataDir: string) {
  const clock = ownSeqClock();
  const first = InboxStore.openAt(inboxDir(dataDir), { clock });
  const second = InboxStore.openAt(join(dataDir, "inboxes", "box_01KCLOCK0000000000000000AB"), { clock, log: flooringFirstInbox(jsonlInboxLog, inboxDir(dataDir)) });
  return { clock, first, second };
}

const seqsOf = (store: InboxStore) => store.changesSince(0).map((line) => line.seq);

describe("one seq clock for every Inbox", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-clock-"));
  roots.push(dataDir);
  const written: number[] = [];

  test("interleaved writes in two Inboxes take strictly increasing seqs, never one twice", () => {
    const { clock, first, second } = openBoth(dataDir);
    const harbor = first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const fern = second.ensureProject({ name: "fern-api", root: "/work/fern-api" });
    let a = first.sendMessage({ project_id: harbor.id, author: agent, body: "one", subject: "Harbor" }).message;
    let b = second.sendMessage({ project_id: fern.id, author: agent, body: "two", subject: "Fern" }).message;
    for (let i = 0; i < 6; i++) {
      const store = i % 3 === 0 ? second : first;
      const parent = store === first ? a : b;
      const sent = store.sendMessage({ project_id: parent.project_id, author: agent, body: `reply ${i}`, reply_to: parent.id }).message;
      if (store === first) a = sent;
      else b = sent;
    }
    first.createCard({ project_id: harbor.id, by: { kind: "person" }, title: "Ship it", threads: [] });
    second.createInitiative({ name: "Release", by: { kind: "person" } });

    const all = [...seqsOf(first), ...seqsOf(second)].sort((x, y) => x - y);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(10);
    // Each write took the next number: no gap, no repeat, whichever Inbox wrote it.
    expect(all).toEqual(all.map((_, i) => all[0]! + i));
    expect(clock.now()).toBe(all.at(-1)!);
    expect(first.cursor()).toBe(second.cursor());
    written.push(...all);
  });

  test("after a restart the clock starts above every seq in every Inbox", () => {
    const { clock, first, second } = openBoth(dataDir);
    expect(clock.now()).toBe(Math.max(...written));
    const harbor = first.projectByRoot("/work/harbor")!;
    const next = first.sendMessage({ project_id: harbor.id, author: agent, body: "after", subject: "Later" });
    expect(next.message && first.messageCursor(next.message.id)).toBe(Math.max(...written) + 1);
    expect(seqsOf(second).every((seq) => seq < first.cursor())).toBe(true);
    written.push(first.cursor());
  });

  test("an older Plannotator opening only the first Inbox never hands out a seq another Inbox holds", () => {
    // The second Inbox writes last, so its seq is the highest anywhere.
    const { second } = openBoth(dataDir);
    const fern = second.projectByRoot("/work/fern-api")!;
    second.sendMessage({ project_id: fern.id, author: agent, body: "last word", subject: "Fern again" });
    const highest = second.cursor();
    expect(highest).toBeGreaterThan(Math.max(...written));

    // The first Inbox alone, on its own clock, as a build without multiple Inboxes opens it.
    const older = InboxStore.open(dataDir);
    expect(older.cursor()).toBe(highest);
    const harbor = older.projectByRoot("/work/harbor")!;
    const sent = older.sendMessage({ project_id: harbor.id, author: agent, body: "older build", subject: "Old" }).message;
    expect(older.messageCursor(sent.id)).toBe(highest + 1);
  });
});

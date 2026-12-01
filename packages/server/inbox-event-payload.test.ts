/**
 * The event stream's lines with multiple Inboxes (inbox-event-payload.ts): a line from another Inbox's store is read
 * in that store. What can regress: a message line of another Inbox that never says `first` (no notification, no
 * sound in the window), a question line with no `thread_id`, a project line that loses its shown name.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLine } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxEventPayload, createInboxStreamPayload } from "./inbox-event-payload";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };
const QUESTION = ":::question\nShip harbor today?\n\n- [ ] Yes\n- [ ] No\n:::";

describe("the event stream's lines from a second Inbox", () => {
  test("a message says `first`, a question names its thread, a project keeps its shown name", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-event-payload-"));
    roots.push(dataDir);
    const stores = openInboxStores(dataDir);
    const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
    const lines: InboxLine[] = [];
    stores.subscribe((line) => void lines.push(line));
    const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
    const asked = box.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION }).message;
    // The person's name for it: the line's record keeps the folder's name; only its Inbox knows the shown one.
    box.renameProject(project.id, "Harbor app");
    const payload = createInboxEventPayload(stores);
    const said = lines.map((line) => payload(line) as Record<string, unknown>);
    expect(said.find((p) => p.kind === "message" && p.id === asked.id)).toMatchObject({ first: true });
    expect(said.find((p) => p.kind === "question")).toMatchObject({ thread_id: asked.thread_id });
    expect(said.filter((p) => p.kind === "project").at(-1)).toMatchObject({ project: { id: project.id, name: "Harbor app" } });
  });
});

describe("a window's stream line", () => {
  // Every open window's stream is handed the same line: the switch (config.json) is read once per line, not per window.
  test("is made once per line however many windows are open, and says the thread's Inbox while the switch is on", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-stream-payload-"));
    roots.push(dataDir);
    const stores = openInboxStores(dataDir);
    let reads = 0;
    const on = () => (reads += 1) > 0;
    const stream = createInboxStreamPayload(stores, createInboxEventPayload(stores), on, () => "box_01M8PV5Z31XYPWTBAVWNMJYG2W");
    const windows = [0, 1, 2].map(() => [] as Record<string, unknown>[]);
    for (const seen of windows) stores.subscribe((line) => void seen.push(stream(line) as Record<string, unknown>));
    const project = stores.first.ensureProject({ name: "quill-docs", root: "/work/quill-docs" });
    const first = stores.first.sendMessage({ project_id: project.id, author: AGENT, body: "Ready for review.", subject: "Docs pass" }).message;
    stores.first.sendMessage({ project_id: project.id, author: AGENT, body: "One more change.", reply_to: first.id });
    // Two thread lines (the project's line reads no switch), each read once for the three windows.
    expect(reads).toBe(2);
    for (const seen of windows) expect(seen.filter((p) => p.kind === "message").map((p) => p.inbox)).toEqual(["box_01M8PV5Z31XYPWTBAVWNMJYG2W", "box_01M8PV5Z31XYPWTBAVWNMJYG2W"]);
  });

  // The window's list says what is snoozed only for the Inbox it shows: a line of another Inbox's thread says it itself.
  test("says its thread is snoozed while the snooze runs, in the Inbox holding it; off, never", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-stream-snoozed-"));
    roots.push(dataDir);
    const stores = openInboxStores(dataDir);
    const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
    let on = true;
    const stream = createInboxStreamPayload(stores, createInboxEventPayload(stores), () => on, () => "box_01M8PV5Z31XYPWTBAVWNMJYG2W");
    const seen: Record<string, unknown>[] = [];
    stores.subscribe((line) => void seen.push(stream(line) as Record<string, unknown>));
    const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
    const root = box.sendMessage({ project_id: project.id, author: AGENT, body: "Started.", subject: "Ledger import" }).message;
    box.setSnooze(root.thread_id, new Date(Date.now() + 3_600_000).toISOString());
    box.sendMessage({ project_id: project.id, author: AGENT, body: QUESTION, reply_to: root.id });
    on = false;
    box.sendMessage({ project_id: project.id, author: AGENT, body: "Done.", reply_to: root.id });
    const said = seen.filter((p) => p.kind === "message" || p.kind === "question");
    expect(said[0]!.thread_snoozed).toBeUndefined();
    // The reply and its question, while snoozed.
    expect(said.slice(1, -1).map((p) => [p.kind, p.thread_snoozed])).toEqual([["message", true], ["question", true]]);
    expect(said.at(-1)!.thread_snoozed).toBeUndefined();
  });
});

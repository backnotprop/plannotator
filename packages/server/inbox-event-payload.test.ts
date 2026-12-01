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
import { createInboxEventPayload } from "./inbox-event-payload";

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

/**
 * Multiple Inboxes: a guided review in a thread of another Inbox than the first is read, and marked Reviewed, in that
 * Inbox (inbox-guides.ts `inboxGuideRoute`), with no Inbox running. What can regress: "No such message" for the guide
 * of a thread in a second Inbox, or its Reviewed mark written nowhere.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { inboxGuideRoute } from "./inbox-guides";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a second Inbox's guided review is read and marked Reviewed in that Inbox", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-guides-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const prj = box.ensureProject({ name: "project", root });
  const sha256 = "a".repeat(64);
  const blob = inboxBlobPath(box.dir, sha256);
  mkdirSync(dirname(blob), { recursive: true });
  writeFileSync(blob, "{}");
  const guide = { sha256, input_sha256: "b".repeat(64), bytes: 2, title: "Retries", sections: 1, files: 1, additions: 1, deletions: 0, review: true as const };
  const { message } = box.sendMessage({ project_id: prj.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "Please review.", guide });
  const readPath = `/api/inbox/messages/${message.id}/guide`;
  const read = await inboxGuideRoute(new Request(`http://127.0.0.1${readPath}`), readPath, stores.first, "s", () => true, stores);
  expect(read!.status).toBe(200);
  const reviewedPath = `/api/inbox/messages/${message.id}/guide/reviewed`;
  const marked = await inboxGuideRoute(new Request(`http://127.0.0.1${reviewedPath}`, { method: "POST", body: JSON.stringify({ reviewed: [true] }) }), reviewedPath, stores.first, "s", () => true, stores);
  expect(marked!.status).toBe(200);
  expect(box.message(message.id)!.guide_reviewed).toEqual([true]);
  expect(stores.first.changesSince(0).some((line) => line.kind !== "project")).toBe(false);
});

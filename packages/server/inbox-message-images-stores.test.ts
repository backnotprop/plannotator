/**
 * Multiple Inboxes: a picture an agent's message in another Inbox shows is served from that message's Inbox
 * (inbox-message-images.ts), with no Inbox running. What can regress: the picture answered "No message".
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxImageCapture, inboxMessageImageRoute } from "./inbox-message-images";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("a picture in a second Inbox's message is served from that Inbox", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-images-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const work = join(root, "harbor");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "pixel.png"), Buffer.from(PIXEL, "base64"));
  const project = box.ensureProject({ name: "harbor", root: work });
  const message = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: "The chart: ![chart](pixel.png)" }).message;
  const path = `/api/inbox/messages/${message.id}/image?path=pixel.png`;
  const answer = await inboxMessageImageRoute(new Request(`http://127.0.0.1${path}`), new URL(`http://127.0.0.1${path}`), stores.first, undefined, stores);
  expect(answer!.status).toBe(200);
  expect(answer!.headers.get("Content-Type")).toBe("image/png");

  // The background capture copies it into that Inbox's own folder, on that Inbox's message.
  const capture = createInboxImageCapture(stores.first, { stores });
  capture.schedule(message.thread_id);
  await capture.idle();
  capture.stop();
  expect(box.message(message.id)!.inline_images?.map((image) => image.ref)).toEqual(["pixel.png"]);
});

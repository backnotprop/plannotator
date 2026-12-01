/**
 * Multiple Inboxes: a picture an agent's message in another Inbox shows is served from that message's Inbox
 * (inbox-message-images.ts), with no Inbox running. What can regress: the picture answered "No message".
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { captureInboxInlineImages } from "@plannotator/shared/inbox/inline-images";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxImageCapture, inboxMessageImageRoute } from "./inbox-message-images";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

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

test("a picture sent as bytes in a reply into a second Inbox is served from that Inbox's copy, not a file of that name", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-images-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const work = join(root, "harbor");
  mkdirSync(work, { recursive: true });
  // A different picture of the same name on the person's disk: never the one shown.
  writeFileSync(join(work, "chart.png"), Buffer.from(PIXEL, "base64"));
  const project = box.ensureProject({ name: "harbor", root: work });
  // The door keeps the sent bytes as a blob in the first Inbox's folder; the send captures them into the box.
  const sha = createHash("sha256").update(GIF).digest("hex");
  const held = inboxBlobPath(stores.first.dir, sha);
  mkdirSync(dirname(held), { recursive: true });
  writeFileSync(held, GIF);
  const body = "The chart: ![chart](chart.png)";
  const sentAt = "2026-11-30T00:00:00.000Z";
  const captured = await captureInboxInlineImages(box.dir, { body, root: work, sentAt, anywhere: true, files: new Map([["chart.png", { path: held, name: "chart.png" }]]) });
  expect(captured.failures).toEqual([]);
  const message = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "cloud-grok", session: "cloud.0123456789ab", name: null }, body, inline_images: captured.images }).message;
  const path = `/api/inbox/messages/${message.id}/image?path=chart.png`;
  const answer = await inboxMessageImageRoute(new Request(`http://127.0.0.1${path}`), new URL(`http://127.0.0.1${path}`), stores.first, undefined, stores);
  expect([answer!.status, Buffer.from(await answer!.arrayBuffer())]).toEqual([200, GIF]);
});

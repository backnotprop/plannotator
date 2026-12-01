/**
 * Multiple Inboxes: a thread held in an Inbox other than the first has its canvas, its Ask AI conversation, its pin,
 * its pinned artifacts and its snooze, each route looking the thread up in the Inbox holding it (no Inbox running).
 * Canvases and Ask AI conversations stay in the first Inbox's folder; a deletion in any Inbox sweeps them, and only
 * when no Inbox holds the thread. What can regress: a 404 for a second Inbox's thread; a canvas set aside because the
 * first Inbox does not hold its thread; a snooze in a second Inbox that never tells the windows.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canvasThreads } from "@plannotator/shared/inbox/canvas/store";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxArtifactPins } from "./inbox-artifact-pins";
import { createInboxAsk } from "./inbox-ask";
import { createInboxCanvas } from "./inbox-canvas";
import { createInboxPins } from "./inbox-pins";
import { createInboxSnoozes } from "./inbox-snooze";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01KWRP3333333333333333333Z";
const SRV = "srv";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const post = (path: string, body: Record<string, unknown>) =>
  new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: SRV, ...body }) });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-side-files-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };
  const thread = box.sendMessage({ project_id: project.id, author, subject: "Sync plan", body: "Here is the plan.\n\n```html\n<p>Sync plan</p>\n```" }).message;
  // A thread of the first Inbox's own, to delete there.
  const firstProject = stores.first.ensureProject({ name: "notes", root: "/work/notes" });
  const other = stores.first.sendMessage({ project_id: firstProject.id, author, body: "Scratch." }).message;
  return { stores, box, thread, other };
}

test("a canvas for a second Inbox's thread: its routes find the thread, and only that thread's deletion sets it aside", async () => {
  const w = world();
  const canvas = createInboxCanvas({ store: w.stores.first, stores: w.stores, serverSession: SRV, json, readBody, sessionMismatch: () => null });
  const path = `/api/inbox/threads/${w.thread.id}/canvas`;
  expect((await canvas.route(new Request(`http://127.0.0.1${path}`), path))!.status).toBe(200);
  const made = await canvas.apply(w.thread.id, { kind: "agent", name: "Agent", key: "a" }, 0, [{ add: "box", text: "Ledger", at: [0, 0] }]);
  expect(made.ok).toBe(true);
  // Kept in the first Inbox's folder, whichever Inbox holds the thread.
  expect(canvasThreads(w.stores.first.dir)).toEqual([w.thread.id]);
  // A deletion in the first Inbox leaves it: its thread is held in the second.
  w.stores.first.deleteThread(w.other.thread_id);
  expect(canvasThreads(w.stores.first.dir)).toEqual([w.thread.id]);
  // Its own thread's deletion, in the second Inbox, sets it aside.
  w.box.deleteThread(w.thread.thread_id);
  expect(canvasThreads(w.stores.first.dir)).toEqual([]);
});

test("Ask AI reads a second Inbox's thread", async () => {
  const w = world();
  const ask = createInboxAsk({ store: w.stores.first, stores: w.stores, serverSession: SRV, readBody, json, onChange: () => {}, token: "t", hostOf: () => null });
  stops.push(() => ask.stop());
  const path = `/api/inbox/threads/${w.thread.id}/ask`;
  const res = await ask.route(new Request(`http://127.0.0.1${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } }), new URL(`http://127.0.0.1${path}`), "local");
  expect(res!.status).toBe(200);
  expect(((await res!.json()) as { subject: string }).subject).toBe("Sync plan");
});

test("a pin, a pinned artifact and a snooze of a second Inbox's thread are kept there, and the snooze tells the windows", async () => {
  const w = world();
  const pins = createInboxPins({ store: w.stores.first, stores: w.stores, serverSession: SRV, readBody, json });
  const pinPath = `/api/inbox/threads/${w.thread.id}/pin`;
  const pinned = await pins.route(post(pinPath, { pinned: true }), new URL(`http://127.0.0.1${pinPath}`));
  expect(pinned!.status).toBe(200);
  expect(w.box.pins().map((pin) => pin.thread_id)).toEqual([w.thread.id]);
  expect(w.stores.first.pins()).toEqual([]);

  const artifacts = createInboxArtifactPins({ store: w.stores.first, stores: w.stores, serverSession: SRV, readBody, json });
  const key = w.box.threadArtifactRefs(w.thread.thread_id)[0]!.key;
  const artifactPinned = await artifacts.route(post("/api/inbox/artifact-pins", { thread_id: w.thread.id, key, pinned: true }), new URL("http://127.0.0.1/api/inbox/artifact-pins"));
  expect(artifactPinned!.status).toBe(200);
  expect(w.box.artifactPins().map((pin) => pin.key)).toEqual([key]);

  let told = 0;
  const snoozes = createInboxSnoozes({ store: w.stores.first, stores: w.stores, serverSession: SRV, readBody, json, tell: () => told++ });
  stops.push(() => snoozes.stop());
  const snoozePath = `/api/inbox/threads/${w.thread.id}/snooze`;
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const snoozed = await snoozes.route(post(snoozePath, { until }), new URL(`http://127.0.0.1${snoozePath}`));
  expect(snoozed!.status).toBe(200);
  expect(w.box.snoozes().map((snooze) => snooze.thread_id)).toEqual([w.thread.id]);
  expect(told).toBeGreaterThan(0);
});

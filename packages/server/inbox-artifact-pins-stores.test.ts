/**
 * Multiple Inboxes: a thread's pinned artifacts follow it to another Inbox (a move carries the pin), and the pin list,
 * the Wall and a pin's answer read every Inbox (inbox-artifact-pins.ts `artifactPinsEverywhere`), no Inbox running.
 *
 * The failures this guards: after a move the pinned artifact gone from the pin list and from the Wall (both read the
 * first Inbox only); a pin caught mid-move listed twice; and, with one Inbox, any answer that differs from the first
 * store's own.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { artifactPinsEverywhere, createInboxArtifactPins, inboxArtifactsPage } from "./inbox-artifact-pins";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = "box_01KWRP4444444444444444444Z";
const SRV = "srv";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world(two: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-artifact-pins-stores-")));
  roots.push(root);
  // A second between writes: pins have distinct times.
  let clock = Date.parse("2026-12-01T09:00:00.000Z");
  const stores = openInboxStores(join(root, "data"), { now: () => new Date((clock += 1000)) });
  if (two) stores.of(WORK);
  const ledger = stores.first.ensureProject({ name: "ledger", root: "/work/ledger" });
  const pinnedIn = (subject: string) => {
    const thread = stores.first.sendMessage({ project_id: ledger.id, author, subject, body: `The plan.\n\n\`\`\`html\n<p>${subject}</p>\n\`\`\`` }).message;
    const key = stores.first.threadArtifactRefs(thread.thread_id)[0]!.key;
    stores.first.setArtifactPinned(thread.thread_id, key, true);
    return { thread: thread.thread_id, key };
  };
  const routes = createInboxArtifactPins({ store: stores.first, stores, serverSession: SRV, readBody, json });
  const pinList = async () => ((await (await routes.route(new Request("http://127.0.0.1/api/inbox/artifact-pins", { headers: { "Sec-Fetch-Site": "same-origin" } }), new URL("http://127.0.0.1/api/inbox/artifact-pins")))!.json()) as { pins: { key: string }[] }).pins.map((pin) => pin.key);
  const wallPinned = async () => (await inboxArtifactsPage(stores.first, new URL("http://127.0.0.1/api/inbox/artifacts?pinned=1"), stores)).artifacts.map((row) => row.key);
  return { stores, pinnedIn, pinList, wallPinned };
}

test("a moved thread's pinned artifact is still in the pin list and on the Wall, once, in pin order", async () => {
  const w = world(true);
  const a = w.pinnedIn("Sync plan");
  const b = w.pinnedIn("Retry plan");
  w.stores.moveThread(a.thread, WORK);
  expect(w.stores.opened(WORK)!.artifactPins().map((pin) => pin.key)).toEqual([a.key]);
  expect(await w.pinList()).toEqual([a.key, b.key]);
  expect((await w.wallPinned()).sort()).toEqual([a.key, b.key].sort());
});

test("mid-move (a crash after the copy) the pin is listed once and the Wall shows its artifact once", async () => {
  const w = world(true);
  const a = w.pinnedIn("Sync plan");
  expect(() =>
    w.stores.moveThread(a.thread, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  expect(artifactPinsEverywhere(w.stores).map((pin) => pin.key)).toEqual([a.key]);
  expect(await w.pinList()).toEqual([a.key]);
  expect(await w.wallPinned()).toEqual([a.key]);
});

test("one Inbox: the pin list is the first store's own", async () => {
  const w = world(false);
  const a = w.pinnedIn("Sync plan");
  expect(artifactPinsEverywhere(w.stores)).toBe(w.stores.first.artifactPins());
  expect(await w.pinList()).toEqual([a.key]);
});

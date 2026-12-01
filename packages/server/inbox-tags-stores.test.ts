/**
 * Multiple Inboxes: the person's Priority and tag writes (inbox-priority.ts, inbox-thread-tags.ts, inbox-tags-stores.ts)
 * land in the Inbox store that holds the thread or the tag, with no Inbox running. What can regress: "No thread" for a
 * thread in a second Inbox, a merged tag's id refused there, or a rename, delete or colour that changes one Inbox's
 * copy of a tag the window shows as one.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxPriority } from "./inbox-priority";
import { createInboxThreadTags } from "./inbox-thread-tags";
import { personTagChange, personTagCreate } from "./inbox-tags-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";
const person = { kind: "person" } as const;

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-tags-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = box.startPersonThread({ project_id: project.id, body: "Retry the worker.", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "k1" }).message;
  const route = { serverSession: "srv", readBody: (req: Request) => req.json() as Promise<Record<string, unknown>>, json: (body: unknown, status = 200) => Response.json(body, { status }) };
  return { stores, box, thread, route };
}

const post = (path: string, body: unknown) => new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) });

test("Add to Priority on a thread in a second Inbox is kept there, nothing in the first", async () => {
  const { stores, box, thread, route } = world();
  const priority = createInboxPriority({ stores, ...route });
  const path = `/api/inbox/threads/${thread.thread_id}/priority`;
  const res = await priority.route(post(path, { priority: true }), new URL(`http://127.0.0.1${path}`));
  expect(res!.status).toBe(200);
  expect(box.priorities().threads.map((entry) => entry.thread_id)).toEqual([thread.thread_id]);
  expect(stores.first.priorities().threads).toEqual([]);
});

test("the merged tag (the first Inbox's id for its name) put on a second Inbox's thread is that Inbox's tag of the name, and comes off", async () => {
  const { stores, box, thread, route } = world();
  const shown = stores.first.createInitiative({ name: "Payments", by: person });
  const tags = createInboxThreadTags({ stores, ...route });
  const path = `/api/inbox/threads/${thread.thread_id}/tags`;
  const on = await tags.route(post(path, { tag: shown.id, on: true }), new URL(`http://127.0.0.1${path}`));
  expect(on!.status).toBe(200);
  // The answer reads as the list shows the tag; the mark is the second Inbox's own tag of the name.
  expect(((await on!.json()) as { tags: string[] }).tags).toEqual([shown.id]);
  const own = box.initiatives().find((tag) => tag.name === "Payments")!;
  expect(box.threadTags(thread.thread_id)).toEqual([own.id]);
  expect(stores.first.threadTagMarkList()).toEqual([]);
  const off = await tags.route(post(path, { tag: shown.id, on: false }), new URL(`http://127.0.0.1${path}`));
  expect(((await off!.json()) as { tags: string[] }).tags).toEqual([]);
  expect(box.threadTags(thread.thread_id)).toEqual([]);
});

test("a tag only a second Inbox keeps is renamed there, and a name two Inboxes keep is renamed, deleted and brought back in both", () => {
  const { stores, box } = world();
  const only = box.createInitiative({ name: "Bugs", by: person });
  expect(personTagChange(stores, only.id, { op: "rename", name: "Defects" }).name).toBe("Defects");
  expect(box.initiative(only.id)!.name).toBe("Defects");

  const shown = stores.first.createInitiative({ name: "Payments", by: person });
  const copy = box.createInitiative({ name: "payments", by: person });
  personTagChange(stores, shown.id, { op: "rename", name: "Billing" });
  expect([stores.first.initiative(shown.id)!.name, box.initiative(copy.id)!.name]).toEqual(["Billing", "Billing"]);
  personTagChange(stores, shown.id, { op: "delete" });
  expect([stores.first.initiative(shown.id)!.deleted_at, box.initiative(copy.id)!.deleted_at].every((at) => at !== null)).toBe(true);
  personTagChange(stores, shown.id, { op: "restore" });
  expect([stores.first.initiative(shown.id)!.deleted_at, box.initiative(copy.id)!.deleted_at]).toEqual([null, null]);
});

test("a rename to a name another Inbox's tag has is refused before any copy changes", () => {
  const { stores, box } = world();
  const shown = stores.first.createInitiative({ name: "Payments", by: person });
  const copy = box.createInitiative({ name: "Payments", by: person });
  box.createInitiative({ name: "Billing", by: person });
  expect(() => personTagChange(stores, shown.id, { op: "rename", name: "Billing" })).toThrow("There is already a tag named Billing.");
  expect([stores.first.initiative(shown.id)!.name, box.initiative(copy.id)!.name]).toEqual(["Payments", "Payments"]);
});

test("New tag with a name a second Inbox keeps is refused, as in one Inbox", () => {
  const { stores, box } = world();
  box.createInitiative({ name: "Bugs", by: person });
  expect(() => personTagCreate(stores, "bugs")).toThrow("There is already a tag named Bugs.");
  expect(stores.first.initiatives()).toEqual([]);
});

test("New tag from a window showing a second Inbox is made there, not in the first; a name the first keeps is still refused", () => {
  const { stores, box } = world();
  const made = personTagCreate(stores, "Payments", box);
  expect(box.initiative(made.id)?.name).toBe("Payments");
  expect(stores.first.initiatives()).toEqual([]);
  stores.first.createInitiative({ name: "Bugs", by: person });
  expect(() => personTagCreate(stores, "bugs", box)).toThrow("There is already a tag named Bugs.");
  expect(box.initiatives().map((tag) => tag.name)).toEqual(["Payments"]);
});

test("a tag's colour is set on every Inbox's copy of its name, and on a tag only a second Inbox keeps", async () => {
  const { stores, box, route } = world();
  const shown = stores.first.createInitiative({ name: "Payments", by: person });
  const copy = box.createInitiative({ name: "Payments", by: person });
  const only = box.createInitiative({ name: "Bugs", by: person });
  const tags = createInboxThreadTags({ stores, ...route });
  const at = "2026-12-01T10:00:00.000Z";
  for (const tag of [shown.id, only.id]) {
    const res = await tags.route(post("/api/inbox/tag-colours", { tag, colour: "green", at }), new URL("http://127.0.0.1/api/inbox/tag-colours"));
    expect(res!.status).toBe(200);
  }
  expect([stores.first.tagLook(shown.id)?.colour, box.tagLook(copy.id)?.colour, box.tagLook(only.id)?.colour]).toEqual(["green", "green", "green"]);
});

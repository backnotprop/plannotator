/**
 * A new super thread is made once per key (inbox-super-routes.ts `createOnce`, the window's key kept on the record as
 * `create_key`), as a routine is: the answer lost on the way back (the forward timed out, the network dropped) and the
 * person pressing Create again with the dialog's same key get the one super thread, never two polling and starting
 * agents. And its folder, as a routine's, must be there on the computer that runs it (a phone or another computer can
 * name any path). A temp data dir, no network, no Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxSuperThreads } from "./inbox-super";
import { superThreadsRoute } from "./inbox-super-routes";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const SESSION = "0".repeat(32);

test("the same key twice, or at once, makes one super thread; another key makes another", async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-once-")));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const superThreads = createInboxSuperThreads({ dataDir, store, on: () => true, resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }), githubToken: async () => null, githubFetch: async () => new Response("[]") });
  cleanups.push(() => superThreads.stop());
  const create = async (key: string) => {
    const req = new Request("http://127.0.0.1/api/inbox/super", { method: "POST", body: JSON.stringify({ name: "harbor PRs", triggers: [{ kind: "github" }], reach: "every", grouping: "per_item", idempotency_key: key }) });
    const answer = await superThreadsRoute(req, "/api/inbox/super", { superThreads, on: () => true, serverSession: SESSION, json: (body, status) => Response.json(body, { status: status ?? 200 }), readBody: async (r) => (await r.json()) as Record<string, unknown>, farWindow: () => true });
    return ((await answer!.json()) as { super: { id: string } & Record<string, unknown> }).super;
  };
  const first = await create("press-1");
  const again = await create("press-1");
  expect(again.id).toBe(first.id);
  expect("create_key" in first).toBe(false);
  const [a, b] = await Promise.all([create("press-2"), create("press-2")]);
  expect(a.id).toBe(b.id);
  expect(a.id).not.toBe(first.id);
  expect(superThreads.list().map((row) => row.id).sort()).toEqual([first.id, a.id].sort());
});

test("a folder that is not there, on the computer that runs it, is refused with a routine's words and makes nothing", async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-super-folder-")));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = InboxStore.open(dataDir);
  const superThreads = createInboxSuperThreads({ dataDir, store, on: () => true, resolveProject: async (p) => store.ensureProject({ name: "harbor", root: p }), githubToken: async () => null, githubFetch: async () => new Response("[]") });
  cleanups.push(() => superThreads.stop());
  const watch = { name: "checkout errors", triggers: [{ kind: "watch", what: "Anything new in the checkout errors.", every_minutes: 10 }] };
  const gone = join(dataDir, "no-such-folder");
  await expect(superThreads.create({ ...watch, folder: { path: gone } } as never)).rejects.toMatchObject({ code: "folder_missing", message: `${gone} isn't there.` });
  expect(superThreads.list()).toEqual([]);
  const made = await superThreads.create({ ...watch, folder: { path: dataDir } } as never);
  expect(made.folder).toHaveProperty("project_id");
});

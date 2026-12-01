/**
 * Multiple Inboxes: a running-app prototype's site in a thread held in another Inbox than the first
 * (inbox-live.ts `stores`), with no Inbox running and no app started. What can regress: "No thread" for that thread's
 * site, or "no such site", because the route looks the thread and its sites up in the first Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxLiveSites } from "./inbox-live";

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG8F";
const SITE = "liv_0123456789abcdef";

test("a thread's site in a second Inbox is found and annotated there", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-live-stores-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const stores = openInboxStores(dataDir);
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_a", name: null },
    body: "Which layout?",
    live_sites: [{ id: SITE, url: "http://127.0.0.1:9/", opened_by: "agent" }],
  }).message;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const live = createInboxLiveSites({
    store: stores.first,
    stores,
    serverSession: "srv",
    dataDir,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json,
    errorResponse: (error) => (error instanceof InboxError ? json({ code: error.code }, 404) : json({ code: "error" }, 500)),
    localOnly: () => json({ code: "local_only" }, 403),
    port: () => 1,
    bridge: null,
  });
  stops.push(() => live.stop());
  const read = await live.route(new Request(`http://127.0.0.1/api/inbox/threads/${asked.thread_id}/live/${SITE}`), `/api/inbox/threads/${asked.thread_id}/live/${SITE}`, "local");
  // Past the thread and the site: only the live bridge, which this test starts none of, is missing.
  expect(await read!.json()).toEqual({ code: "live_unavailable" });
  const path = `/api/inbox/threads/${asked.thread_id}/live/${SITE}/annotations`;
  const saved = await live.route(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify({ serverSession: "srv", annotation: { id: "ann_1", type: "COMMENT", text: "Wider", pageUrl: "/" } }) }), path, "local");
  expect(saved!.status).toBe(200);
  // Written in the Inbox holding the thread, on its site; nothing in the first.
  expect(box.annotation("ann_1")).toMatchObject({ thread_id: asked.thread_id, live: { site_id: SITE } });
  expect(stores.first.annotation("ann_1")).toBeNull();
});

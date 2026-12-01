/**
 * Multiple Inboxes: a file an agent's message names, in a thread held in an Inbox other than the first, is viewed,
 * attached when commented on, and its attachment opened in an app, through the open-in route's own handler (no Inbox
 * running, nothing launched: a stand-in launcher). What can regress: "not found" for a file the message names, "No
 * message" on attach, and "No attachment" on Open in, because the route read the first Inbox alone; and a cloud
 * agent's message there opening files on this computer, because its author was looked up in the first Inbox alone.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CLOUD_HOSTS } from "@plannotator/core/inbox-cloud";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxOpenInRoute, type InboxOpenInLauncher } from "./inbox-open-in";

type Json = Record<string, any>;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01M8PVAZ31XYPWTBAVWNMJYG2W";
const SESSION = "srv-session";

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-open-in-stores-")));
  roots.push(root);
  const home = join(root, "home");
  const project = join(root, "project");
  for (const dir of [home, join(project, "docs")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, "docs", "plan.md"), "# Plan\n\nShip it.\n");
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const prj = box.ensureProject({ name: "project", root: project });
  const message = box.sendMessage({ project_id: prj.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "See docs/plan.md." }).message;
  const opened: string[] = [];
  const launcher: InboxOpenInLauncher = {
    platform: "darwin",
    apps: () => [],
    reveal: async () => ({ ok: false }) as never,
    openWithApp: async () => ({ ok: false }) as never,
    openWithSystemDefault: async (path) => {
      opened.push(path);
      return { ok: true } as never;
    },
  };
  const route = createInboxOpenInRoute({
    store: stores.first,
    stores,
    serverSession: SESSION,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    localOnly: () => Response.json({ code: "local_only" }, { status: 403 }),
    launcher,
    codeReviewOn: () => false,
    shapeRoot: () => null,
    repoRoots: () => [],
    threadPulls: () => [],
    pullFile: async () => null,
    home,
  } as never);
  const call = async (req: Request): Promise<{ status: number; body: Json }> => {
    try {
      const response = (await route(req, new URL(req.url).pathname, "local"))!;
      return { status: response.status, body: (await response.json()) as Json };
    } catch (error) {
      if (error instanceof InboxError) return { status: 400, body: { code: error.code } };
      throw error;
    }
  };
  const post = (path: string, body: Json) =>
    call(new Request(`http://127.0.0.1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: SESSION, ...body }) }));
  return { box, message, project, opened, call, post };
}

test("a file a second Inbox's message names opens in the pane, is attached there when commented on, and its attachment opens in an app", async () => {
  const w = world();
  const query = new URLSearchParams({ thread: w.message.thread_id, message: w.message.id, path: "docs/plan.md" });
  const view = await w.call(new Request(`http://127.0.0.1/api/inbox/open-in/file/view?${query}`));
  expect(view.body).toMatchObject({ found: true, contents: "# Plan\n\nShip it.\n" });

  const attached = await w.post("/api/inbox/open-in/file/attach", { thread: w.message.thread_id, message: w.message.id, path: "docs/plan.md" });
  expect(attached.status).toBe(200);
  const kept = w.box.message(w.message.id)!.attachments ?? [];
  expect(kept.map((file) => file.path)).toEqual([join(w.project, "docs", "plan.md")]);

  const open = await w.post("/api/inbox/open-in", { attachment_id: kept[0]!.id, app_id: "default" });
  expect(open.status).toBe(200);
  expect(w.opened).toEqual([join(w.project, "docs", "plan.md")]);
});

test("a file a cloud agent's message in a second Inbox names is not found, shown or attached, as in the first", async () => {
  const w = world();
  const cloud = w.box.sendMessage({ project_id: w.message.project_id, reply_to: w.message.id, author: { kind: "agent", host: INBOX_CLOUD_HOSTS.other, session: "cloud.0123456789ab", name: "Fixer" }, body: "See docs/plan.md." }).message;
  const query = new URLSearchParams({ thread: cloud.thread_id, message: cloud.id, path: "docs/plan.md" });
  const view = await w.call(new Request(`http://127.0.0.1/api/inbox/open-in/file/view?${query}`));
  expect([view.status, view.body.found, view.body.contents]).toEqual([200, false, undefined]);
  const attached = await w.post("/api/inbox/open-in/file/attach", { thread: cloud.thread_id, message: cloud.id, path: "docs/plan.md" });
  expect([attached.status, attached.body.code]).toEqual([400, "attachment_missing"]);
  expect(w.box.message(cloud.id)!.attachments ?? []).toEqual([]);
});

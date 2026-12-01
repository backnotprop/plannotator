/**
 * Multiple Inboxes: the saved line's Resume (inbox-resume-saved.ts) reads the saved reply in the Inbox holding its
 * thread, with no Inbox running and no agent started. What can regress: "No message" for a reply saved in a second
 * Inbox's thread.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxResumeSaved } from "./inbox-resume-saved";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("Resume finds a reply saved in a second Inbox's thread there (one already on its way answers as it is)", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-resume-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const work = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const project = work.ensureProject({ name: "harbor", root: "/work/harbor" });
  const author = { kind: "agent" as const, host: "claude-code", session: "ses-ended", name: null };
  const asked = work.sendMessage({ project_id: project.id, author, body: "Retry 3 times?", subject: "Retry policy", wakes: true, idempotency_key: "asked" }).message;
  const saved = work.sendReply(asked.id, { words: "Yes.", idempotency_key: "r1" }).reply;
  work.recordDelivery(work.deliveryIdOf(saved, "ses-ended"), { host: "claude-code", session: "ses-ended" });
  const routes = createInboxResumeSaved({
    store: stores.first,
    storeOf: (id) => stores.forMessage(id),
    // Nothing is started: a reply already delivered answers before any launch is asked for.
    launch: {} as never,
    live: { askerLive: () => false },
    resolveProject: async () => project,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  const path = `/api/inbox/messages/${saved.id}/resume`;
  const res = await routes.route(new Request(`http://127.0.0.1${path}`, { method: "POST", body: "{}" }), new URL(`http://127.0.0.1${path}`), null);
  expect(res!.status).toBe(200);
  expect(((await res!.json()) as { message: { id: string } }).message.id).toBe(saved.id);
});

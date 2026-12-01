/**
 * Multiple Inboxes: a thread held in an Inbox other than the first exports and posts its decisions, shows its step
 * lists, and has a message taken back, each read in the Inbox holding it (no Inbox running). What can regress: "No such
 * thread" for a second Inbox's thread; a take-back whose files are left out of the draft without a word because the
 * version sent is that Inbox's blob, not the first's.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { inboxDecisionExportRoute } from "./inbox-decision-export";
import { postThreadDecisions } from "./inbox-decision-post";
import { createInboxStepsRoute } from "./inbox-steps";
import { createInboxTakeBack } from "./inbox-take-back";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01KWRQ4444444444444444444Z";
const SRV = "srv";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const ASK = [":::question", "Retry a 409?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-decisions-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = box.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, subject: "Retries", body: ASK }).message;
  return { stores, box, project, asked };
}

test("a second Inbox's thread exports its decisions, is found to post them, and shows its step lists", async () => {
  const w = world();
  const exported = await inboxDecisionExportRoute(new URL(`http://127.0.0.1/api/inbox/threads/${w.asked.thread_id}/decisions?format=json`), w.stores.first, { version: "test", stores: w.stores });
  expect(exported!.status).toBe(200);
  expect(((await exported!.json()) as { thread: { subject: string } }).thread.subject).toBe("Retries");
  // Found: refused only because no pull request is on the thread (never "No such thread").
  const posted = await postThreadDecisions(w.stores.first, w.asked.thread_id, { pull: "acme/notes#12" }, { runtime: {} as never, version: "test", stores: w.stores });
  expect(posted.body).toMatchObject({ code: "pull_not_on_thread" });
  const steps = createInboxStepsRoute({ store: w.stores.first, stores: w.stores, serverSession: SRV, live: { runStateOf: () => null, lastHeardOf: () => null, lastIdleOf: () => null } as never, stepsOn: () => true, json });
  const path = `/api/inbox/threads/${w.asked.thread_id}/steps`;
  expect(steps.route(new Request(`http://127.0.0.1${path}`), path)!.status).toBe(200);
});

test("a message taken back in a second Inbox keeps its file in the draft, received again in the first Inbox's folder", async () => {
  const w = world();
  const received = await receiveInboxUpload(w.stores.first.dir, "plan.txt", new Response("the plan").body!, { at: new Date().toISOString() });
  const attachments = await inboxUploadAttachments(w.stores.first.dir, [received.upload_id], new Date().toISOString(), w.box.dir);
  const sent = w.box.startPersonThread({ project_id: w.project.id, body: "See the plan.", to: { host: "pi", session: "s" }, idempotency_key: "k", attachments });
  // Only the second Inbox has the version sent (the first Inbox's own sweep took its copy).
  rmSync(inboxBlobPath(w.stores.first.dir, received.sha256));
  const takeBack = createInboxTakeBack({ store: w.stores.first, stores: w.stores, serverSession: SRV, readBody: async (req) => (await req.json()) as Record<string, unknown>, json });
  const path = `/api/inbox/messages/${sent.message.id}/take-back`;
  const res = await takeBack.route(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify({ serverSession: SRV }) }), new URL(`http://127.0.0.1${path}`));
  expect(res!.status).toBe(200);
  const answer = (await res!.json()) as { compose: { files: { upload_id: string }[] } };
  expect(answer.compose.files).toHaveLength(1);
  expect(existsSync(inboxBlobPath(w.stores.first.dir, received.sha256))).toBe(true);
  expect(w.box.message(sent.message.id)!.taken_back_at).toBeTruthy();
});

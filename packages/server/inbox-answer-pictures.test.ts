/**
 * A picture pasted into a question card's answer, sent: the files a Send attaches are the window's and the answers'
 * own (`replyAttachments`, the reply route's), so a Send that lists no uploads (a reply held for this computer and
 * applied when it is back, the phone app, a tab that never drew the picture) still gives the agent the file by its
 * path; a file that is gone is named; the store never sends an answer's file it was not given; and Take back makes it
 * that answer's pending upload again, so a second Send attaches it anew and names the new reply's file. On a real
 * store in a temp dir, with the take-back route in-process (no Inbox).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxReplyDraft } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { receiveInboxUpload, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { replyAttachments } from "./inbox-reply-files";
import { createInboxTakeBack } from "./inbox-take-back";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BODY = ["The landing page is drafted.", "", ":::question", "Which hero image for the landing page?", "", "- [ ] Dunes", "- [ ] Harbor at dusk", ":::"].join("\n");

async function world() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-answer-pictures-")));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: BODY }).message;
  const upload = await receiveInboxUpload(store.dir, "hero.png", new Blob([PNG]).stream(), { at: new Date(0).toISOString() });
  const question = () => store.questionsOf(asked.id)[0]!;
  const q = question();
  store.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: [], other: "This one, cropped", images: [{ path: `${upload.upload_id}/hero.png`, name: "hero" }] } }]);
  // The reply route's Send, as a reply held for this computer arrives when it is back: the answers listed, no uploads.
  const send = async (key: string, uploads?: unknown[]) => {
    const now = question();
    const body = { idempotency_key: key, words: "", questions: [{ key: now.key, revision: now.revision }], seen_through_seq: 0, ...(uploads ? { uploads } : {}) };
    const { attachments } = await replyAttachments(store, asked.id, body, new Date().toISOString());
    return store.sendReply(asked.id, { ...body, ...(attachments.length > 0 ? { attachments } : {}) }).reply;
  };
  const route = createInboxTakeBack({ store, serverSession: "s", readBody: async () => ({}), json: (body, status = 200) => Response.json(body, { status }) });
  const takeBack = async (id: string) => {
    const url = new URL(`http://127.0.0.1/api/inbox/messages/${id}/take-back`);
    return (await (await route.route(new Request(url, { method: "POST", body: "{}" }), url))!.json()) as { draft: InboxReplyDraft | null };
  };
  return { dir, store, asked, upload, question, send, takeBack };
}

const agentLine = (path: string) => `**Attached images:**\n- [hero] \`${path}\``;

test("a Send that lists no uploads (a held reply applied here) attaches the answer's picture, and the agent reads its path in the data folder", async () => {
  const { dir, send, question } = await world();
  const reply = await send("held-1");
  expect(reply.attachments?.map((a) => [a.name, a.kind])).toEqual([["hero.png", "image"]]);
  const file = reply.attachments![0]!;
  expect(file.path.startsWith(dir)).toBe(true);
  expect(readFileSync(file.path)).toEqual(PNG);
  expect(reply.body).toContain(agentLine(file.path));
  expect(question().answer?.images).toEqual([{ path: `${file.id}/hero.png`, name: "hero" }]);
});

test("a file that is gone is named: an answer's by its file name, the window's by its place in uploads", async () => {
  const { store, upload, send } = await world();
  const other = await receiveInboxUpload(store.dir, "notes.txt", new Blob(["n"]).stream(), { at: new Date(0).toISOString() });
  removeInboxUploads(store.dir, [upload.upload_id]);
  await expect(send("send-1", [other.upload_id])).rejects.toMatchObject({ code: "upload_not_found", message: expect.stringContaining("hero.png"), details: { field: "questions" } });
  await expect(send("send-2", ["upl_00000000000000000000000000"])).rejects.toMatchObject({ code: "upload_not_found", details: { field: "uploads[0]" } });
});

test("the store never sends an answer's file it was not given", async () => {
  const { store, asked, question } = await world();
  const q = question();
  expect(() => store.sendReply(asked.id, { idempotency_key: "bare-1", words: "", questions: [{ key: q.key, revision: q.revision }] })).toThrow(/hero\.png/);
  expect(question().sent_reply_id ?? null).toBeNull();
});

test("Take back puts the picture back in the answer, not the box; Send again attaches it anew and names the new reply's file", async () => {
  const { send, takeBack, question } = await world();
  const first = await send("send-1");
  const taken = await takeBack(first.id);
  expect(taken.draft?.files ?? []).toEqual([]);
  const back = question().answer?.images ?? [];
  expect(back).toHaveLength(1);
  expect(back[0]!.path).toMatch(/^upl_[0-9A-Z]+\/hero\.png$/);
  const second = await send("send-2");
  expect(second.attachments).toHaveLength(1);
  expect(second.attachments![0]!.id).not.toBe(first.attachments![0]!.id);
  expect(second.body).toContain(agentLine(second.attachments![0]!.path));
  expect(second.body).not.toContain(first.attachments![0]!.path);
});

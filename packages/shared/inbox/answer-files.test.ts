/**
 * A picture pasted into a question card's answer (answer-files.ts): the pick keeps it only as a pending upload of
 * this Inbox, the sweep keeps that upload while the pick waits, and the Send makes it the reply's attachment, names it
 * under its question in what the agent reads, and leaves the sent answer naming the attachment so the card still
 * shows it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { InboxStore } from "./store";
import { inboxUploadAttachments, receiveInboxUpload } from "./uploads";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const block = [":::question", "Which hero image for the landing page?", "", "- [ ] Dunes", "- [ ] Harbor at dusk", ":::"].join("\n");

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-answer-files-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const message = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body: `Pick one.\n\n${block}` }).message;
  const upload = await receiveInboxUpload(store.dir, "hero.png", new Blob([PNG]).stream(), { at: new Date(0).toISOString() });
  const question = store.questionsOf(message.id)[0]!;
  const answer = (images: QuestionAnswer["images"]): QuestionAnswer => ({ v: 1, key: question.key, kind: "single", prompt: question.prompt, selected: [], other: "This one, cropped", images });
  return { store, message, upload, question, answer };
}

describe("files in a question's answer", () => {
  test("a pick keeps a pending upload of this Inbox, and the sweep keeps it while the pick waits", async () => {
    const { store, message, upload, question, answer } = await world();
    expect(() => store.savePicks(message.id, [{ key: question.key, revision: question.revision, answer: answer([{ path: "upl_00000000000000000000000000/x.png", name: "x" }]) }])).toThrow();
    store.savePicks(message.id, [{ key: question.key, revision: question.revision, answer: answer([{ path: `${upload.upload_id}/hero.png`, name: "hero" }]) }]);
    expect(store.questionsOf(message.id)[0]!.answer?.images).toEqual([{ path: `${upload.upload_id}/hero.png`, name: "hero" }]);
    expect(store.commentPictureUploadIds().has(upload.upload_id)).toBe(true);
  });

  test("the Send names the file under its question by its path on disk, and the sent answer names the attachment", async () => {
    const { store, message, upload, question, answer } = await world();
    store.savePicks(message.id, [{ key: question.key, revision: question.revision, answer: answer([{ path: `${upload.upload_id}/hero.png`, name: "hero" }]) }]);
    const attachments = await inboxUploadAttachments(store.dir, [upload.upload_id], new Date(1).toISOString());
    const picked = store.questionsOf(message.id)[0]!;
    const { reply } = store.sendReply(message.id, { idempotency_key: "send-1", words: "", questions: [{ key: picked.key, revision: picked.revision }], attachments });
    expect(reply.body).toContain(`Q1. Which hero image for the landing page? (line 4)\nAnswer: Other: This one, cropped\n**Attached images:**\n- [hero] \`${attachments[0]!.path}\``);
    const sent = store.questionsOf(message.id)[0]!;
    expect(sent.answer?.images).toEqual([{ path: `${attachments[0]!.id}/hero.png`, name: "hero" }]);
    expect(store.commentPictureUploadIds().has(upload.upload_id)).toBe(false);
  });
});

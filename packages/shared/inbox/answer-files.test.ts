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
import { parseQuestionAnswer, type QuestionAnswer } from "@plannotator/core/question-block";
import { splitInboxReplyBody } from "@plannotator/core/inbox-questions";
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

  test("no cap; a kept file keeps its stored name; a save without `images` keeps them; `[]` and a skip take them out", async () => {
    const { store, message, answer } = await world();
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => receiveInboxUpload(store.dir, `shot-${i}.png`, new Blob([PNG]).stream(), { at: new Date(0).toISOString() })));
    const files = many.map((u) => ({ path: `${u.upload_id}/${u.name}`, name: u.name.replace(/\.png$/, "") }));
    const save = (next: QuestionAnswer) => {
      const q = store.questionsOf(message.id)[0]!;
      store.savePicks(message.id, [{ key: q.key, revision: q.revision, answer: next }]);
      return store.questionsOf(message.id)[0]!.answer;
    };
    expect(save(answer(files))?.images).toHaveLength(12);
    expect(save(answer([{ ...files[0]!, name: "renamed", kind: "file" }, ...files.slice(1)]))?.images?.[0]).toEqual(files[0]);
    // The phone app or an older window saves the note only.
    const { images: _drop, ...older } = answer(undefined);
    expect(save({ ...older, note: "brighter" })?.images).toHaveLength(12);
    expect(save({ ...answer(files), skipped: true, other: undefined })?.images).toBeUndefined();
    save(answer(files.slice(0, 1)));
    expect(save(answer([]))?.images).toBeUndefined();
  });

  test("a malformed `images` field is ignored, never the whole answer", () => {
    const parsed = parseQuestionAnswer({ v: 1, key: "q-0000abcd", kind: "single", prompt: "Which?", selected: [], other: "This one", images: [{ path: 3 }] });
    expect(parsed).toMatchObject({ other: "This one" });
    expect(parsed?.images).toBeUndefined();
    expect(parseQuestionAnswer({ v: 1, key: "q-0000abcd", kind: "single", prompt: "Which?", selected: [], images: [] })?.images).toEqual([]);
  });

  test("a Send's answer uploads are what the listed answers hold, so a Send that lists no uploads still carries them", async () => {
    const { store, message, upload, question, answer } = await world();
    store.savePicks(message.id, [{ key: question.key, revision: question.revision, answer: answer([{ path: `${upload.upload_id}/hero.png`, name: "hero" }]) }]);
    expect(store.replyAnswerUploads(message.id, [{ key: question.key, revision: question.revision + 1 }])).toEqual([{ upload_id: upload.upload_id, file: "hero.png" }]);
    expect(store.replyAnswerUploads(message.id, [])).toEqual([]);
  });

  test("the Send names the file under its question by its path on disk, and the sent answer names the attachment", async () => {
    const { store, message, upload, question, answer } = await world();
    store.savePicks(message.id, [{ key: question.key, revision: question.revision, answer: answer([{ path: `${upload.upload_id}/hero.png`, name: "hero" }]) }]);
    const attachments = await inboxUploadAttachments(store.dir, [upload.upload_id], new Date(1).toISOString());
    const picked = store.questionsOf(message.id)[0]!;
    const { reply } = store.sendReply(message.id, { idempotency_key: "send-1", words: "", questions: [{ key: picked.key, revision: picked.revision }], attachments });
    expect(reply.body).toContain(`Q1. Which hero image for the landing page? (line 4)\nAnswer: Other: This one, cropped\n**Attached images:**\n- [hero] \`${attachments[0]!.path}\``);
    // The person's own copy reads that section as answers (drawn from the questions), not as their words.
    expect(splitInboxReplyBody(reply.body)).toEqual({ words: "", answers: true, rest: "", changed: true });
    const sent = store.questionsOf(message.id)[0]!;
    expect(sent.answer?.images).toEqual([{ path: `${attachments[0]!.id}/hero.png`, name: "hero" }]);
    expect(store.commentPictureUploadIds().has(upload.upload_id)).toBe(false);
  });
});

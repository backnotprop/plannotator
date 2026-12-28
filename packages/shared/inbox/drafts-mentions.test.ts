/**
 * A New message draft keeps the threads its words mention (`InboxDraft.mentions`), by the reply draft's own rules: each
 * stays only while its label stands in the words. What regresses: a reopened draft whose `[[` pick is plain words (the
 * agent then never gets the thread), a pick carried on after its words were taken out, and a save refused for a pick,
 * which would lose the words.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInboxDraft, saveInboxDraft } from "./drafts";

const dir = mkdtempSync(join(tmpdir(), "plannotator-drafts-mentions-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const AT = "2026-12-28T03:00:00.000Z";
const THREAD = "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const mention = { thread_id: THREAD, title: "Retry worker", label: "Retry worker", at: 5 };

test("a draft's picked threads come back as saved", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT2";
  saveInboxDraft(dir, id, { body: "Read Retry worker first", mentions: [mention] }, AT);
  expect(readInboxDraft(dir, id)).toMatchObject({ mentions: [mention] });
});

test("a pick whose words are gone leaves the draft, and a draft with none has no field", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT3";
  const first = saveInboxDraft(dir, id, { body: "Read Retry worker first", mentions: [mention] }, AT);
  saveInboxDraft(dir, id, { body: "Read the retry code", mentions: [mention], base: first.updated_at }, AT);
  expect(readInboxDraft(dir, id)).not.toHaveProperty("mentions");
});

test("a pick that isn't one never refuses the save: the words are kept", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT4";
  saveInboxDraft(dir, id, { body: "Read Retry worker", mentions: [{ thread_id: "nope" }, null] }, AT);
  expect(readInboxDraft(dir, id)?.body).toBe("Read Retry worker");
  expect(readInboxDraft(dir, id)).not.toHaveProperty("mentions");
});

test("a save that says nothing of mentions (a window from before them) keeps the draft's, moved with its words", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT5";
  const first = saveInboxDraft(dir, id, { body: "Read Retry worker first", mentions: [mention] }, AT);
  saveInboxDraft(dir, id, { body: "Please read Retry worker first", base: first.updated_at }, AT);
  expect(readInboxDraft(dir, id)).toMatchObject({ mentions: [{ ...mention, at: 12 }] });
});

/**
 * A draft kept from New coordinator keeps its chip (`InboxDraft.coordinator`, coordinator/coordinatorCompose.tsx): saved
 * only as `true`, so a reopened draft is New coordinator again. And a record with a field this build does not know is
 * still read and listed, as every build since drafts began reads it (`parseDraft` keeps what it does not know), so a
 * draft saved by a newer build never vanishes from an older one's Drafts.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listInboxDrafts, readInboxDraft, saveInboxDraft } from "./drafts";

const dir = mkdtempSync(join(tmpdir(), "plannotator-drafts-coordinator-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const AT = "2026-12-05T10:00:00.000Z";

test("the chip is kept only as true; anything else is no field", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FC1";
  saveInboxDraft(dir, id, { body: "Look after the harbor release.", coordinator: true }, AT);
  expect(readInboxDraft(dir, id)?.coordinator).toBe(true);
  for (const coordinator of [false, "true", 1, null]) {
    saveInboxDraft(dir, id, { body: "x", coordinator, base: readInboxDraft(dir, id)!.updated_at }, AT);
    expect(readInboxDraft(dir, id)).not.toHaveProperty("coordinator");
  }
});

test("a record with a field this build does not know is read and listed, the field passed by", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FC2";
  mkdirSync(join(dir, "drafts"), { recursive: true });
  const record = { v: 1, id, created_at: AT, updated_at: AT, body: "From a newer build.", to: null, project: null, files: [], a_later_flag: true };
  writeFileSync(join(dir, "drafts", `${id}.json`), `${JSON.stringify(record)}\n`);
  expect(readInboxDraft(dir, id)?.body).toBe("From a newer build.");
  expect(listInboxDrafts(dir).map((d) => d.id)).toContain(id);
});

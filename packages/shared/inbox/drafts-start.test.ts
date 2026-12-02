/**
 * A draft keeps a folder pick that is no project yet (approval "launch-create-clone", D8): `start` is checked when it
 * is saved, so a draft can never carry a path that isn't a full one (`~/…` or `/…`) or steps out with `..`, another kind of machine id, or a made-up flag that a
 * reopened compose would act on; and it comes back as it was saved.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInboxDraft, saveInboxDraft } from "./drafts";

const dir = mkdtempSync(join(tmpdir(), "plannotator-drafts-start-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ID = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT2";
const AT = "2026-11-07T10:00:00.000Z";

test("a pick on another drive is kept by its full path (approval inbox-launch-any-folder)", () => {
  const start = { agent: "claude-code", machine: null, folder: "/Volumes/Studio SSD/footage", name: "footage" };
  saveInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT6", { body: "Grade the second pass.", start }, AT);
  expect(readInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT6")?.start).toEqual(start);
});

test("a Create pick is kept and read back as saved", () => {
  const start = { agent: "claude-code", machine: "ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW", folder: "~/code/pricing-page", name: "pricing-page", create: true };
  saveInboxDraft(dir, ID, { body: "Add a pricing page.", start }, AT);
  expect(readInboxDraft(dir, ID)?.start).toEqual(start);
  // No pick: no field.
  saveInboxDraft(dir, ID, { body: "x", base: readInboxDraft(dir, ID)!.updated_at }, AT);
  expect(readInboxDraft(dir, ID)).not.toHaveProperty("start");
});

test("a pick that isn't one is refused: a path that isn't a full one or steps out, a machine that isn't an Inbox id, an odd create", () => {
  const ok = { agent: "claude-code", machine: null, folder: "~/code/x", name: "x" };
  for (const start of [{ ...ok, folder: "code/x" }, { ...ok, folder: "~/../etc" }, { ...ok, folder: "/Volumes/../etc" }, { ...ok, machine: "mini" }, { ...ok, create: "yes" }, { ...ok, name: "" }, "~/code/x"]) {
    expect(() => saveInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT3", { body: "x", start }, AT)).toThrow("start:");
  }
});

test("a clone pick keeps its URL and branch; a URL git can't take, or a branch that reads as an option, is refused", () => {
  const start = { agent: "claude-code", machine: null, folder: "~/code/billing-api", name: "billing-api", clone: { url: "git@github.com:acme/billing-api.git", branch: "release-2.1" } };
  saveInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT4", { body: "Find the cent drift.", start }, AT);
  expect(readInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT4")?.start).toEqual(start);
  for (const clone of [{ url: "--upload-pack=x" }, { url: "file:///etc" }, { url: "https://github.com/acme/x", branch: "--upload-pack=x" }, "https://github.com/acme/x"]) {
    expect(() => saveInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT5", { body: "x", start: { ...start, clone } }, AT)).toThrow("start:");
  }
});

test("New message's Starts in for this message is kept with the draft; none is no field; a place it doesn't know is refused", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT7";
  saveInboxDraft(dir, id, { body: "Tidy the harbor deploy notes.", start_in: "orca" }, AT);
  expect(readInboxDraft(dir, id)?.start_in).toBe("orca");
  saveInboxDraft(dir, id, { body: "Tidy the harbor deploy notes.", start_in: "inbox", base: readInboxDraft(dir, id)!.updated_at }, AT);
  expect(readInboxDraft(dir, id)?.start_in).toBe("inbox");
  saveInboxDraft(dir, id, { body: "x", start_in: null, base: readInboxDraft(dir, id)!.updated_at }, AT);
  expect(readInboxDraft(dir, id)).not.toHaveProperty("start_in");
  for (const start_in of ["herdr", "", true, { id: "rex" }]) {
    expect(() => saveInboxDraft(dir, "drf_01ARZ3NDEKTSV4RRFFQ69G5FT8", { body: "x", start_in }, AT)).toThrow("start_in:");
  }
});

test("a place picked in Starts in is kept with its draft, only for the draft's own runtime", () => {
  const id = "drf_01ARZ3NDEKTSV4RRFFQ69G5FT9";
  const start_place = { place: { rex_session: "session:22222222-2222-4222-8222-222222222222" }, name: "ledger-ops" };
  saveInboxDraft(dir, id, { body: "Keep the Thursday window.", start_in: "rex", start_place }, AT);
  expect(readInboxDraft(dir, id)?.start_place).toEqual(start_place);
  // Another runtime's place, none chosen, or a bad form: refused, the draft as it was.
  for (const [start_in, place] of [["orca", start_place.place], [null, start_place.place], ["t3", { t3_worktree: { base: "-x" } }], ["orca", { orca_workspace: "wt-fix", rex_new_session: true }]] as const) {
    expect(() => saveInboxDraft(dir, id, { body: "x", start_in, start_place: { place, name: "x" }, base: readInboxDraft(dir, id)!.updated_at }, AT)).toThrow("start_place:");
  }
  saveInboxDraft(dir, id, { body: "x", start_in: "rex", base: readInboxDraft(dir, id)!.updated_at }, AT);
  expect(readInboxDraft(dir, id)).not.toHaveProperty("start_place");
});

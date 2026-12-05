/**
 * The sidebar's saved layout, against a scratch config.json (PLANNOTATOR_DATA_DIR). What regresses if these fail: a
 * layout saved while Plans is off writes `plans` into config.json (the lenient read puts back every item a layout does
 * not name), or such a save is reported as "not saved" because the read-back puts `plans` back.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_SIDEBAR_DEFAULT } from "@plannotator/core/inbox-sidebar";
import { loadConfig } from "@plannotator/shared/config";
import { inboxSidebarOff, inboxSidebarState, saveInboxSidebar } from "./inbox-sidebar-save";

let dataDir = "";
let savedEnv: string | undefined;
beforeEach(() => {
  savedEnv = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "inbox-sidebar-save-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedEnv;
  rmSync(dataDir, { recursive: true, force: true });
});

const stored = () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")).inboxSidebar as { top: string[]; bottom: string[]; hidden: string[] };
const names = (layout: { top: readonly string[]; bottom: readonly string[]; hidden: readonly string[] }) => [...layout.top, ...layout.bottom, ...layout.hidden];

test("off, Plans is never written: a layout the window sends without it is stored without it, and the save is not reported as failed", () => {
  // The window hides Help while Plans has never been on; it sends no `plans`.
  const layout = { top: INBOX_SIDEBAR_DEFAULT.top.filter((id) => id !== "plans"), bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["help"] };
  const answer = saveInboxSidebar(layout, { off: ["plans"] });
  expect(names(stored())).not.toContain("plans");
  // Help hidden is stored with Feedback and Keyboard shortcuts hidden too, so an older Inbox reading config.json hides both.
  expect(stored().hidden).toEqual(["help", "feedback", "shortcuts"]);
  expect(answer.sidebar.hidden).toEqual(["help"]);
  expect(answer.rev).toBe(1);
  // Read back as every window reads it: the item takes its default place, as for any item a layout does not name.
  expect(inboxSidebarState().sidebar).toEqual(answer.sidebar);

  // Even a layout that names it (an older window) is stored without it while off.
  saveInboxSidebar({ top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["plans"] }, { off: ["plans"] });
  expect(names(stored())).not.toContain("plans");
  expect(inboxSidebarState().rev).toBe(2);
});

test("on, the layout is stored as sent, Plans included", () => {
  const top = [...INBOX_SIDEBAR_DEFAULT.top].reverse();
  const answer = saveInboxSidebar({ top, bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["plans"] }, { off: [] });
  expect(stored().top).toEqual(top);
  expect(stored().hidden).toEqual(["plans"]);
  expect(answer.sidebar.top).toEqual(top);
});

test("Grid off (its experimental switch): a Customize save never writes `grid` into config.json; on, its place is kept", () => {
  const plans = { key: "plans", on: () => true };
  const reordered = { top: [...INBOX_SIDEBAR_DEFAULT.top].reverse(), bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: [] };
  saveInboxSidebar(reordered, { off: inboxSidebarOff([plans], false) });
  expect(names(stored())).not.toContain("grid");
  expect(names(stored())).toContain("plans");
  saveInboxSidebar(reordered, { off: inboxSidebarOff([plans], true) });
  expect(stored().top).toEqual(reordered.top);
});

test("Drafts under Inbox: an earlier build's default order (unmarked) reads moved once; a save marks it; Drafts put back last stays last", () => {
  // What the Connect agent switch-off of a build from before 2026-12-01 stored: its default, Grid and Spaces off.
  const old = ["search", "new-message", "inbox", "board", "scheduled", "artifacts", "reviews", "drafts"];
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxSidebar: { top: old, bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["copy-prompt"] }, inboxSidebarRev: 1 }));
  const read = inboxSidebarState().sidebar!;
  expect(read.top).toEqual([...INBOX_SIDEBAR_DEFAULT.top]);
  expect(read.hidden).toEqual(["copy-prompt"]);
  // Any save (here a hide) stores it in the new order, marked.
  saveInboxSidebar({ ...read, hidden: ["copy-prompt", "usage"] }, { off: ["plans", "grid"] });
  expect(stored()).toEqual({ top: ["search", "new-message", "inbox", "drafts", "board", "scheduled", "artifacts", "reviews"], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["copy-prompt", "usage"], v: 2 });
  // The person drags Drafts back to last: saved and read as they left it, every time after.
  const back = { ...inboxSidebarState().sidebar!, top: [...INBOX_SIDEBAR_DEFAULT.top.filter((id) => id !== "drafts"), "drafts"] };
  const answer = saveInboxSidebar(back, { off: ["plans", "grid"] });
  expect(answer.sidebar.top.at(-1)).toBe("drafts");
  expect(inboxSidebarState().sidebar!.top).toEqual(answer.sidebar.top);
  expect(inboxSidebarState().sidebar!.top.at(-1)).toBe("drafts");
});

test("Reviews hidden in a config.json from before the rule: it reads shown and Code review stays as it was; no save ever stores it hidden", () => {
  // Saved by an earlier build: the person hid Reviews in Customize while Code review was on.
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxCodeReview: true, inboxSidebar: { top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["reviews", "usage"] }, inboxSidebarRev: 3 }));
  expect(inboxSidebarState().sidebar!.hidden).toEqual(["usage"]);
  // An older window still open sends it hidden: stored without it, and nothing turns Code review off.
  const answer = saveInboxSidebar({ top: [...INBOX_SIDEBAR_DEFAULT.top], bottom: [...INBOX_SIDEBAR_DEFAULT.bottom], hidden: ["reviews", "usage"] }, { off: [] });
  expect(stored().hidden).toEqual(["usage"]);
  expect(answer.sidebar.hidden).toEqual(["usage"]);
  expect(loadConfig().inboxCodeReview).toBe(true);
});

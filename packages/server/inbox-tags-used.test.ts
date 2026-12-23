/**
 * The "tags used" mark (inbox-tags-used.ts): once the person used tags, the list's `tags_used` stays true, so the
 * window's Add tag surfaces never hide again. Real config.json / state.json in a temp data dir; no Inbox is started.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig } from "@plannotator/shared/config";
import { createInboxTagsUsed, inboxTagsUsedIn, isInboxTagUse } from "./inbox-tags-used";

const at = "2026-12-08T00:00:00.000Z";
const personTag = { id: "ini_release", created_by: { kind: "person" as const } };
const cardTag = { id: "ini_card", created_by: { kind: "agent" as const, host: "claude-code", session: null, name: null } };

describe("the person's tags in a list read", () => {
  test("a fresh Inbox, and one with only an agent's Board-card tag, has none", () => {
    expect(inboxTagsUsedIn([], [{}, { tags: [] }], [{}])).toBe(false);
    expect(inboxTagsUsedIn([cardTag], [{}, { tags: [] }], [{ tags: [] }])).toBe(false);
    // A thread or project naming a tag that is gone counts for nothing either.
    expect(inboxTagsUsedIn([cardTag], [{ tags: ["ini_gone"] }], [{ tags: ["ini_gone"] }])).toBe(false);
  });

  test("a tag the person made, a thread in a tag (archived too) or a project in one", () => {
    expect(inboxTagsUsedIn([personTag], [], [])).toBe(true);
    expect(inboxTagsUsedIn([cardTag], [{}, { tags: ["ini_card"] }], [])).toBe(true);
    expect(inboxTagsUsedIn([cardTag], [], [{}, { tags: ["ini_card"] }])).toBe(true);
  });
});

describe("which requests are the person using tags", () => {
  test("a thread's or project's tags, here or through a linked machine's forward, and making a tag", () => {
    for (const path of ["/api/inbox/threads/msg_a/tags", "/api/inbox/m/ibx_b/threads/msg_a/tags", "/api/inbox/projects/prj_a/tags", "/api/inbox/m/ibx_b/projects/prj_a/tags", "/api/inbox/initiatives"]) {
      expect(isInboxTagUse("POST", path)).toBe(true);
    }
  });

  test("reads, colours and a tag's rename or delete are not", () => {
    expect(isInboxTagUse("GET", "/api/inbox/threads/msg_a/tags")).toBe(false);
    expect(isInboxTagUse("POST", "/api/inbox/tag-colours")).toBe(false);
    expect(isInboxTagUse("POST", "/api/inbox/initiatives/ini_card")).toBe(false);
    expect(isInboxTagUse("POST", "/api/inbox/threads/msg_a/snooze")).toBe(false);
  });
});

describe("the mark", () => {
  const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "plannotator-tags-used-"));
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
  });
  afterEach(() => {
    if (originalDataDir !== undefined) process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
    else delete process.env.PLANNOTATOR_DATA_DIR;
    rmSync(dataDir, { recursive: true, force: true });
  });
  const start = () => createInboxTagsUsed({ loadConfig: () => loadConfig({ quiet: true }), saveConfig, now: () => new Date(at) });

  test("a fresh Inbox is not marked and writes nothing", () => {
    const used = start();
    expect(used.seen(() => false)).toBe(false);
    expect(loadConfig({ quiet: true }).inboxTagsUsed).toBeUndefined();
  });

  test("the last tag deleted, or the only tagged threads archived: still used", () => {
    const used = start();
    // The read that found the person's tag (an Inbox that had tags before the mark: its first read).
    expect(used.seen(() => true)).toBe(true);
    // The tag deleted or its threads archived: the next read finds nothing, the mark stands.
    expect(used.seen(() => false)).toBe(true);
    expect(loadConfig({ quiet: true }).inboxTagsUsed).toEqual({ usedAt: at });
  });

  test("the person's write marks it before any read, and the mark survives a restart", () => {
    start().mark();
    const restarted = start();
    let asked = false;
    expect(
      restarted.seen(() => {
        asked = true;
        return false;
      }),
    ).toBe(true);
    // Marked: a read does no scan.
    expect(asked).toBe(false);
  });

  test("written once: a later write keeps the first time", () => {
    saveConfig({ inboxTagsUsed: { usedAt: "2026-12-01T00:00:00.000Z" } });
    const used = start();
    used.mark();
    expect(loadConfig({ quiet: true }).inboxTagsUsed).toEqual({ usedAt: "2026-12-01T00:00:00.000Z" });
  });

  test("a save that fails is not tried again on every list read; the reads still say used, and a tag write tries again", () => {
    let saves = 0;
    let works = false;
    let stored: { usedAt?: string } | undefined;
    const used = createInboxTagsUsed({
      loadConfig: () => ({ inboxTagsUsed: stored }),
      saveConfig: (change) => {
        saves++;
        if (works) stored = change.inboxTagsUsed;
        return works;
      },
      now: () => new Date("2026-12-08T00:00:00.000Z"),
    });
    expect(used.seen(() => true)).toBe(true);
    expect(used.seen(() => true)).toBe(true);
    expect(used.seen(() => true)).toBe(true);
    expect(saves).toBe(1);
    works = true;
    used.mark();
    expect(saves).toBe(2);
    expect(stored).toEqual({ usedAt: "2026-12-08T00:00:00.000Z" });
  });
});

/**
 * Review 4 of the candidate channel: a leftover never stops an Inbox start or a switch (backups/ on another volume,
 * a folder that cannot be moved), trash names never collide, the highest seq is read from records' own top-level
 * `seq` only, an empty or re-created folder is never taken for a backup, and a restore ends the run record's line of
 * earlier runs so an open window reloads. Scratch folders only; no Inbox is started.
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxHome, inboxSessionLineage } from "@plannotator/shared/inbox/registry";
import { backupData, emptyTrash, highestSeq, listBackups, listRecreated, RESTORE_JOURNAL, restoreData, settleUnfinishedRestore, TRASH_DIR } from "./update-channel-data";

const scratch: string[] = [];
const unlock: string[] = [];
afterEach(() => {
  for (const dir of unlock.splice(0)) chmodSync(dir, 0o755);
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dataFolder(parent = tmpdir()): string {
  const root = realpathSync(mkdtempSync(join(parent, "cand-left-")));
  scratch.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox", "projects", "harbor"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n');
  writeFileSync(join(dataDir, "inbox", "seq.json"), '{"seq":1}\n');
  writeFileSync(join(dataDir, "config.json"), '{"inboxTextSize":14}\n');
  return dataDir;
}

const T = (h: number) => Date.UTC(2026, 11, 17, h);

test("trash names never collide with what an earlier process of the same pid left", () => {
  const dataDir = dataFolder();
  // A process that had this pid before left numbered names (the old counter started at 0 in every process).
  for (let i = 0; i < 20; i++) mkdirSync(join(dataDir, TRASH_DIR, String(process.pid), `${i}-.restoring-x`, "inbox"), { recursive: true });
  mkdirSync(join(dataDir, ".restoring-x", "inbox"), { recursive: true });
  writeFileSync(join(dataDir, ".restoring-x", "inbox", "f"), "x");
  expect(() => settleUnfinishedRestore(dataDir)).not.toThrow();
  expect(existsSync(join(dataDir, ".restoring-x"))).toBe(false);
  expect(readdirSync(join(dataDir, TRASH_DIR, String(process.pid)))).toHaveLength(21);
});

// Two filesystems: the scratch tmp and /dev/shm (tmpfs) on Linux. A rename between them fails with EXDEV.
const shm = existsSync("/dev/shm") && statSync("/dev/shm").dev !== statSync(tmpdir()).dev ? "/dev/shm" : null;

test.skipIf(!shm)("backups/ a link to another volume: leftovers, prune and later switches keep working, the trash is emptied", () => {
  const dataDir = dataFolder();
  const elsewhere = realpathSync(mkdtempSync(join(shm!, "cand-backups-")));
  scratch.push(elsewhere);
  symlinkSync(elsewhere, join(dataDir, "backups"));
  // A killed copy's leftover, on the other volume.
  mkdirSync(join(elsewhere, ".partial-2026-12-17T00-00-00-000Z-0.29.44", "inbox"), { recursive: true });
  expect(settleUnfinishedRestore(dataDir)).toBeNull();
  expect(readdirSync(elsewhere).filter((n) => n.startsWith(".partial"))).toEqual([]);
  // Five switches: the prune moves old backups out on that volume.
  const versions = ["0.29.44", "0.29.45-rc.1", "0.29.45-rc.2", "0.29.45-rc.3", "0.29.45-rc.4"];
  versions.forEach((v, i) => expect(() => backupData(dataDir, v, T(i + 1))).not.toThrow());
  expect(listBackups(dataDir).map((b) => b.version)).toEqual(["0.29.44", "0.29.45-rc.2", "0.29.45-rc.3", "0.29.45-rc.4"]);
  emptyTrash(dataDir);
  expect(readdirSync(elsewhere).filter((n) => n.startsWith("."))).toEqual([]);
  expect(existsSync(join(dataDir, TRASH_DIR))).toBe(false);
});

test.skipIf(process.getuid?.() === 0)("a leftover that cannot be moved stays where it is with one line, and the start goes on", () => {
  const dataDir = dataFolder();
  backupData(dataDir, "0.29.44", T(1));
  const partial = join(dataDir, "backups", ".partial-2026-12-17T05-00-00-000Z-0.29.45-rc.1");
  mkdirSync(join(partial, "inbox"), { recursive: true });
  // backups/ read-only: nothing in it can be renamed (EACCES).
  chmodSync(join(dataDir, "backups"), 0o555);
  unlock.push(join(dataDir, "backups"));
  let said: string | null = null;
  expect(() => (said = settleUnfinishedRestore(dataDir))).not.toThrow();
  expect(said).toContain(`Left ${partial} where it is`);
  expect(said).toContain("EACCES");
  expect(existsSync(partial)).toBe(true);
});

test("the highest seq is each record's own top-level seq: a nested one is not, a 400 KiB last line is read whole, a bad one refuses the restore", () => {
  const dataDir = dataFolder();
  const store = join(dataDir, "inbox", "projects", "harbor", "messages.jsonl");
  rmSync(join(dataDir, "inbox", "seq.json"));
  writeFileSync(store, '{"v":1,"seq":4}\n{"v":1,"seq":5,"card":{"seq":99999999999999999999}}\n');
  expect(highestSeq(join(dataDir, "inbox"))).toBe(5);
  writeFileSync(store, `{"v":1,"seq":6}\n${JSON.stringify({ v: 1, seq: 7, body: "x".repeat(400 * 1024) })}\n`);
  expect(highestSeq(join(dataDir, "inbox"))).toBe(7);

  const backup = backupData(dataDir, "0.29.44", T(1)).name;
  writeFileSync(store, '{"v":1,"seq":6}\n{"v":1,"seq":99999999999999999999}\n');
  const before = readFileSync(store, "utf8");
  expect(() => restoreData(dataDir, backup, "0.29.45-rc.1", T(2))).toThrow(/seq Plannotator cannot count on/);
  expect(readFileSync(store, "utf8")).toBe(before);
  expect(existsSync(join(dataDir, RESTORE_JOURNAL))).toBe(false);
  expect(readdirSync(dataDir).filter((n) => n.startsWith(".restoring"))).toEqual([]);
  expect(listBackups(dataDir).filter((b) => b.replaced)).toEqual([]);
});

test("a restore ends the run record's line of earlier runs (an open window reloads); a switch's backup keeps it", () => {
  const dataDir = dataFolder();
  const record = join(dataDir, "inbox", "inbox.json");
  writeFileSync(record, JSON.stringify({ v: 1, pid: 1, port: 1, serverSession: "run-2", follows: ["run-1"], home: inboxHome(dataDir) }));
  const lineage = () => inboxSessionLineage(JSON.parse(readFileSync(record, "utf8")), inboxHome(dataDir));
  const backup = backupData(dataDir, "0.29.44", T(1)).name;
  expect(lineage()).toEqual(["run-2", "run-1"]);
  restoreData(dataDir, backup, "0.29.45-rc.1", T(2));
  expect(lineage()).toEqual([]);
  expect(JSON.parse(readFileSync(record, "utf8")).serverSession).toBe("run-2");
});

test("an empty -replaced folder (a restore killed before its journal) is not a backup; re-created names get a folder of their own, listed and pruned", () => {
  const dataDir = dataFolder();
  backupData(dataDir, "0.29.44", T(1));
  mkdirSync(join(dataDir, "backups", "2026-12-17T02-00-00-000Z-0.29.45-rc.1-replaced", "inbox"), { recursive: true });
  expect(listBackups(dataDir).map((b) => b.name)).toEqual(["2026-12-17T01-00-00-000Z-0.29.44"]);
  // Two undone restores of the same time each keep what was written again, neither over the other.
  const kept: string[] = [];
  for (const words of ["first", "second"]) {
    const stage = ".restoring-2026-12-17T03-00-00-000Z";
    const aside = join("backups", "2026-12-17T03-00-00-000Z-0.29.45-rc.1-replaced");
    mkdirSync(join(dataDir, stage, "inbox"), { recursive: true });
    mkdirSync(join(dataDir, aside, "inbox"), { recursive: true });
    // The original moved aside, then something wrote the name again.
    writeFileSync(join(dataDir, aside, "inbox", "mcp-first-window"), "original\n");
    writeFileSync(join(dataDir, "inbox", "mcp-first-window"), `${words}\n`);
    writeFileSync(join(dataDir, RESTORE_JOURNAL), JSON.stringify({ stage, aside, moves: [[join("inbox", "mcp-first-window"), join(aside, "inbox", "mcp-first-window")]] }));
    settleUnfinishedRestore(dataDir);
    expect(readFileSync(join(dataDir, "inbox", "mcp-first-window"), "utf8")).toBe("original\n");
    kept.push(...listRecreated(dataDir).filter((n) => !kept.includes(n)));
  }
  expect(kept).toHaveLength(2);
  expect(kept.map((n) => readFileSync(join(dataDir, "backups", n, "inbox", "mcp-first-window"), "utf8")).sort()).toEqual(["first\n", "second\n"]);
  // Pruned with their own limit at the next backups.
  for (let i = 0; i < 3; i++) mkdirSync(join(dataDir, "backups", `recreated-2026-12-1${i}T00-00-00-000Z`));
  backupData(dataDir, "0.29.45-rc.1", T(4));
  expect(listRecreated(dataDir)).toHaveLength(3);
  expect(readdirSync(join(dataDir, "backups")).filter((n) => n.endsWith("-replaced"))).toEqual([]);
});

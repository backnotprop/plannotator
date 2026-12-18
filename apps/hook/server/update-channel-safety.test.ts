/**
 * What a switch or a restore must never do to a person's data or their Inbox start (review 3 of the candidate
 * channel): no long delete while the start lock is held, no rename once another start took the lock, an undo that
 * never deletes an original, an unreadable journal never read as "undone", a restored store whose seq never goes
 * back, a killed switch's update.lock released at once, and a Ctrl-C that never leaves a step half done. Scratch
 * folders only; no Inbox is started.
 */
import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireUpdateLock, autoUpdatePaths } from "@plannotator/server/auto-update";
import { acquireInboxStartLock, INBOX_START_LOCK } from "@plannotator/shared/inbox/registry";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { runChannelCommand, takeUpdateLock, type ChannelDeps } from "./update-channel";
import { backupData, emptyTrash, listBackups, RESTORE_JOURNAL, restoreData, settleUnfinishedRestore, StartLockLost, TRASH_DIR } from "./update-channel-data";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dataFolder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cand-safety-")));
  scratch.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox", "projects", "harbor"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n');
  writeFileSync(join(dataDir, "inbox", "seq.json"), '{"seq":1}\n');
  writeFileSync(join(dataDir, "config.json"), '{"inboxTextSize":14}\n');
  return dataDir;
}

/** Every file of what a restore puts back (and the kept re-created copies), with its bytes. */
function contents(dataDir: string, rel = "inbox"): string {
  const walk = (r: string): string[] =>
    readdirSync(join(dataDir, r), { withFileTypes: true }).flatMap((e) => {
      const p = join(r, e.name);
      if (p === join("inbox", INBOX_START_LOCK)) return [];
      return e.isDirectory() ? walk(p) : [`${p}=${readFileSync(join(dataDir, p), "utf8")}`];
    });
  return [...walk(rel), ...(rel === "inbox" && existsSync(join(dataDir, "config.json")) ? [`config.json=${readFileSync(join(dataDir, "config.json"), "utf8")}`] : [])].sort().join("\n");
}

/** A backup, then the data moves on: what a restore puts back and what it replaces. */
function movedOn(dataDir: string) {
  const backup = backupData(dataDir, "0.29.44", Date.UTC(2026, 11, 17, 12)).name;
  const restored = contents(dataDir);
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n{"v":1,"seq":2}\n');
  mkdirSync(join(dataDir, "inbox", "projects", "fern-api"));
  writeFileSync(join(dataDir, "inbox", "projects", "fern-api", "messages.jsonl"), '{"v":1,"seq":3}\n');
  writeFileSync(join(dataDir, "inbox", "mcp-first-window"), "candidate\n");
  writeFileSync(join(dataDir, "config.json"), '{"written":"by the candidate"}\n');
  return { backup, restored, before: contents(dataDir) };
}

test("old backups and a killed copy's leftovers leave the work with one rename each; their delete waits for emptyTrash", () => {
  const dataDir = dataFolder();
  for (let i = 0; i < 2000; i++) writeFileSync(join(dataDir, "inbox", `blob-${i}`), `${i}`);
  mkdirSync(join(dataDir, "backups", ".partial-killed", "inbox"), { recursive: true });
  writeFileSync(join(dataDir, "backups", ".partial-killed", "inbox", "x"), "x");
  let renames = 0;
  for (let i = 0; i < 6; i++) backupData(dataDir, i === 0 ? "0.29.44" : `0.29.45-rc.${i}`, Date.UTC(2026, 11, 17, 12, i), undefined, (beforeRename) => void (beforeRename && renames++));
  expect(settleUnfinishedRestore(dataDir)).toBeNull();
  // The release's backup and the 3 newest stay; the 2 pruned and the killed copy sit whole in the trash.
  expect(listBackups(dataDir).map((b) => b.version)).toEqual(["0.29.44", "0.29.45-rc.3", "0.29.45-rc.4", "0.29.45-rc.5"]);
  const trash = join(dataDir, TRASH_DIR, String(process.pid));
  const inTrash = readdirSync(trash);
  expect(inTrash.filter((n) => n.includes("0.29.45-rc.")).map((n) => readdirSync(join(trash, n, "inbox")).length)).toEqual([2002, 2002]);
  expect(inTrash.some((n) => n.endsWith(".partial-killed"))).toBe(true);
  expect(renames).toBe(6 + 2);
  // A gone process's trash goes too; a live one's stays.
  mkdirSync(join(dataDir, TRASH_DIR, "999999999", "old"), { recursive: true });
  mkdirSync(join(dataDir, TRASH_DIR, String(process.ppid), "busy"), { recursive: true });
  emptyTrash(dataDir);
  expect(readdirSync(join(dataDir, TRASH_DIR))).toEqual([String(process.ppid)]);
});

test("once another start holds the start lock, a restore makes no further rename and the next start undoes it", () => {
  const dataDir = dataFolder();
  const { backup, before } = movedOn(dataDir);
  let ticks = 0;
  const later: string[] = [];
  expect(() =>
    restoreData(dataDir, backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13), undefined, (beforeRename) => {
      if (!beforeRename) return;
      if (++ticks === 3) throw new StartLockLost("another Inbox start took over the start lock");
      if (ticks > 3) later.push("renamed");
    }),
  ).toThrow(StartLockLost);
  expect(later).toEqual([]);
  expect(existsSync(join(dataDir, RESTORE_JOURNAL))).toBe(true);
  // The start that took the lock settles before its Inbox opens the data.
  expect(settleUnfinishedRestore(dataDir)).toContain("was undone");
  expect(contents(dataDir)).toBe(before);
});

test("an undo never deletes an original: a name re-created meanwhile is kept beside it (journal left by a kill, or the restore's own undo)", () => {
  for (const how of ["killed", "own undo"] as const) {
    const dataDir = dataFolder();
    const { backup, before } = movedOn(dataDir);
    // Once the MCP's first-window mark is moved aside, it is written again, as an agent's tool would while stopped.
    let written = false;
    const recreate = (beforeRename?: boolean) => {
      if (written) return;
      const aside = existsSync(join(dataDir, "backups")) ? readdirSync(join(dataDir, "backups")).find((n) => n.endsWith("-replaced")) : undefined;
      if (!beforeRename || !aside || !existsSync(join(dataDir, "backups", aside, "inbox", "mcp-first-window")) || existsSync(join(dataDir, "inbox", "mcp-first-window"))) return;
      written = true;
      writeFileSync(join(dataDir, "inbox", "mcp-first-window"), "written while stopped\n");
      throw how === "killed" ? new StartLockLost("killed here") : new Error("disk full");
    };
    expect(() => restoreData(dataDir, backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13), undefined, recreate)).toThrow();
    if (how === "killed") {
      // The journal names a process that still runs (pids are reused): a start never refuses for that.
      const journal = JSON.parse(readFileSync(join(dataDir, RESTORE_JOURNAL), "utf8"));
      writeFileSync(join(dataDir, RESTORE_JOURNAL), JSON.stringify({ ...journal, pid: process.ppid }));
      expect(settleUnfinishedRestore(dataDir)).toContain("inbox/mcp-first-window had been written again meanwhile");
    }
    expect(existsSync(join(dataDir, RESTORE_JOURNAL))).toBe(false);
    expect(contents(dataDir)).toBe(before);
    const kept = readdirSync(join(dataDir, "backups")).find((n) => n.startsWith("recreated-"))!;
    expect(readFileSync(join(dataDir, "backups", kept, "inbox", "mcp-first-window"), "utf8")).toBe("written while stopped\n");
  }
});

test("an unreadable journal is rebuilt from the staging and aside folders, or refused with everything kept", () => {
  const dataDir = dataFolder();
  const { backup, before } = movedOn(dataDir);
  let ticks = 0;
  expect(() => restoreData(dataDir, backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13), undefined, (r) => void (r && ++ticks === 5 && (() => { throw new StartLockLost("killed"); })()))).toThrow();
  writeFileSync(join(dataDir, RESTORE_JOURNAL), "{");
  expect(settleUnfinishedRestore(dataDir)).toContain("was undone");
  expect(contents(dataDir)).toBe(before);

  // A name in neither folder (an original not yet reached, or a restored one): it cannot be told, so nothing moves.
  const other = dataFolder();
  const moved = movedOn(other);
  ticks = 0;
  expect(() => restoreData(other, moved.backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13), undefined, (r) => void (r && ++ticks === 5 && (() => { throw new StartLockLost("killed"); })()))).toThrow();
  writeFileSync(join(other, "inbox", "made-meanwhile"), "x");
  writeFileSync(join(other, RESTORE_JOURNAL), "{");
  const now = contents(other);
  expect(() => settleUnfinishedRestore(other)).toThrow(`move ${join(other, RESTORE_JOURNAL)} out of ${other}`);
  expect(contents(other)).toBe(now);
  expect(existsSync(join(other, RESTORE_JOURNAL))).toBe(true);
});

test("after a restore rolls the store back by N records, M new ones take seqs past every cursor, each read once", () => {
  const dataDir = dataFolder();
  rmSync(join(dataDir, "inbox"), { recursive: true });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const send = (s: InboxStore, body: string) => s.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: null }, body }).message;
  for (let i = 0; i < 3; i++) send(store, `before ${i}`);
  const backup = backupData(dataDir, "0.29.44", Date.UTC(2026, 11, 17, 12)).name;
  for (let i = 0; i < 7; i++) send(store, `rolled back ${i}`);
  // Every reader's cursor (a window's Last-Event-ID, a phone, a linked computer, an agent's `after`) is at most this.
  const cursor = store.cursor();
  restoreData(dataDir, backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13));
  const restored = InboxStore.open(dataDir);
  expect(restored.cursor()).toBe(cursor);
  const fresh = Array.from({ length: 5 }, (_, i) => send(restored, `after ${i}`).id);
  const seen = restored.changesSince(cursor).filter((l) => l.kind === "message").map((l) => l.id);
  expect(seen).toEqual(fresh);
});

test("a switch killed while it holds update.lock releases it at once: the next update takes it", async () => {
  const dataDir = dataFolder();
  const child = spawn(
    process.execPath,
    ["-e", `const { takeUpdateLock } = await import(${JSON.stringify(join(import.meta.dir, "update-channel.ts"))}); takeUpdateLock(${JSON.stringify(dataDir)}); console.log("held"); setInterval(() => {}, 1000);`],
    { detached: true, stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve) => child.stdout!.on("data", () => resolve()));
  const lock = autoUpdatePaths(dataDir).lock;
  expect(readFileSync(lock, "utf8")).toMatch(new RegExp(`^pid=${child.pid} group=${child.pid} host=`));
  expect(acquireUpdateLock(lock)).toBe(false);
  process.kill(child.pid!, "SIGKILL");
  await new Promise((resolve) => child.on("exit", resolve));
  // Past the 5 s grace every lock gets (set back rather than waited for).
  const past = new Date(Date.now() - 6_000);
  utimesSync(lock, past, past);
  expect(acquireUpdateLock(lock)).toBe(true);
  // Held now by the update that took it: a switch is refused, and says by whom and how out.
  expect(takeUpdateLock(dataDir)).toBeNull();
});

test("Ctrl-C once the Inbox is stopped: nothing changes, the Inbox starts again, both locks and the staged file go", async () => {
  const dataDir = dataFolder();
  const home = join(dataDir, "..", "home");
  const bin = join(home, ".local", "bin", "plannotator");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(bin, "binary 0.29.44");
  // Left by a switch that was killed: its staged download (a gone pid) and a failed candidate. `.previous` stays.
  writeFileSync(join(home, ".local", "bin", ".plannotator-0.29.45-rc.1-999999999"), "x");
  writeFileSync(`${bin}.failed`, "x");
  writeFileSync(`${bin}.previous`, "binary 0.29.43");
  const before = contents(dataDir);
  const lines: string[] = [];
  const starts: string[] = [];
  const body = "binary 0.29.45-rc.1";
  const sum = new Bun.CryptoHasher("sha256").update(body).digest("hex");
  const files: Record<string, string> = { "/bin": body, "/sum": `${sum}  x\n` };
  const asset = (name: string, url: string) => ({ name, browser_download_url: url });
  const deps: ChannelDeps = {
    currentVersion: "0.29.44",
    dataDir,
    out: (s) => lines.push(s),
    err: (s) => lines.push(`ERR ${s}`),
    env: { PLANNOTATOR_UPDATE_API_URL: "http://127.0.0.1:9/repos/acme/plannotator/releases/latest", HOME: home },
    platform: "darwin",
    arch: "arm64",
    now: () => Date.UTC(2026, 11, 17, 12),
    execPath: bin,
    fetchImpl: (async (input: string | URL) => {
      const p = new URL(String(input)).pathname;
      if (p.endsWith("/releases")) return Response.json([{ tag_name: "v0.29.45-rc.1", prerelease: true, draft: false, assets: [asset("plannotator-darwin-arm64", "http://127.0.0.1:9/bin"), asset("plannotator-darwin-arm64.sha256", "http://127.0.0.1:9/sum")] }]);
      return new Response(files[p] ?? "", { status: files[p] ? 200 : 404 });
    }) as typeof fetch,
    probe: () => "plannotator 0.29.45-rc.1",
    whileStopped: async (_dir, work) => {
      // The person presses Ctrl-C while the Inbox is being stopped.
      process.kill(process.pid, "SIGINT");
      await new Promise((resolve) => setTimeout(resolve, 100));
      const value = await work(() => {});
      starts.push(readFileSync(bin, "utf8"));
      return { ok: true, value, wasRunning: true, tailscale: false, started: { version: "0.29.44" } as never, startError: null };
    },
  };
  const handlers = process.listenerCount("SIGINT");
  const code = await runChannelCommand(["--candidate"], deps);
  expect(code).toBe(1);
  expect(lines.join("")).toContain("stopped by SIGINT before anything changed");
  expect(readFileSync(bin, "utf8")).toBe("binary 0.29.44");
  expect(starts).toEqual(["binary 0.29.44"]);
  expect(contents(dataDir)).toBe(before);
  expect(listBackups(dataDir)).toEqual([]);
  expect(existsSync(autoUpdatePaths(dataDir).lock)).toBe(false);
  expect(readdirSync(join(home, ".local", "bin")).sort()).toEqual(["plannotator", "plannotator.previous"]);
  // The handler is gone with the command: the next start, update or switch takes its locks at once.
  expect(process.listenerCount("SIGINT")).toBe(handlers);
  const release = acquireInboxStartLock(dataDir);
  expect(release).not.toBeNull();
  release!();
});

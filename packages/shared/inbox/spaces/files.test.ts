/**
 * The space store's folder lock (files.ts `withFolderLock`): one holder at a time, across processes. Guards the
 * races an earlier lock lost: a lock seen before its holder wrote it (empty) taken as dead, two waiters both taking
 * over one dead lock, another computer's lock judged by a pid of this one, and a holder deleting a lock it no longer
 * held.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "../schema";
import { LOCK_STALE_MS, lockLink, withFolderLock } from "./files";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-space-lock-"));
  roots.push(root);
  const dir = join(root, "space");
  mkdirSync(dir);
  return { root, dir, lock: join(dir, ".lock") };
}

const age = (path: string, ms: number) => {
  const then = new Date(Date.now() - ms);
  utimesSync(path, then, then);
};

/** A pid no process has now: a process that has already exited. */
async function goneProcess(): Promise<number> {
  const child = Bun.spawn([process.execPath, "-e", "0"], { stdout: "ignore", stderr: "ignore" });
  await child.exited;
  return child.pid;
}

const busy = async (dir: string): Promise<string> => {
  try {
    await withFolderLock(dir, () => "ran", 100);
    return "ran";
  } catch (error) {
    return error instanceof InboxError ? error.code : String(error);
  }
};

test("an empty or unreadable lock is live until it is old; then it is taken over", async () => {
  const { dir, lock } = folder();
  writeFileSync(lock, "");
  expect(await busy(dir)).toBe("space_busy");
  writeFileSync(lock, "{not json");
  expect(await busy(dir)).toBe("space_busy");
  age(lock, LOCK_STALE_MS + 1_000);
  expect(await busy(dir)).toBe("ran");
});

test("another computer's lock is never judged by a pid here: live until it is old", async () => {
  const { dir, lock } = folder();
  writeFileSync(lock, JSON.stringify({ pid: await goneProcess(), started: 1, host: `${hostname()}-elsewhere`, token: "theirs" }));
  expect(await busy(dir)).toBe("space_busy");
  age(lock, LOCK_STALE_MS + 1_000);
  expect(await busy(dir)).toBe("ran");
});

test("a lock this process left under an earlier start is dead; a live one of this process waits", async () => {
  const { dir, lock } = folder();
  writeFileSync(lock, JSON.stringify({ pid: process.pid, started: 1, host: hostname(), token: "earlier" }));
  expect(await busy(dir)).toBe("ran");
  // Two calls in this process: the second waits for the first's async work.
  const order: string[] = [];
  const first = withFolderLock(dir, async () => {
    order.push("first in");
    await Bun.sleep(40);
    order.push("first out");
  });
  const second = withFolderLock(dir, () => order.push("second"));
  await Promise.all([first, second]);
  expect(order).toEqual(["first in", "first out", "second"]);
});

test("release never deletes another holder's lock", async () => {
  const { dir, lock } = folder();
  const theirs = JSON.stringify({ pid: process.pid, started: 1, host: hostname(), token: "theirs" });
  await withFolderLock(dir, () => {
    // Judged dead and taken over while this holder worked.
    writeFileSync(lock, theirs);
  });
  expect(readFileSync(lock, "utf8")).toBe(theirs);
});

test("a disk with no hard links still takes the lock, one holder at a time", async () => {
  const { dir, lock } = folder();
  const real = lockLink.link;
  let links = 0;
  // What some network and FAT disks answer to a hard link.
  lockLink.link = () => {
    links += 1;
    throw Object.assign(new Error("no hard links here"), { code: "EPERM" });
  };
  try {
    expect(await withFolderLock(dir, () => JSON.parse(readFileSync(lock, "utf8")).pid)).toBe(process.pid);
    expect(links).toBe(1);
    writeFileSync(lock, JSON.stringify({ pid: 1, started: 1, host: `${hostname()}-elsewhere`, token: "live" }));
    expect(await busy(dir)).toBe("space_busy");
    expect(links).toBeGreaterThan(1);
  } finally {
    lockLink.link = real;
  }
});

test("two processes waiting on a dead holder's lock: one takes it over, then the other; they never overlap", async () => {
  const { root, dir, lock } = folder();
  writeFileSync(lock, JSON.stringify({ pid: await goneProcess(), started: 1, host: hostname(), token: "dead" }));
  const log = join(root, "log");
  writeFileSync(log, "");
  const script = join(root, "waiter.ts");
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
import { withFolderLock } from ${JSON.stringify(join(import.meta.dir, "files.ts"))};
const [dir, log, who] = process.argv.slice(2);
const pause = new Int32Array(new SharedArrayBuffer(4));
for (let i = 0; i < 5; i++) {
  await withFolderLock(dir, () => {
    appendFileSync(log, "in " + who + "\\n");
    Atomics.wait(pause, 0, 0, 20);
    appendFileSync(log, "out " + who + "\\n");
  });
}
`,
  );
  const waiters = ["a", "b"].map((who) => Bun.spawn([process.execPath, script, dir, log, who], { stdout: "ignore", stderr: "pipe" }));
  expect(await Promise.all(waiters.map((w) => w.exited))).toEqual([0, 0]);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  expect(lines).toHaveLength(20);
  for (let i = 0; i < lines.length; i += 2) expect([lines[i], lines[i + 1]]).toEqual([lines[i]!, lines[i]!.replace("in", "out")]);
  expect(lines.filter((l) => l.startsWith("in a"))).toHaveLength(5);
});

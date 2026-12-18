/**
 * The candidate channel's data work under the real start lock (`whileInboxStopped`), and killed partway. No Inbox is
 * started: each data folder is a scratch one that never ran an Inbox and is not turned on, and "a second starter" is
 * the real start lock taken from another process.
 */
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireInboxStartLock, INBOX_START_LOCK_STALE_MS } from "@plannotator/shared/inbox/registry";
import { whileInboxStopped } from "./inbox-command";
import { backupData, listBackups, RESTORE_JOURNAL, settleUnfinishedRestore } from "./update-channel-data";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dataFolder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cand-stopped-")));
  scratch.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox", "projects", "harbor"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n');
  writeFileSync(join(dataDir, "inbox", "seq.json"), '{"seq":1}\n');
  writeFileSync(join(dataDir, "config.json"), '{"inboxTextSize":14}\n');
  return dataDir;
}

/** Every file of what a restore puts back, with its bytes. */
function contents(dataDir: string): string {
  const walk = (rel: string): string[] =>
    readdirSync(join(dataDir, rel), { withFileTypes: true }).flatMap((e) => {
      const p = join(rel, e.name);
      if (p === join("inbox", "start.lock")) return [];
      return e.isDirectory() ? walk(p) : [`${p}=${readFileSync(join(dataDir, p), "utf8")}`];
    });
  return [...walk("inbox"), ...["config.json", "state.json"].filter((n) => existsSync(join(dataDir, n))).map((n) => `${n}=${readFileSync(join(dataDir, n), "utf8")}`)].sort().join("\n");
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test(
  "the start lock stays fresh through a copy that outlasts its stale age, and a second starter is refused the whole time",
  async () => {
    const dataDir = dataFolder();
    for (let i = 0; i < 40; i++) writeFileSync(join(dataDir, "inbox", `blob-${i}`), `${i}`);
    const signals = join(dataDir, "..");
    // Waits for the work to begin, then tries the start lock every 250 ms until told to stop, then once more.
    const starter = join(signals, "starter.ts");
    writeFileSync(
      starter,
      `import { acquireInboxStartLock } from ${JSON.stringify(join(import.meta.dir, "../../../packages/shared/inbox/registry.ts"))};
import { appendFileSync, existsSync } from "node:fs";
const [dataDir, dir] = process.argv.slice(2);
while (!existsSync(dir + "/go")) await Bun.sleep(50);
let tries = 0;
const once = (when) => { tries++; const release = acquireInboxStartLock(dataDir); if (release) { appendFileSync(dir + "/got", when + "\\n"); release(); } };
while (!existsSync(dir + "/stop")) { once("during"); await Bun.sleep(250); }
once("after");
appendFileSync(dir + "/tries", String(tries));
`,
    );
    const child = spawn(process.execPath, [starter, dataDir, signals], { stdio: "inherit", env: { ...process.env, PLANNOTATOR_DATA_DIR: dataDir, HOME: signals } });
    const exited = new Promise((resolve) => child.on("exit", resolve));
    let copies = 0;
    const slowCopy = (from: string, to: string) => {
      if (copies++ === 0) writeFileSync(join(signals, "go"), "");
      sleep(900);
      copyFileSync(from, to);
    };
    const began = Date.now();
    const saved = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    let run;
    try {
      run = await whileInboxStopped(dataDir, (keepFresh) => backupData(dataDir, "0.29.44", began, slowCopy, keepFresh));
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = saved;
    }
    const took = Date.now() - began;
    writeFileSync(join(signals, "stop"), "");
    await exited;
    expect(run.ok).toBe(true);
    expect(took).toBeGreaterThan(INBOX_START_LOCK_STALE_MS);
    expect(Number(readFileSync(join(signals, "tries"), "utf8"))).toBeGreaterThan(INBOX_START_LOCK_STALE_MS / 250 / 2);
    // Never during the work; at once after it.
    expect(readFileSync(join(signals, "got"), "utf8")).toBe("after\n");
    expect(listBackups(dataDir)).toHaveLength(1);
  },
  120_000,
);

test("a restore killed at any step: the lock is free again, and the data ends all before or all restored, never mixed", () => {
  const dataDir = dataFolder();
  // The backup holds one state; the data then moves on (changed, added and removed files).
  writeFileSync(join(dataDir, "state.json"), '{"seen":1}\n');
  const backup = backupData(dataDir, "0.29.44", Date.UTC(2026, 11, 17, 12)).name;
  // Restored, its seq carries on from the highest the replaced store handed out (3), never back to 1.
  const restored = contents(dataDir).replace('inbox/seq.json={"seq":1}', 'inbox/seq.json={"seq":3}');
  writeFileSync(join(dataDir, "inbox", "projects", "harbor", "messages.jsonl"), '{"v":1,"seq":1}\n{"v":1,"seq":2}\n');
  mkdirSync(join(dataDir, "inbox", "projects", "fern-api"));
  writeFileSync(join(dataDir, "inbox", "projects", "fern-api", "messages.jsonl"), '{"v":1,"seq":3}\n');
  writeFileSync(join(dataDir, "inbox", "seq.json"), '{"seq":3}\n');
  writeFileSync(join(dataDir, "config.json"), '{"written":"by the candidate"}\n');
  rmSync(join(dataDir, "state.json"));
  const before = contents(dataDir);
  const child = join(dataDir, "..", "restore-child.ts");
  writeFileSync(
    child,
    `import { whileInboxStopped } from ${JSON.stringify(join(import.meta.dir, "inbox-command.ts"))};
import { restoreData } from ${JSON.stringify(join(import.meta.dir, "update-channel-data.ts"))};
const [dataDir, backup, killAt] = process.argv.slice(2);
let ticks = 0;
const run = await whileInboxStopped(dataDir, () => restoreData(dataDir, backup, "0.29.45-rc.1", Date.UTC(2026, 11, 17, 13), undefined, () => {
  if (++ticks === Number(killAt)) process.kill(process.pid, "SIGKILL");
}));
console.log(JSON.stringify({ ticks, ok: run.ok }));
`,
  );
  const ends = new Set<string>();
  for (let killAt = 1; ; killAt++) {
    const r = spawnSync(process.execPath, [child, dataDir, backup, String(killAt)], { encoding: "utf8", env: { ...process.env, PLANNOTATOR_DATA_DIR: dataDir, HOME: join(dataDir, "..") } });
    const finished = r.status === 0;
    // A dead holder never keeps the lock: the next start takes it, and settles the data first as an Inbox start does.
    const release = acquireInboxStartLock(dataDir);
    expect(release).not.toBeNull();
    expect(settleUnfinishedRestore(dataDir)).not.toBe("running");
    release!();
    const now = contents(dataDir);
    expect([before, restored]).toContain(now);
    ends.add(now === before ? "before" : "restored");
    expect(existsSync(join(dataDir, RESTORE_JOURNAL))).toBe(false);
    expect(readdirSync(dataDir).filter((n) => n.startsWith(".restoring-"))).toEqual([]);
    if (finished) {
      expect(now).toBe(restored);
      break;
    }
    expect(r.signal).toBe("SIGKILL");
    // Back to where the next kill starts from.
    if (now === restored) throw new Error(`killed at ${killAt} but the restore had finished`);
    expect(killAt).toBeLessThan(100);
  }
  expect([...ends]).toEqual(["before", "restored"]);
}, 120_000);

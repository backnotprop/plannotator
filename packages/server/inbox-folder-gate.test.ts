/** When this process may read a folder macOS asks about, or one on another disk (inbox-folder-gate.ts). */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxFolderGate, FOLDER_DISK_KEEP_MS, type FolderAnswer } from "./inbox-folder-gate";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world(disk: string | null = null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-folder-gate-")));
  made.push(root);
  const home = join(root, "home");
  for (const dir of ["Documents/app", "code"]) mkdirSync(join(home, dir), { recursive: true });
  symlinkSync(join(home, "Documents", "app"), join(home, "code", "app"));
  const probes: { root: string; answer: (answer: FolderAnswer) => void; killed: boolean }[] = [];
  const clock = { now: 0 };
  const start = () =>
    createInboxFolderGate({
      home,
      dataDir: join(root, "data"),
      platform: disk ? "linux" : "darwin",
      networkDrives: async () => (disk ? [disk] : []),
      timeoutMs: 20,
      now: () => clock.now,
      probe: (folder) => {
        const { promise, resolve } = Promise.withResolvers<FolderAnswer>();
        const one = { root: folder, answer: resolve, killed: false };
        probes.push(one);
        return { answer: promise, kill: () => void (one.killed = true) };
      },
    });
  return { home, documents: join(home, "Documents"), probes, clock, start };
}

test("a folder that said yes before a restart is closed until a child read it again, and only then may background work ask", async () => {
  const { documents, home, probes, start } = world();
  const first = start();
  const linked = join(home, "code", "app", "a.md");
  expect(await first.ask([linked], "background")).toBe(false);
  expect(probes).toHaveLength(0);
  const asked = first.ask([linked], "call");
  await Bun.sleep(0);
  expect(probes.map((one) => one.root)).toEqual([documents]);
  probes[0]!.answer("yes");
  expect(await asked).toBe(true);
  expect(first.closed(linked)).toBe(false);

  const second = start();
  expect(second.closed(linked)).toBe(true);
  const again = second.ask([linked], "background");
  await Bun.sleep(0);
  expect(probes).toHaveLength(2);
  probes[1]!.answer("no");
  expect(await again).toBe(false);
  expect(await start().ask([linked], "background")).toBe(false);
  expect(probes).toHaveLength(2);
});

test("a folder nobody answered for keeps its one child, and a late yes opens it", async () => {
  const { documents, probes, start } = world();
  const gate = start();
  expect(await gate.ask([documents], "call")).toBe(false);
  expect(await gate.slow(documents)).toBe("Documents");
  expect(probes).toHaveLength(1);
  expect(probes[0]!.killed).toBe(false);
  probes[0]!.answer("yes");
  await Bun.sleep(0);
  expect(gate.closed(documents)).toBe(false);
});

test("a disk's yes runs out, and one that stopped answering is let go", async () => {
  const { probes, clock, start } = world("/net-disk");
  const gate = start();
  const asked = gate.ask(["/net-disk/app"], "call");
  await Bun.sleep(0);
  probes[0]!.answer("yes");
  expect(await asked).toBe(true);
  clock.now += FOLDER_DISK_KEEP_MS;
  expect(gate.closed("/net-disk/app")).toBe(true);
  expect(await gate.ask(["/net-disk/app"], "call")).toBe(false);
  expect(probes[1]!.killed).toBe(true);
});

test("the real child opens a folder that is there, and refuses one that can't be read", async () => {
  const { home, documents } = world();
  const gate = createInboxFolderGate({ home, dataDir: join(home, "data"), platform: "darwin" });
  expect(await gate.ask([join(documents, "app")], "call")).toBe(true);
  expect(gate.closed(documents)).toBe(false);
  const locked = join(home, "Downloads");
  mkdirSync(locked, { mode: 0o000 });
  const opened = await gate.ask([locked], "call");
  chmodSync(locked, 0o700);
  expect(opened).toBe(process.getuid?.() === 0);
});

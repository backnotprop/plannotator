/** Which folders are asked for ahead, by one child each, and what the Inbox may do meanwhile (inbox-folder-gate.ts). */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxFolderGate } from "./inbox-folder-gate";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-folder-gate-")));
  made.push(root);
  const home = join(root, "home");
  for (const dir of ["Documents/app", "code"]) mkdirSync(join(home, dir), { recursive: true });
  const probes: { root: string; end: (answered?: boolean) => void }[] = [];
  const told: string[] = [];
  const gate = createInboxFolderGate({
    home,
    timeoutMs: 20,
    onAnswered: (folder) => told.push(folder),
    probe: (folder) => {
      const { promise, resolve } = Promise.withResolvers<boolean | void>();
      probes.push({ root: folder, end: resolve });
      return { answered: promise, kill: () => {} };
    },
  });
  return { root, home, documents: join(home, "Documents"), probes, told, gate };
}

test("a folder that doesn't answer keeps its one child, is named to every caller, and is open to all once it does", async () => {
  const { documents, home, probes, told, gate } = world();
  const file = join(documents, "app", "a.md");
  expect(await gate.ask(join(home, "code", "a.md"))).toBeNull();
  expect(probes).toHaveLength(0);
  expect(await gate.ask(file)).toBe("Documents");
  expect(await gate.ask(file)).toBe("Documents");
  expect(gate.held(file)).toBe(true);
  expect(probes.map((one) => one.root)).toEqual([documents]);
  const waits = gate.answered(file, () => false);
  probes[0]!.end();
  await waits;
  expect(told).toEqual([documents]);
  expect(gate.held(file)).toBe(false);
  expect(await gate.ask(file)).toBeNull();
  expect(probes).toHaveLength(1);
});

test("a child killed before the answer is no answer: the folder still waits, and is asked for again", async () => {
  const { documents, probes, gate } = world();
  expect(await gate.ask(documents)).toBe("Documents");
  probes[0]!.end(false);
  await Bun.sleep(100);
  expect(gate.held(documents)).toBe(true);
  for (const by = Date.now() + 5_000; probes.length < 2 && Date.now() < by; ) await Bun.sleep(20);
  probes[1]!.end();
  await gate.answered(documents, () => false);
  expect(gate.held(documents)).toBe(false);
});

test("a path that reaches the folder through a link, in or outside home, asks for it", async () => {
  const { root, home, documents, probes, gate } = world();
  symlinkSync(join(documents, "app"), join(home, "code", "app"));
  symlinkSync("/", join(root, "Disk"));
  expect(await gate.ask(join(home, "code", "app", "new.md"))).toBe("Documents");
  expect(await gate.ask(join(root, "Disk", documents))).toBe("Documents");
  expect(probes).toHaveLength(1);
});

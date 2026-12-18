/**
 * Leftover OpenCode list files: an Inbox that quits or restarts during a list read leaves the read's stdout file in its
 * launch folder, several MB for a big catalog. The next Inbox removes those, and nothing else.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lutimesSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepOpenCodeListLeftovers } from "./inbox-opencode-list-sweep";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const SELF = 4242;
const DEAD = 31337;
const LIVE = 5150;
const alive = (pid: number) => pid === SELF || pid === LIVE;
const old = new Date(Date.now() - 60 * 60_000);

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "opencode-list-sweep-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(dir: string, name: string, mtime: Date | null = old) {
  const at = join(dir, name);
  writeFileSync(at, "{\"data\":[]}");
  if (mtime) utimesSync(at, mtime, mtime);
  return at;
}

describe("sweepOpenCodeListLeftovers", () => {
  test("removes an old leftover of a process that is gone", () => {
    const dir = folder();
    const leftover = file(dir, `.opencode-list-${DEAD}-0123456789ab.tmp`);
    sweepOpenCodeListLeftovers(dir, { pid: SELF, alive });
    expect(existsSync(leftover)).toBe(false);
  });

  test("keeps this process's own file, a running process's file and a fresh one", () => {
    const dir = folder();
    const own = file(dir, `.opencode-list-${SELF}-0123456789ab.tmp`);
    const running = file(dir, `.opencode-list-${LIVE}-0123456789ab.tmp`);
    const fresh = file(dir, `.opencode-list-${DEAD}-abcdef012345.tmp`, null);
    sweepOpenCodeListLeftovers(dir, { pid: SELF, alive });
    expect([existsSync(own), existsSync(running), existsSync(fresh)]).toEqual([true, true, true]);
  });

  test("never touches another file in the folder, however old", () => {
    const dir = folder();
    const others = [
      "last-choice.json",
      "something.tmp",
      `.opencode-list-${DEAD}-0123456789ab.tmp.bak`,
      `.opencode-list-${DEAD}-0123456789AB.tmp`,
      `.opencode-list-${DEAD}-0123456789a.tmp`,
      `.opencode-list-x${DEAD}-0123456789ab.tmp`,
      `opencode-list-${DEAD}-0123456789ab.tmp`,
    ].map((name) => file(dir, name));
    sweepOpenCodeListLeftovers(dir, { pid: SELF, alive });
    expect(others.filter((at) => !existsSync(at))).toEqual([]);
  });

  test("a link named like a leftover is removed itself; the file it points at stays", () => {
    const dir = folder();
    const target = file(folder(), "notes.txt");
    const link = join(dir, `.opencode-list-${DEAD}-0123456789ab.tmp`);
    symlinkSync(target, link);
    lutimesSync(link, old, old);
    sweepOpenCodeListLeftovers(dir, { pid: SELF, alive });
    expect(existsSync(link)).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("{\"data\":[]}");
  });

  test("a folder that is missing is no error", () => {
    expect(() => sweepOpenCodeListLeftovers(join(folder(), "no-such-folder"), { pid: SELF, alive })).not.toThrow();
  });
});

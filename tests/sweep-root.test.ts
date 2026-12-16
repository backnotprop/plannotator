/**
 * The sweep that stops a test's leftover Inboxes kills processes, so it must refuse every folder that is wider than
 * one test's scratch folder, and must still recognise an Inbox whose command line is long. Pure: no process is
 * started or signalled here (tests/helpers/sweep-root.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TEST_SANDBOX_ENV } from "./helpers/real-data-dir";
import { inboxPidsInPs, isInboxCommand, sweepableRoot } from "./helpers/sweep-root";

const made: string[] = [];
const restores: (() => void)[] = [];

afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const scratch = (prefix = "sweep-root-") => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

function setEnv(name: string, value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

describe("a folder is swept only when it is one test's scratch folder strictly inside the OS temp dir", () => {
  test("a fresh temp folder is sweepable, realpathed; a removed one too, through its parent", () => {
    const root = scratch();
    expect(sweepableRoot(root)).toBe(root);
    expect(sweepableRoot(join(root, "gone-already"))).toBe(join(root, "gone-already"));
  });

  test("nothing, a relative path, the file system root, or a padded or multi-line path is refused", () => {
    const root = scratch();
    for (const bad of ["", ".", "..", "relative/folder", "/", ` ${root}`, `${root} `, `${root}\n/`, `${root}\0`]) expect(sweepableRoot(bad)).toBeNull();
  });

  test("the OS temp dir itself is refused however it is named, and so is a folder holding it", () => {
    for (const temp of [tmpdir(), realpathSync(tmpdir()), "/tmp", resolve("/tmp/.")]) expect(sweepableRoot(temp)).toBeNull();
    expect(sweepableRoot(resolve(realpathSync(tmpdir()), ".."))).toBeNull();
  });

  test.skipIf(process.platform === "win32")("/tmp counts as the temp dir when it is a link (/private/tmp on macOS)", () => {
    const dir = mkdtempSync("/tmp/sweep-root-");
    made.push(dir);
    expect(sweepableRoot(dir)).toBe(realpathSync(dir));
  });

  test("a folder outside the temp dir is refused: the home, the repository, a link from the temp dir to them", () => {
    expect(sweepableRoot(homedir())).toBeNull();
    expect(sweepableRoot(resolve(import.meta.dir, ".."))).toBeNull();
    const root = scratch();
    symlinkSync(homedir(), join(root, "home-link"));
    expect(sweepableRoot(join(root, "home-link"))).toBeNull();
  });

  test("the test sandbox marker is refused, and a folder holding it; a folder beside it is not", () => {
    const parent = scratch();
    const marker = join(parent, "sandbox");
    mkdirSync(marker);
    setEnv(TEST_SANDBOX_ENV, marker);
    expect(sweepableRoot(marker)).toBeNull();
    expect(sweepableRoot(parent)).toBeNull();
    const beside = scratch();
    expect(sweepableRoot(beside)).toBe(beside);
  });

  test("a folder holding this process's working directory is refused", () => {
    const root = scratch();
    mkdirSync(join(root, "work"));
    const before = process.cwd();
    process.chdir(join(root, "work"));
    restores.push(() => process.chdir(before));
    expect(sweepableRoot(root)).toBeNull();
    expect(sweepableRoot(join(root, "work"))).toBeNull();
  });

  test("a folder holding a real data dir is refused ($XDG_DATA_HOME/plannotator, $HOME/.plannotator)", () => {
    const xdg = scratch();
    setEnv("XDG_DATA_HOME", join(xdg, "share"));
    expect(sweepableRoot(xdg)).toBeNull();
    const home = scratch();
    setEnv("HOME", home);
    expect(sweepableRoot(home)).toBeNull();
    expect(sweepableRoot(join(home, ".plannotator"))).toBeNull();
  });
});

describe("Inbox command lines in ps output", () => {
  const longBin = `/private/var/folders/zz/${"x".repeat(40)}/T/plannotator-proof-${"y".repeat(120)}/bin/plannotator`;

  test("a long command line is recognised whole, and only whole: cut at 79 columns (BSD ps without -ww) it is not", () => {
    const line = `${longBin} inbox --background`;
    expect(line.length).toBeGreaterThan(200);
    expect(inboxPidsInPs(`  4242 ${line}\n`)).toEqual([4242]);
    expect(inboxPidsInPs(`  4242 ${line.slice(0, 79)}\n`)).toEqual([]);
  });

  test("index.ts and plannotator Inbox lines count; inbox mcp, other commands, pid 1 and junk do not", () => {
    const out = [
      "  101 /usr/local/bin/bun run /work/apps/hook/server/index.ts inbox --no-open",
      "  102 /home/ci/.local/bin/plannotator inbox",
      "  103 /home/ci/.local/bin/plannotator inbox mcp",
      "  104 /home/ci/.local/bin/plannotator review",
      "    1 /sbin/launchd plannotator inbox",
      "not a ps line",
      "",
    ].join("\n");
    expect(inboxPidsInPs(out)).toEqual([101, 102]);
    expect(isInboxCommand("/x/plannotator inbox mcp")).toBe(false);
  });
});

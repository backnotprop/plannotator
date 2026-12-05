/**
 * Finding gh / glab outside the PATH a process was started with (cli-lookup.ts). Every lookup here is given its
 * folders and home: scratch folders holding fake CLIs, never the real home or a real gh.
 *
 * The failure these guard: an Inbox started by an app with a short PATH (launchd's `/usr/bin:/bin:/usr/sbin:/sbin`)
 * looked for gh on that PATH alone, so a gh in /opt/homebrew/bin was "not installed".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCli, findCliCached, forgeCliSpawn, setCliLookupFoldersForTests, wellKnownCliFolders } from "./cli-lookup";

const posix = process.platform !== "win32";

let root = "";
afterEach(() => {
  setCliLookupFoldersForTests(null);
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

/** A scratch folder `name` (created), under this test's root. */
function folder(name: string, mode = 0o755): string {
  if (!root) root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cli-lookup-")));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, mode);
  return dir;
}

/** A fake program `name` in `dir`. */
function program(dir: string, name: string, mode = 0o755): string {
  const file = join(dir, name);
  writeFileSync(file, "#!/bin/sh\nexit 0\n");
  chmodSync(file, mode);
  return file;
}

describe.if(posix)("finding a forge CLI", () => {
  test("a gh only in a fallback folder is found there, and marked as off the PATH", () => {
    const onPath = folder("path");
    const fallback = folder("homebrew");
    const gh = program(fallback, "gh");
    expect(findCli("gh", { pathValue: onPath, loginFolders: [], folders: [fallback], cwd: "/" })).toEqual({ file: gh, folder: fallback, onPath: false });
  });

  test("a gh on the PATH wins over one in a fallback folder", () => {
    const onPath = folder("path");
    const fallback = folder("homebrew");
    program(fallback, "gh");
    const gh = program(onPath, "gh");
    expect(findCli("gh", { pathValue: `/nowhere:${onPath}`, loginFolders: [], folders: [fallback], cwd: "/" })).toEqual({ file: gh, folder: onPath, onPath: true });
  });

  test("the login shell's PATH folders come before the fixed folders", () => {
    const login = folder("login");
    const fallback = folder("fallback");
    program(fallback, "glab");
    const glab = program(login, "glab");
    expect(findCli("glab", { pathValue: "", loginFolders: [login], folders: [fallback], cwd: "/" })?.file).toBe(glab);
  });

  test("a glab in a fallback folder is found like gh", () => {
    const fallback = folder("linuxbrew");
    const glab = program(fallback, "glab");
    expect(findCli("glab", { pathValue: folder("short-path"), loginFolders: [], folders: [fallback], cwd: "/" })?.file).toBe(glab);
  });

  test("relative and empty PATH entries, and the current working folder, are never searched", () => {
    const here = folder("project");
    program(folder("project/bin"), "gh");
    program(here, "gh");
    const lookup = { loginFolders: [], folders: [], cwd: here };
    expect(findCli("gh", { ...lookup, pathValue: "::.:bin:./bin" })).toBeNull();
    expect(findCli("gh", { ...lookup, pathValue: here })).toBeNull();
    expect(findCli("gh", { ...lookup, pathValue: "", folders: [here] })).toBeNull();
  });

  test("a world-writable folder, a world-writable gh, a gh that can't run and a folder named gh are skipped", () => {
    const open = folder("open", 0o777);
    program(open, "gh");
    const loose = folder("loose");
    program(loose, "gh", 0o777);
    const plain = folder("plain");
    program(plain, "gh", 0o644);
    const dirs = folder("dirs");
    mkdirSync(join(dirs, "gh"));
    const good = folder("good");
    const gh = program(good, "gh");
    const lookup = { pathValue: "", loginFolders: [], cwd: "/" };
    expect(findCli("gh", { ...lookup, folders: [open, loose, plain, dirs] })).toBeNull();
    expect(findCli("gh", { ...lookup, folders: [open, loose, plain, dirs, good] })?.file).toBe(gh);
  });

  test("a gh that is a symlink to a world-writable file is skipped", () => {
    const loose = program(folder("loose"), "real-gh", 0o777);
    const links = folder("links");
    symlinkSync(loose, join(links, "gh"));
    expect(findCli("gh", { pathValue: links, loginFolders: [], folders: [links], cwd: "/" })).toBeNull();
  });

  test("a folder that is a symlink to a world-writable folder is skipped", () => {
    const open = folder("open", 0o777);
    program(open, "gh");
    const linked = join(folder("links"), "bin");
    symlinkSync(open, linked);
    expect(findCli("gh", { pathValue: linked, loginFolders: [], folders: [linked], cwd: "/" })).toBeNull();
  });

  test("found nowhere: null, and Windows is left to the system's own lookup", () => {
    const fallback = folder("empty");
    expect(findCli("gh", { pathValue: fallback, loginFolders: [], folders: [fallback], cwd: "/" })).toBeNull();
    const elsewhere = folder("elsewhere");
    program(elsewhere, "gh");
    expect(findCli("gh", { platform: "win32", pathValue: "", loginFolders: [], folders: [elsewhere], cwd: "/" })).toBeNull();
  });

  test("a gh in the person's ~/.local/bin, or behind a mise shim, is found from the well-known folders of that home", () => {
    const home = folder("home");
    // Only the folders inside this scratch home: never a real system folder (or a real gh in it).
    const ownFolders = (platform: NodeJS.Platform) => wellKnownCliFolders(home, platform).filter((dir) => dir.startsWith(`${home}/`));
    const local = program(folder("home/.local/bin"), "gh");
    expect(findCli("gh", { pathValue: "", loginFolders: [], folders: ownFolders("darwin"), cwd: "/" })?.file).toBe(local);
    unlinkSync(local);
    const shim = program(folder("home/.local/share/mise/shims"), "gh");
    expect(findCli("gh", { pathValue: "", loginFolders: [], folders: ownFolders("linux"), cwd: "/" })?.file).toBe(shim);
    expect(wellKnownCliFolders(home, "win32")).toEqual([]);
  });
});

describe.if(posix)("what a forge CLI spawn runs (forgeCliSpawn)", () => {
  test("a gh found outside the child's PATH: spawned by absolute path, its folder put first on the child's PATH", () => {
    const fallback = folder("homebrew");
    const gh = program(fallback, "gh");
    const short = folder("short-path");
    setCliLookupFoldersForTests({ folders: [fallback] });
    const spawnAs = forgeCliSpawn("gh", { PATH: `${short}:`, GH_PROMPT_DISABLED: "1" });
    expect(spawnAs.command).toBe(gh);
    expect(spawnAs.env).toEqual({ PATH: `${fallback}:${short}`, GH_PROMPT_DISABLED: "1" });
  });

  test("a glab on the child's PATH: spawned by absolute path, the env left as it is", () => {
    const onPath = folder("path");
    const glab = program(onPath, "glab");
    setCliLookupFoldersForTests({ folders: [] });
    const env = { PATH: onPath };
    expect(forgeCliSpawn("glab", env)).toEqual({ command: glab, env });
  });

  test("found nowhere, or not a forge CLI: the command and env as they were (a missing CLI still fails with 127)", () => {
    const empty = folder("empty");
    setCliLookupFoldersForTests({ folders: [empty] });
    const env = { PATH: empty };
    expect(forgeCliSpawn("gh", env)).toEqual({ command: "gh", env });
    program(empty, "git");
    expect(forgeCliSpawn("git", env)).toEqual({ command: "git", env });
  });

  test("a gh only where the lookup refuses to look: the bare name is returned for spawning, the env unchanged", () => {
    const open = folder("open", 0o777);
    program(open, "gh");
    setCliLookupFoldersForTests({ folders: [open] });
    const env = { PATH: `.:${open}`, GH_PROMPT_DISABLED: "1" };
    const spawnAs = forgeCliSpawn("gh", env);
    expect(spawnAs.command).toBe("gh");
    expect(spawnAs.env).toBe(env);
    expect(env).toEqual({ PATH: `.:${open}`, GH_PROMPT_DISABLED: "1" });
  });

  test("a gh installed while the process runs is found on the next lookup; a kept one that went is looked up again", () => {
    const first = folder("first");
    const second = folder("second");
    setCliLookupFoldersForTests({ folders: [first, second] });
    expect(findCliCached("gh", "")).toBeNull();
    const gh = program(second, "gh");
    expect(findCliCached("gh", "")?.file).toBe(gh);
    unlinkSync(gh);
    const moved = program(first, "gh");
    expect(findCliCached("gh", "")?.file).toBe(moved);
  });
});

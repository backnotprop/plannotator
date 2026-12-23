/**
 * Every runner that spawns gh or glab finds one outside the server's PATH (packages/shared/cli-lookup.ts): the Inbox's
 * hover-card and list runner, its diff runner, the PR runtime, Pi's Node runner and the star ask's gh. The fakes live
 * in scratch folders handed to the lookup (`setCliLookupFoldersForTests`); PATH holds only an empty scratch folder, so
 * neither the tripwire gh nor a real one is reachable.
 *
 * The failure these guard: an Inbox started by an app with a short PATH spawned the bare name `gh`, the spawn failed,
 * and the page said "gh isn't installed" for a gh in /opt/homebrew/bin.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCliLookupFoldersForTests } from "@plannotator/shared/cli-lookup";
import { createNodeRefCliRunner } from "@plannotator/shared/ref-cards-node";
import { createGhRunner } from "@plannotator/shared/star-ask";
import { pullDiffCliRunner } from "./inbox-pulls";
import { prCommandRuntime } from "./pr";
import { createBunRefCliRunner, readCliHosts } from "./ref-cards";

const posix = process.platform !== "win32";

/** Says where it ran from and the PATH it got; answers `auth status` as signed in. */
const FAKE = `#!/bin/sh
if [ "$1" = auth ]; then
  case "$0" in
    */glab) echo "gitlab.com"; echo "  Logged in to gitlab.com as charlie"; exit 0 ;;
    *) echo '{"hosts":{"github.com":[{"state":"success","login":"charlie"}]}}'; exit 0 ;;
  esac
fi
printf '%s\\n%s\\n' "$0" "$PATH"
`;

describe.if(posix)("gh and glab found outside the server's PATH", () => {
  const savedPath = process.env.PATH;
  let root = "";
  afterEach(() => {
    process.env.PATH = savedPath;
    setCliLookupFoldersForTests(null);
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });

  /** A short PATH (one empty folder) and a fallback folder holding the fake `gh` and `glab` unless `none`. */
  function setUp(none = false): { fallback: string; short: string; root: string } {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-forge-lookup-")));
    const short = join(root, "short");
    const fallback = join(root, "homebrew");
    mkdirSync(short);
    mkdirSync(fallback);
    if (!none) {
      for (const cli of ["gh", "glab"]) {
        writeFileSync(join(fallback, cli), FAKE);
        chmodSync(join(fallback, cli), 0o755);
      }
    }
    process.env.PATH = short;
    setCliLookupFoldersForTests({ folders: [fallback] });
    return { fallback, short, root };
  }

  /** What the fake printed: the program it ran as, and its PATH's folders. */
  const ranAs = (stdout: string) => {
    const [program, childPath] = stdout.split("\n");
    return { program, folders: (childPath ?? "").split(":") };
  };

  test("the Inbox's runner: gh is spawned from the fallback folder, with that folder first on its PATH", async () => {
    const { fallback, short } = setUp();
    const result = await createBunRefCliRunner(5_000)("gh", ["api", "user"]);
    expect(result.exitCode).toBe(0);
    expect(ranAs(result.stdout)).toEqual({ program: join(fallback, "gh"), folders: [fallback, short] });
  });

  test("gh and glab there read as signed in, not as missing", async () => {
    setUp();
    const run = createBunRefCliRunner(5_000);
    const gh = await readCliHosts(run, "gh");
    expect(gh.missing).toBe(false);
    expect([...gh.signedIn]).toEqual(["github.com"]);
    const glab = await readCliHosts(run, "glab");
    expect(glab.missing).toBe(false);
    expect([...glab.signedIn]).toEqual(["gitlab.com"]);
  });

  test("the diff runner, the PR runtime, Pi's Node runner and the star ask run the same gh / glab", async () => {
    const { fallback, short } = setUp();
    const expected = (cli: string) => ({ program: join(fallback, cli), folders: [fallback, short] });
    expect(ranAs((await pullDiffCliRunner("glab", ["api", "diffs"], 1_000_000, { timeoutMs: 5_000 })).stdout)).toEqual(expected("glab"));
    expect(ranAs((await prCommandRuntime.runCommand("gh", ["pr", "view"])).stdout)).toEqual(expected("gh"));
    expect(ranAs((await prCommandRuntime.runCommandWithInput!("gh", ["api", "--input", "-"], "{}")).stdout)).toEqual(expected("gh"));
    expect(ranAs((await createNodeRefCliRunner(5_000)("glab", ["api", "graphql"])).stdout)).toEqual(expected("glab"));
    const star = await createGhRunner()(["api", "user"], 5_000);
    expect(star.code).toBe(0);
    expect(ranAs(star.stdout)).toEqual(expected("gh"));
  });

  test("a gh on the PATH wins over the fallback one, and its PATH is left as it was", async () => {
    const { short, root: dir } = setUp();
    const onPath = join(dir, "on-path");
    mkdirSync(onPath);
    writeFileSync(join(onPath, "gh"), FAKE);
    chmodSync(join(onPath, "gh"), 0o755);
    process.env.PATH = `${onPath}:${short}`;
    const result = await createBunRefCliRunner(5_000)("gh", ["api", "user"]);
    expect(ranAs(result.stdout)).toEqual({ program: join(onPath, "gh"), folders: [onPath, short] });
  });

  test("found nowhere: exit 127 as before, and gh and glab read as missing", async () => {
    setUp(true);
    expect((await createBunRefCliRunner(5_000)("gh", ["api", "user"])).exitCode).toBe(127);
    expect((await createNodeRefCliRunner(5_000)("glab", ["api", "user"])).exitCode).toBe(127);
    expect((await pullDiffCliRunner("gh", ["api"], 1_000_000, { timeoutMs: 5_000 })).exitCode).toBe(127);
    expect((await readCliHosts(createBunRefCliRunner(5_000), "gh")).missing).toBe(true);
    expect((await readCliHosts(createBunRefCliRunner(5_000), "glab")).missing).toBe(true);
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDiffToFiles } from "@plannotator/core/diff-files";
import { hasHg, isolateHgConfig, scratchHg } from "../../tests/helpers/hg-scratch-config";
import { prepareLocalReviewDiff, runVcsDiff, gitRuntime } from "../server/vcs";
import { prepareLocalReviewDiff as preparePiReview } from "../../apps/pi-extension/server/vcs";
import { startReviewServer as startBunReviewServer } from "../server/review";
import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server";
import { parseReviewArgs } from "./review-args";
import type { DiffType } from "./review-core";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-hg-"));
  roots.push(root);
  const hg = (args: string[], code?: number) => scratchHg(root, args, code);
  hg(["init"]);
  const put = (path: string, text: string | Buffer) => writeFileSync(join(root, path), text);
  const commit = (title: string) => {
    hg(["commit", "-m", title]);
    return hg(["log", "-r", ".", "-T", "{node}"]);
  };
  const diff = (id: DiffType = "hg-uncommitted") => runVcsDiff(id, "", root);
  return { root, hg, put, commit, diff };
}
const opts = (cwd: string, requestedDiffType?: DiffType) => ({ cwd, requestedDiffType, configuredDiffType: "since-base" as const });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function applyToBase(root: string, base: string, patch: string) {
  const scratch = mkdtempSync(join(tmpdir(), "plannotator-hg-apply-"));
  roots.push(scratch);
  const tree = join(scratch, "tree");
  scratchHg(root, ["archive", "--config", "ui.archivemeta=false", "-r", base, tree]);
  const patchFile = join(scratch, "review.diff");
  writeFileSync(patchFile, patch);
  const result = await gitRuntime.runGit(["apply", "--binary", patchFile], { cwd: tree });
  expect(result.exitCode).toBe(0);
  const snapshot = (dir: string) => {
    const files = new Map<string, { link: string } | { executable: boolean; sha256: string }>();
    const visit = (prefix: string) => {
      for (const name of readdirSync(join(dir, prefix))) {
        if (!prefix && name === ".hg") continue;
        const relative = prefix ? `${prefix}/${name}` : name;
        const path = join(dir, relative);
        const info = lstatSync(path);
        if (info.isDirectory()) visit(relative);
        else if (info.isSymbolicLink()) files.set(relative, { link: readlinkSync(path) });
        else files.set(relative, {
          executable: Boolean(info.mode & 0o111),
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
      }
    };
    visit("");
    return files;
  };
  expect(snapshot(tree)).toEqual(snapshot(root));
}

for (const mode of ["hg-commit:heads(all())", "hg-commit:foo'bar", "hg-range:a..b..c", "hg-commit:a b"]) {
  test(`rejects unsafe Hg selector ${mode}`, () => {
    expect(parseReviewArgs(["--diff-type", mode]).errors[0]).toContain("Unknown diff type");
  });
}

describe.skipIf(!hasHg())("Mercurial provider", () => {
  let restoreHgConfig: () => void;
  beforeEach(() => { restoreHgConfig = isolateHgConfig(); });
  afterEach(() => restoreHgConfig());
  test.skipIf(process.platform === "win32")("renders working changes in both runtime adapters, including modes and copy metadata", async () => {
    const { root, hg, put, commit, diff } = fixture();
    for (const name of ["modify", "remove", "missing", "copy source", "rename source", "mode"]) put(name, `before ${name}\n`);
    put("binary", Buffer.from([0, 1, 2]));
    mkdirSync(join(root, "nested", "deeper"), { recursive: true });
    put("nested/deeper/modify", "before nested edit\n");
    put("nested/deeper/missing", "before nested removal\n");
    hg(["add"]);
    const base = commit("base");
    put("modify", "after1 modify\n");
    put("staged", "added\n");
    put("untracked space", "untracked\n");
    put("nested/deeper/modify", "after nested edit\n");
    put("nested/deeper/untracked", "nested untracked\n");
    unlinkSync(join(root, "nested", "deeper", "missing"));
    put("-option", "literal filename\n");
    put("binary", Buffer.from([0, 1, 3]));
    symlinkSync("modify", join(root, "link"));
    hg(["add", "staged", "link"]);
    chmodSync(join(root, "mode"), 0o755);
    hg(["remove", "remove"]);
    hg(["copy", "copy source", "copy target"]);
    unlinkSync(join(root, "copy source"));
    hg(["rename", "rename source", "rename target"]);
    unlinkSync(join(root, "missing"));
    const initial = await prepareLocalReviewDiff(opts(join(root, "nested")));
    expect(initial.error).toBeUndefined();
    const files = Object.fromEntries(parseDiffToFiles(initial.rawPatch).map(file => [file.path, file]));
    expect(files.modify?.status).toBe("modified");
    expect(files.staged?.status).toBe("added");
    expect(files.remove?.status).toBe("deleted");
    expect(files.missing?.patch).toContain("-before missing");
    expect(files["untracked space"]?.status).toBe("added");
    expect(files["-option"]?.patch).toContain("+literal filename");
    expect(files["copy target"]?.patch).toContain("copy from copy source");
    expect(files["rename target"]?.patch).toContain("rename from rename source");
    expect(files.binary?.patch).toContain("GIT binary patch");
    expect(files.link?.patch).toContain("new file mode 120000");
    expect(files.mode?.patch).toContain("new mode 100755");
    expect(files["copy source"]?.status).toBe("deleted");
    await applyToBase(root, base, initial.rawPatch);
    const pi = await preparePiReview(opts(root));
    expect(pi).toMatchObject({ rawPatch: initial.rawPatch, diffType: "hg-uncommitted", gitContext: { vcsType: "hg" } });
    put(".hg/hgrc", "[diff]\nnoprefix=true\nnobinary=true\nshowfunc=true\nignorews=true\nignorewsamount=true\nignoreblanklines=true\nignorewseol=true\nword-diff=true\n");
    expect((await diff()).patch).toBe(initial.rawPatch);
    put("modify", "after2 modify\n");
    expect(digest((await diff()).patch)).not.toBe(digest(initial.rawPatch));
    put("remove", "recreated\n");
    expect(await diff()).toMatchObject({ patch: "", error: '"remove" is marked removed but present on disk; delete it or hg add it, then reopen.' });
    await expect(preparePiReview(opts(root))).rejects.toThrow('"remove" is marked removed but present on disk');
  }, 30_000); // Both adapters and the full fixture exceeded 12 s on hosted macOS Intel.

  test("scopes native patches to literal paths, including both ends of renames", async () => {
    const { root, hg, put, commit } = fixture();
    put(" leading[1]", "before literal\n");
    put("leading1", "before decoy\n");
    mkdirSync(join(root, "dir with spaces"));
    for (const name of ["old", "copy source", "outside", "dir with spaces/gone"]) put(name, `before ${name}\n`);
    put("dir with spaces/binary", Buffer.from([0, 1, 2]));
    hg(["add"]);
    const parent = commit("base");
    hg(["rename", "old", "dir with spaces/new"]);
    hg(["copy", "copy source", "dir with spaces/copy"]);
    put(" leading[1]", "after literal\n");
    put("leading1", "after decoy\n");
    put("copy source", "unrelated source edit\n");
    put("outside", "unrelated edit\n");
    put("dir with spaces/binary", Buffer.from([0, 1, 3]));
    put("dir with spaces/unknown", "untracked\n");
    unlinkSync(join(root, "dir with spaces/gone"));

    const request = { ...opts(root), hgPaths: ["./dir with spaces/"] };
    const initial = await prepareLocalReviewDiff(request);
    const files = parseDiffToFiles(initial.rawPatch);
    expect(files.map(entry => entry.path).sort()).toEqual([
      "dir with spaces/binary", "dir with spaces/copy", "dir with spaces/gone", "dir with spaces/new", "dir with spaces/unknown",
    ]);
    expect(initial.rawPatch).toContain("rename from old");
    expect(initial.rawPatch).toContain("copy from copy source");
    expect(initial.rawPatch).toContain("GIT binary patch");
    expect(initial.rawPatch).not.toContain("unrelated");
    const literal = { ...opts(root), hgPaths: [" leading[1]"] };
    const literalPatch = (await prepareLocalReviewDiff(literal)).rawPatch;
    expect(literalPatch).toContain("+after literal");
    expect(literalPatch).not.toContain("decoy");
    expect((await preparePiReview(literal)).rawPatch).toBe(literalPatch);
    expect((await preparePiReview(request)).rawPatch).toBe(initial.rawPatch);
    const fromSource = await prepareLocalReviewDiff({ ...request, hgPaths: ["old"] });
    expect(parseDiffToFiles(fromSource.rawPatch).map(entry => entry.path)).toEqual(["dir with spaces/new"]);
    const hgScope = initial.gitContext.hgScope!;
    expect(hgScope).toMatchObject({ root, paths: ["dir with spaces"], parent });
    put("outside", "a later unrelated edit\n");
    expect((await runVcsDiff(initial.diffType, initial.base, root, { hgScope })).patch).toBe(initial.rawPatch);
    hg(["commit", "-m", "outside only", "outside"]);
    expect((await runVcsDiff(initial.diffType, initial.base, root, { hgScope })).error).toContain("parent changed");
    await expect(prepareLocalReviewDiff({ ...request, hgPaths: ["../outside"] })).rejects.toThrow("Invalid file path");
  }, 20_000);

  for (const [runtime, start] of [["Bun", startBunReviewServer], ["Pi", startPiReviewServer]] as const) {
    test(`${runtime} refresh keeps the Hg path scope and cannot retarget its parent`, async () => {
      const { root, hg, put, commit } = fixture();
      put("selected", "base selected\n");
      put("outside", "base outside\n");
      hg(["add"]);
      commit("base");
      put("selected", "before refresh\n");
      const initial = await prepareLocalReviewDiff({ ...opts(root), hgPaths: ["selected"] });
      const server = await start({ ...initial, htmlContent: "<html></html>" });
      const refresh = (diffType: DiffType = initial.diffType) => fetch(`${server.url}/api/diff/switch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diffType }),
      });
      try {
        put("outside", "unrelated edit\n");
        put("selected", "after refresh\n");
        const refreshed = await refresh();
        expect(refreshed.status).toBe(200);
        const { rawPatch } = await refreshed.json();
        expect(rawPatch).toContain("+after refresh");
        expect(rawPatch).not.toContain("outside");
        expect((await refresh(`hg-commit:${initial.gitContext.hgScope!.parent}`)).status).toBe(409);

        hg(["commit", "-m", "outside only", "outside"]);
        expect((await refresh()).status).toBe(409);
        expect(await (await fetch(`${server.url}/api/diff`)).json()).toMatchObject({ rawPatch });
      } finally {
        server.stop();
      }
    }, 20_000);
  }

  test("pins symbolic commit/range endpoints and compares both merge parents", async () => {
    const { root, hg, put, commit, diff } = fixture();
    put("initial", "base\n");
    hg(["add", "initial"]);
    const initial = commit("base");
    put("left", "left\n");
    hg(["add", "left"]);
    const left = commit("left");
    hg(["update", "-r", initial]);
    put("right", "right\n");
    hg(["add", "right"]);
    const right = commit("right");
    hg(["merge", "-r", left]);
    const p1 = await prepareLocalReviewDiff(opts(root));
    expect(p1.gitContext.diffOptions.map(option => option.id)).toContain("hg-uncommitted-p2");
    expect(p1.rawPatch).toContain("+left");
    expect(p1.rawPatch).not.toContain("+right");
    expect((await diff("hg-uncommitted-p2")).patch).toContain("+right");
    const scopedP2 = await prepareLocalReviewDiff({ ...opts(root, "hg-uncommitted-p2"), hgPaths: ["right"] });
    expect(scopedP2.gitContext.hgScope?.parent).toBe(left);
    expect(scopedP2.rawPatch).toContain("+right");
    const merge = commit("merge");
    hg(["bookmark", "merged"]);
    const prepared = await prepareLocalReviewDiff(opts(root, "hg-commit-p2:merged"));
    expect(prepared.diffType).toBe(`hg-commit-p2:${merge}`);
    expect(prepared.rawPatch).toContain("+right");
    expect((await diff(`hg-commit:${merge}`)).patch).toContain("+left");
    const range = await prepareLocalReviewDiff(opts(root, `hg-range:${right}..merged`));
    expect(range.diffType).toBe(`hg-range:${right}..${merge}`);
    expect(range.rawPatch).toContain("+left");
    const scopedRange = await preparePiReview({ ...opts(root, `hg-range:${right}..merged`), hgPaths: ["left"] });
    put("left", "working copy edit\n");
    expect(scopedRange.diffType).toBe(`hg-range:${right}..${merge}`);
    expect((await runVcsDiff(scopedRange.diffType, scopedRange.base, root, { hgScope: scopedRange.gitContext.hgScope })).patch).toBe(scopedRange.rawPatch);
    expect(scopedRange.rawPatch).toContain("+left");
    expect((await diff("hg-uncommitted-p2")).error).toContain("no second parent");
  }, 30_000); // Hosted macOS Intel exceeded 15 s while reading the merge diff.

  test("compares an untracked replacement to its tracked version in p2", async () => {
    const { hg, root, put, commit, diff } = fixture();
    put("overlap", "base version\n");
    hg(["add", "overlap"]);
    const base = commit("base");
    put("second", "right\n");
    hg(["add", "second"]);
    const p2 = commit("right");
    hg(["update", "-r", base]);
    hg(["remove", "overlap"]);
    commit("left");
    hg(["merge", "-r", p2]);
    put("overlap", "physical replacement\n");
    expect(hg(["status", "--unknown"])).toBe("? overlap");
    const review = await diff("hg-uncommitted-p2");
    expect(review.error).toBeUndefined();
    const replacement = parseDiffToFiles(review.patch).filter(entry => entry.path === "overlap");
    expect(replacement).toHaveLength(1);
    expect(replacement[0]?.status).toBe("modified");
    expect(replacement[0]?.patch).toContain("-base version\n+physical replacement");
    await applyToBase(root, p2, review.patch);
  }, 10_000);

  test("refuses an unresolved working-copy conflict even when viewing p2", async () => {
    const { hg, put, commit, diff } = fixture();
    put("conflict", "base\n");
    hg(["add", "conflict"]);
    const base = commit("base");
    put("conflict", "left\n");
    const left = commit("left");
    hg(["update", "-r", base]);
    put("conflict", "right\n");
    commit("right");
    hg(["merge", "-r", left], 1);
    expect(await diff("hg-uncommitted-p2")).toMatchObject({ patch: "", error: 'Unresolved Mercurial merge: "conflict".' });
  }, 8_000);

  test("uses the nearest Git or Mercurial root", async () => {
    const { root } = fixture();
    const git = join(root, "git");
    mkdirSync(git);
    expect((await gitRuntime.runGit(["init", "-q"], { cwd: git })).exitCode).toBe(0);
    await expect(prepareLocalReviewDiff({ ...opts(git), hgPaths: ["README.md"] })).rejects.toThrow("requires a Mercurial repository");
    const nestedHg = join(git, "nested-hg");
    mkdirSync(nestedHg);
    scratchHg(nestedHg, ["init"]);
    expect((await prepareLocalReviewDiff(opts(git))).gitContext.vcsType).toBe("git");
    expect((await preparePiReview(opts(nestedHg))).gitContext.vcsType).toBe("hg");
    // Unknown repository requirements make native `hg root` fail. Ownership
    // still belongs to the nearer Hg checkout; do not review the outer Git.
    writeFileSync(join(nestedHg, ".hg", "requires"), "not-a-real-hg-requirement\n");
    scratchHg(nestedHg, ["root"], 255);
    await expect(preparePiReview(opts(nestedHg))).rejects.toThrow("not-a-real-hg-requirement");
  }, 8_000);

  test.skipIf(process.platform === "win32")("does not fall back to containing Git when hg is missing", async () => {
    const { root } = fixture();
    const outer = join(root, "git");
    const nestedHg = join(outer, "hg");
    const bin = join(root, "bin");
    mkdirSync(nestedHg, { recursive: true });
    mkdirSync(bin);
    scratchHg(nestedHg, ["init"]);
    expect((await gitRuntime.runGit(["init", "-q"], { cwd: outer })).exitCode).toBe(0);
    symlinkSync(Bun.which("git")!, join(bin, "git"));
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      await expect(preparePiReview(opts(nestedHg))).rejects.toThrow("hg executable not found");
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  }, 8_000);
});

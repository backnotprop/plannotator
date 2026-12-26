/**
 * Tries to make two checkouts of this repository disagree about a diff:
 *
 *   bun scripts/review-perf/fuzz.ts --base <checkout> --next <checkout> [--seed 1] [--seconds 60] [--steps 12] [--only <case>]
 *
 * Every case is a pair of twin repositories that get the same random Git
 * settings and the same random steps (edits, touches, renames, staging,
 * commits, conflicts, submodules, odd names, oversized and unreadable files).
 * One checkout reads one twin, the other the other, because reading refreshes
 * Git's index and would hide a touched file from whoever reads second.
 *
 * After every step the two must agree on the diff, its error, the file
 * identities, both sides of changed files, the sections and the Git context.
 * After every case they must agree, for each pair of moments, whether the
 * diff went out of date between them; a disagreement also says whether the
 * patch had really changed.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { flag, twoCheckouts, type Side } from "./checkouts";
import { scratch } from "./world";

const seed = Number(flag("seed") ?? 1);
const repos = Number(flag("repos") ?? Infinity);
const steps = Number(flag("steps") ?? 12);
const seconds = Number(flag("seconds") ?? 60);
const only = flag("only");

const world = scratch("fuzz");
const sides = await twoCheckouts(world.dir);
const CAP = sides[0].core.MAX_REVIEW_FILE_CONTENT_BYTES;

function random(from: number) {
  let state = from >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (n: number) => Math.floor(next() * n),
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const NAMES = [
  "a.ts", "b.ts", "src/c.ts", "src/deep/d.txt", "src/crlf.txt", "with space.txt", "naïve.md", "tab\tname.txt", "-dash.txt",
  "quote\"d.txt", "[glob]*.txt", "pic.bin", "conv.dat", "clean.flt", "empty.txt", "new\nline.txt", ":colon.txt", "ident.id",
] as const;

const SETTINGS: readonly (readonly string[])[] = [
  ["core.autocrlf", "true"], ["core.autocrlf", "input"], ["core.quotepath", "false"], ["core.filemode", "false"],
  ["diff.renames", "false"], ["diff.renames", "copies"], ["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"],
  ["diff.external", "false"], ["diff.algorithm", "histogram"], ["diff.context", "0"], ["diff.interHunkContext", "9"],
  ["diff.relative", "true"], ["diff.submodule", "log"], ["diff.ignoreSubmodules", "dirty"], ["diff.suppressBlankEmpty", "true"],
  ["diff.colorMoved", "zebra"], ["color.ui", "always"], ["status.showUntrackedFiles", "no"], ["status.renames", "false"],
  ["core.trustctime", "false"], ["core.untrackedCache", "true"], ["index.version", "4"], ["core.abbrev", "5"], ["core.safecrlf", "true"],
  ["diff.autoRefreshIndex", "false"], ["diff.wsErrorHighlight", "all"], ["diff.dirstat", "lines"], ["merge.conflictStyle", "diff3"],
];
const ATTRIBUTES = [
  "*.dat diff=conv", "*.flt filter=squash", "*.id ident", "*.txt text=auto", "crlf.txt text eol=crlf", "*.ts -diff", "*.md binary",
  "*.txt working-tree-encoding=UTF-16LE", "*.ts whitespace=trailing-space",
];

interface Twin { dirs: readonly [string, string]; log: string[] }

function inBoth(twin: Twin, action: (dir: string) => void): void {
  for (const dir of twin.dirs) action(dir);
}
let clock = 1_700_000_000;
function gitBoth(twin: Twin, ...args: string[]): void {
  const date = `${++clock} +0000`;
  const [left, right] = twin.dirs.map((cwd) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }));
  if (left!.status !== right!.status) throw new Error(`Twins drifted at git ${args.join(" ")}: ${left!.stderr} | ${right!.stderr}`);
}

function text(rng: Random): string {
  const eol = rng.chance(0.2) ? "\r\n" : "\n";
  const body = Array.from({ length: 1 + rng.below(40) }, (_, n) => (rng.chance(0.2) ? `change ${rng.below(1000)}` : `line ${n}`)).join(eol);
  return body + (rng.chance(0.8) ? eol : "");
}

function write(twin: Twin, name: string, content: string | Buffer): void {
  inBoth(twin, (dir) => {
    const path = join(dir, name);
    try {
      if (existsSync(path)) chmodSync(path, 0o644);
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    } catch { /* a folder took the name */ }
  });
}

const STEPS: Record<string, (twin: Twin, rng: Random, name: string) => void> = {
  edit: (twin, rng, name) => write(twin, name, text(rng)),
  editAgain: (twin, rng, name) => inBoth(twin, (dir) => { const path = join(dir, name); if (isFile(path)) writeFileSync(path, readFileSync(path, "latin1").replace(/line (\d)/, "LINE $1"), "latin1"); }),
  spaces: (twin, _rng, name) => inBoth(twin, (dir) => { const path = join(dir, name); if (isFile(path)) writeFileSync(path, readFileSync(path, "latin1").replaceAll("line", " line"), "latin1"); }),
  crlf: (twin, _rng, name) => inBoth(twin, (dir) => { const path = join(dir, name); if (isFile(path)) writeFileSync(path, readFileSync(path, "latin1").replace(/\r?\n/g, "\r\n"), "latin1"); }),
  touch: (twin, _rng, name) => { clock += 7; inBoth(twin, (dir) => { const path = join(dir, name); if (isFile(path)) utimesSync(path, clock, clock); }); },
  touchAll: (twin) => { clock += 7; inBoth(twin, (dir) => { for (const name of NAMES) if (isFile(join(dir, name))) utimesSync(join(dir, name), clock, clock); }); },
  empty: (twin, _rng, name) => write(twin, name, ""),
  binary: (twin, rng, name) => write(twin, name, Buffer.from([0, 1, rng.below(255), 0, 255])),
  oversized: (twin, rng, name) => write(twin, name, Buffer.alloc(CAP + 1 + rng.below(3), "x y\n")),
  oversizedSpaces: (twin, _rng, name) => inBoth(twin, (dir) => { const path = join(dir, name); if (isFile(path)) writeFileSync(path, readFileSync(path, "latin1").replaceAll("x y", "x  y"), "latin1"); }),
  remove: (twin, _rng, name) => inBoth(twin, (dir) => { if (!isDirectory(join(dir, name))) rmSync(join(dir, name), { force: true }); }),
  link: (twin, rng, name) => { const target = rng.pick(NAMES); inBoth(twin, (dir) => { const path = join(dir, name); if (isDirectory(path)) return; rmSync(path, { force: true }); mkdirSync(dirname(path), { recursive: true }); symlinkSync(target, path); }); },
  folder: (twin, _rng, name) => inBoth(twin, (dir) => { const path = join(dir, name); if (isDirectory(path)) return; rmSync(path, { force: true }); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "inside.txt"), "inside\n"); }),
  executable: (twin, rng, name) => { const mode = rng.pick([0o755, 0o644]); inBoth(twin, (dir) => { if (isFile(join(dir, name))) chmodSync(join(dir, name), mode); }); },
  unreadable: (twin, _rng, name) => inBoth(twin, (dir) => { if (isFile(join(dir, name))) chmodSync(join(dir, name), 0); }),
  move: (twin, rng, name) => { const to = rng.pick(NAMES); inBoth(twin, (dir) => { if (isFile(join(dir, name)) && !existsSync(join(dir, to))) { mkdirSync(dirname(join(dir, to)), { recursive: true }); renameSync(join(dir, name), join(dir, to)); } }); },
  gitMove: (twin, rng, name) => gitBoth(twin, "mv", "--", name, rng.pick(NAMES)),
  stage: (twin, _rng, name) => gitBoth(twin, "add", "--", `:(literal)${name}`),
  stageAll: (twin) => gitBoth(twin, "add", "-A"),
  intend: (twin, _rng, name) => gitBoth(twin, "add", "-N", "--", `:(literal)${name}`),
  unstage: (twin) => gitBoth(twin, "reset", "-q"),
  uncache: (twin, _rng, name) => gitBoth(twin, "rm", "-q", "--cached", "-f", "--", `:(literal)${name}`),
  restore: (twin, _rng, name) => gitBoth(twin, "checkout", "HEAD", "--", `:(literal)${name}`),
  commit: (twin) => gitBoth(twin, "commit", "-q", "-m", "step"),
  commitAll: (twin) => { gitBoth(twin, "add", "-A"); gitBoth(twin, "commit", "-q", "-m", "all"); },
  undoCommit: (twin) => gitBoth(twin, "reset", "-q", "--soft", "HEAD~1"),
  moveBase: (twin) => gitBoth(twin, "branch", "-f", "main", "HEAD"),
  detach: (twin) => gitBoth(twin, "checkout", "-q", "--detach"),
  assumeUnchanged: (twin, _rng, name) => gitBoth(twin, "update-index", "--assume-unchanged", "--", name),
  conflict: (twin, rng, name) => {
    gitBoth(twin, "add", "-A"); gitBoth(twin, "commit", "-q", "-m", "ours"); gitBoth(twin, "branch", "-f", "other", "HEAD~1");
    gitBoth(twin, "checkout", "-q", "other"); write(twin, name, text(rng)); gitBoth(twin, "add", "-A"); gitBoth(twin, "commit", "-q", "-m", "theirs");
    gitBoth(twin, "merge", "work");
  },
  endMerge: (twin) => gitBoth(twin, "merge", "--abort"),
  submodule: (twin) => { gitBoth(twin, "-c", "protocol.file.allow=always", "submodule", "add", "-q", "../sub", "sub"); },
  submoduleEdit: (twin, rng) => inBoth(twin, (dir) => { if (existsSync(join(dir, "sub/s.txt"))) writeFileSync(join(dir, "sub/s.txt"), text(random(rng.below(1)))); }),
  submoduleCommit: (twin) => gitBoth(twin, "-C", "sub", "commit", "-q", "-a", "--allow-empty", "-m", "sub"),
  nestedRepo: (twin) => inBoth(twin, (dir) => { spawnSync("git", ["init", "-q", "nested"], { cwd: dir }); if (existsSync(join(dir, "nested"))) writeFileSync(join(dir, "nested/n.txt"), "n\n"); }),
  attributes: (twin, rng) => write(twin, ".gitattributes", `${rng.pick(ATTRIBUTES)}\n${rng.pick(ATTRIBUTES)}\n`),
  ignore: (twin, rng) => write(twin, ".gitignore", rng.pick(["*.txt\n", "src/\n", "\n"])),
  nothing: () => {},
};
const isFile = (path: string) => { try { return lstatSync(path).isFile() && (statSync(path).mode & 0o400) !== 0; } catch { return false; } };
const isDirectory = (path: string) => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

const EDITS = ["edit", "edit", "editAgain", "spaces", "touch"] as const;

const TRACKED: readonly [string, boolean][] = [
  ["since-base", false], ["uncommitted", false], ["staged", false], ["unstaged", false], ["local-vs-remote", false], ["merge-base", false],
  ["last-commit", false], ["since-base", true], ["uncommitted", true], ["unstaged", true], ["staged", true],
];

interface Finding { kind: string; detail: string; where: string }
const findings: Finding[] = [];
const counts = { cases: 0, steps: 0, diffs: 0, nonEmpty: 0, identities: 0, identitiesAddedForLineBreakNames: 0, contents: 0, verdicts: 0, staleVerdicts: 0, errors: 0, errorsNamingAnotherCommand: 0 };

async function fuzz(number: number): Promise<void> {
  const rng = random(seed * 100_003 + number);
  const root = join(world.dir, `case-${number}`);
  const twin: Twin = { dirs: [join(root, "left/repo"), join(root, "right/repo")], log: [] };
  inBoth(twin, (dir) => {
    mkdirSync(dir, { recursive: true });
    const sub = join(dir, "../sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "s.txt"), "sub\n");
    const env = { ...process.env, GIT_AUTHOR_DATE: "1700000000 +0000", GIT_COMMITTER_DATE: "1700000000 +0000" };
    for (const args of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "sub"]]) spawnSync("git", args, { cwd: sub, env });
  });
  const format = rng.chance(0.15) ? "sha256" : "sha1";
  gitBoth(twin, "init", "-q", "-b", "main", `--object-format=${format}`);
  twin.log.push(format);
  gitBoth(twin, "config", "diff.conv.textconv", "tr a-z A-Z <");
  gitBoth(twin, "config", "filter.squash.clean", "tr -s ' '");
  for (let n = rng.below(4); n > 0; n--) {
    const [key, value] = rng.pick(SETTINGS) as [string, string];
    gitBoth(twin, "config", key, value);
    twin.log.push(`${key}=${value}`);
  }
  if (rng.chance(0.4)) { STEPS.attributes!(twin, rng, ""); twin.log.push(`attributes ${JSON.stringify(readFileSync(join(twin.dirs[0], ".gitattributes"), "utf8"))}`); }
  if (rng.chance(0.93)) {
    for (const name of NAMES) if (rng.chance(0.6)) write(twin, name, name === "pic.bin" ? Buffer.from([0, 1, 2]) : text(rng));
    if (rng.chance(0.15)) write(twin, "b.ts", Buffer.alloc(CAP + 9, "x y\n"));
    gitBoth(twin, "add", "-A"); gitBoth(twin, "commit", "-q", "-m", "start");
    gitBoth(twin, "update-ref", "refs/remotes/origin/main", "HEAD");
    gitBoth(twin, "checkout", "-q", "-b", "work");
    gitBoth(twin, "remote", "add", "origin", "https://example.invalid/none.git");
    gitBoth(twin, "config", "branch.work.remote", "origin"); gitBoth(twin, "config", "branch.work.merge", "refs/heads/main");
  } else twin.log.push("no commits");
  const inside = rng.chance(0.2) ? "src" : "";
  if (inside) inBoth(twin, (dir) => mkdirSync(join(dir, inside), { recursive: true }));
  const cwds = twin.dirs.map((dir) => join(dir, inside));
  if (inside) twin.log.push("from src/");

  const same = (kind: string, left: unknown, right: unknown) => {
    const clean = (value: unknown, dir: string) => JSON.stringify(value)?.replaceAll(dir, "<repo>").replace(/"relativeDate":"[^"]*"/g, "") ?? "undefined";
    const [a, b] = [clean(left, twin.dirs[0]), clean(right, twin.dirs[1])];
    if (a === b) return;
    let at = 0;
    while (a[at] === b[at]) at++;
    findings.push({ kind, detail: `${a.slice(Math.max(0, at - 60), at + 140)}\n     -> ${b.slice(Math.max(0, at - 60), at + 140)}`, where: `case ${number}: ${twin.log.join(" | ")}` });
  };
  const both = async <T>(ask: (side: Side, cwd: string) => Promise<T>): Promise<[T, T]> =>
    Promise.all(sides.map((side, index) => ask(side, cwds[index]!))) as Promise<[T, T]>;

  const tracked = NAMES.filter((name) => spawnSync("git", ["ls-files", "--error-unmatch", "--", `:(literal)${name}`], { cwd: twin.dirs[0] }).status === 0);
  const busy = tracked.length ? [rng.pick(tracked), rng.pick(tracked)] : [rng.pick(NAMES)];
  const moments: { step: string; prints: [string | null, string | null][]; patches: string[] }[] = [];
  for (let step = 0; step <= steps; step++) {
    if (step > 0) {
      // Half of the steps save the same few tracked files again: without them hardly any verdict is about a tracked edit.
      const saving = rng.chance(0.5);
      const kind = saving ? rng.pick(EDITS) : rng.pick(Object.keys(STEPS));
      const name = saving ? rng.pick(busy) : rng.pick(tracked.length && rng.chance(0.5) ? tracked : NAMES);
      STEPS[kind]!(twin, rng, name);
      twin.log.push(`${kind} ${JSON.stringify(name)}`);
      if (inside) inBoth(twin, (dir) => mkdirSync(join(dir, inside), { recursive: true }));
    }
    counts.steps++;
    // The verdict first: rendering refreshes the index, which is what a probe must cope without.
    const prints: [string | null, string | null][] = [];
    for (const [type, hideWhitespace] of TRACKED) {
      prints.push(await both(({ core, runtime }, cwd) => core.getGitDiffFingerprint(runtime, type as never, "main", cwd, { hideWhitespace })));
    }
    const patches: string[] = [];
    for (const [type, hideWhitespace] of TRACKED) {
      const [left, right] = await both(({ core, runtime }, cwd) => core.runGitDiff(runtime, type as never, "main", cwd, { hideWhitespace, captureFileIdentities: true }));
      const view = `${type}${hideWhitespace ? " -w" : ""}`;
      const { fileIdentities: leftIds = {}, ...leftDiff } = left;
      const { fileIdentities: rightIds = {}, ...rightDiff } = right;
      // Which of its Git commands met an unreadable file first may differ; what it says about the file may not.
      const reason = (diff: { error?: string }) => ({ ...diff, error: diff.error?.replace(/^git .*? failed: /s, "").replace(/\): .*$/s, ")") });
      same(`diff ${view}`, reason(leftDiff), reason(rightDiff));
      if (leftDiff.error !== rightDiff.error) counts.errorsNamingAnotherCommand++;
      same(`identities ${view}`, leftIds, Object.fromEntries(Object.entries(rightIds).filter(([path]) => path in leftIds)));
      for (const path of Object.keys(rightIds)) {
        if (path in leftIds) continue;
        const odd = path.includes("\n");
        const [, , , , oldId, id] = JSON.parse(rightIds[path]!) as string[];
        const hashed = spawnSync("git", ["hash-object", "--", path], { cwd: twin.dirs[1], encoding: "utf8" }).stdout.trim();
        if (odd && (id === hashed || id === oldId)) counts.identitiesAddedForLineBreakNames++;
        else same(`identity added ${view}`, undefined, [path, rightIds[path]]);
      }
      patches.push(left.error ? `error ${left.error}` : left.patch);
      counts.diffs++;
      if (left.patch) counts.nonEmpty++;
      if (left.error) counts.errors++;
      counts.identities += Object.keys(left.fileIdentities ?? {}).length;
      const paths = Object.keys(left.fileIdentities ?? {});
      if (!hideWhitespace && paths.length) {
        const path = rng.pick(paths);
        const [old] = JSON.parse(left.fileIdentities![path]!) as [string | null];
        const contents = await both(({ core, runtime }, cwd) => core.getFileContentsForDiff(runtime, type as never, "main", path, old && old !== path ? old : undefined, cwd)
          .catch((error: Error) => ({ threw: error.message })));
        same(`contents ${type}`, ...contents);
        counts.contents++;
      }
    }
    same("sections", ...await both(({ core, runtime }, cwd) => core.getSinceBaseSections(runtime, "main", cwd)));
    same("context", ...await both(({ core, runtime }, cwd) => core.getGitContext(runtime, cwd)));
    moments.push({ step: twin.log.at(-1)!, prints, patches });
  }

  TRACKED.forEach(([type, hideWhitespace], index) => {
    for (let to = 1; to < moments.length; to++) {
      for (let from = 0; from < to; from++) {
        const stale = (side: 0 | 1) => {
          const [then, now] = [moments[from]!.prints[index]![side], moments[to]!.prints[index]![side]];
          return then !== null && now !== null && then !== now;
        };
        counts.verdicts++;
        if (stale(0)) counts.staleVerdicts++;
        if (stale(0) === stale(1)) continue;
        const really = moments[from]!.patches[index] !== moments[to]!.patches[index];
        findings.push({
          kind: `notice ${type}${hideWhitespace ? " -w" : ""}: ${stale(0) ? "stale -> fresh" : "fresh -> stale"}, patch ${really ? "CHANGED" : "same"}`,
          detail: `${moments[from]!.step} (${from}) .. ${moments[to]!.step} (${to})\n     ${moments[from]!.prints[index]} .. ${moments[to]!.prints[index]}`,
          where: `case ${number}: ${twin.log.join(" | ")}`,
        });
      }
    }
  });
  counts.cases++;
  spawnSync("chmod", ["-R", "u+rwX", root]);
  rmSync(root, { recursive: true, force: true });
}

try {
  const end = performance.now() + seconds * 1000;
  let next = 0;
  if (only) await fuzz(Number(only));
  else await Promise.all(Array.from({ length: 5 }, async () => {
    while (next < repos && performance.now() < end) await fuzz(next++);
  }));
} finally {
  spawnSync("chmod", ["-R", "u+rwX", world.dir]);
  world.remove();
}
const kinds = Map.groupBy(findings, (finding) => finding.kind);
for (const [kind, list] of kinds) {
  console.log(`\n${kind}: ${list.length} times, in ${new Set(list.map((item) => item.where)).size} moments`);
  for (const item of list.slice(0, only ? 20 : 2)) console.log(`   ${item.detail}\n     ${item.where.slice(0, 700)}`);
}
console.log(`\nseed ${seed}: ${JSON.stringify(counts)}\n${findings.length} disagreements`);
process.exit(findings.length ? 1 : 0);

/**
 * When does the review say the diff is out of date? One table for two checkouts:
 *
 *   bun scripts/review-perf/notice.ts --base <checkout> --next <checkout>
 *
 * Each row is one thing a person or an agent can do while a review is open.
 * Each cell is one kind of diff: whether the patch really changed, then what
 * each checkout says. `=` means both say the truth, otherwise the cell reads
 * `patch/base/next` with C for changed, s for the same and ? for "cannot tell"
 * (which the server shows as up to date). Exit code 1 when the two differ.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_REVIEW_FILE_CONTENT_BYTES } from "../../packages/shared/review-core";
import { twoCheckouts } from "./checkouts";
import { git, scratch } from "./world";

const world = scratch("notice");
const sides = await twoCheckouts(world.dir);

const VIEWS = [
  ["since-base", false], ["uncommitted", false], ["unstaged", false], ["staged", false], ["last-commit", false], ["merge-base", false],
  ["since-base", true], ["uncommitted", true], ["unstaged", true], ["staged", true],
] as const;

type Change = { name: string; before?: (dir: string) => void; change: (dir: string) => void };
const at = (dir: string, name: string) => join(dir, name);
const add = (dir: string, name: string, text: string) => writeFileSync(at(dir, name), text);
const run = (cwd: string, ...args: string[]) => { spawnSync("git", args, { cwd }); };
const replace = (dir: string, name: string, from: string, to: string) => add(dir, name, readFileSync(at(dir, name), "utf8").replaceAll(from, to));
const later = (dir: string, name: string) => utimesSync(at(dir, name), 1_800_000_000, 1_800_000_000);
const big = (letter: string) => letter.repeat(MAX_REVIEW_FILE_CONTENT_BYTES + 1);

const CHANGES: Change[] = [
  { name: "nothing", change: () => {} },
  { name: "edit a changed file", change: (d) => appendFileSync(at(d, "edited.ts"), "more\n") },
  { name: "edit a clean file", change: (d) => appendFileSync(at(d, "clean.ts"), "more\n") },
  { name: "edit a new file", change: (d) => appendFileSync(at(d, "new.ts"), "more\n") },
  { name: "edit a staged file", change: (d) => appendFileSync(at(d, "staged.ts"), "more\n") },
  { name: "same size, same mtime edit", before: (d) => later(d, "edited.ts"), change: (d) => { replace(d, "edited.ts", "line 3", "LINE 3"); later(d, "edited.ts"); } },
  { name: "whitespace only, changed file", change: (d) => replace(d, "edited.ts", "line 3", "line  3") },
  { name: "whitespace only, clean file", change: (d) => replace(d, "clean.ts", "line 3", "line  3") },
  { name: "whitespace only, new file", change: (d) => replace(d, "new.ts", "line 3", "line  3") },
  { name: "undo the edit", change: (d) => run(d, "checkout", "HEAD", "--", "edited.ts") },
  { name: "save a changed file unchanged", change: (d) => later(d, "edited.ts") },
  { name: "save a clean file unchanged", change: (d) => later(d, "clean.ts") },
  { name: "save a new file unchanged", change: (d) => later(d, "new.ts") },
  { name: "git status refreshes a touched file", before: (d) => later(d, "clean.ts"), change: (d) => run(d, "status") },
  { name: "add a file", change: (d) => add(d, "another.ts", "x\n") },
  { name: "add an empty file", change: (d) => add(d, "another.ts", "") },
  { name: "add an ignored file", before: (d) => add(d, ".git/info/exclude", "*.log\n"), change: (d) => add(d, "x.log", "x\n") },
  { name: "delete a new file", change: (d) => rmSync(at(d, "new.ts")) },
  { name: "delete a clean file", change: (d) => rmSync(at(d, "clean.ts")) },
  { name: "delete a changed file", change: (d) => rmSync(at(d, "edited.ts")) },
  { name: "rename a clean file", change: (d) => renameSync(at(d, "clean.ts"), at(d, "moved.ts")) },
  { name: "git mv a clean file", change: (d) => run(d, "mv", "clean.ts", "moved.ts") },
  { name: "chmod +x a changed file", change: (d) => chmodSync(at(d, "edited.ts"), 0o755) },
  { name: "chmod +x a clean file", change: (d) => chmodSync(at(d, "clean.ts"), 0o755) },
  { name: "chmod +x a new file", change: (d) => chmodSync(at(d, "new.ts"), 0o755) },
  { name: "file becomes a symlink", change: (d) => { rmSync(at(d, "clean.ts")); symlinkSync("new.ts", at(d, "clean.ts")); } },
  { name: "symlink retargeted", before: (d) => symlinkSync("new.ts", at(d, "link")), change: (d) => { rmSync(at(d, "link")); symlinkSync("clean.ts", at(d, "link")); } },
  { name: "file becomes a folder", change: (d) => { rmSync(at(d, "clean.ts")); mkdirSync(at(d, "clean.ts")); add(d, "clean.ts/in.ts", "x\n"); } },
  { name: "stage an edit", change: (d) => run(d, "add", "edited.ts") },
  { name: "stage a new file", change: (d) => run(d, "add", "new.ts") },
  { name: "git add -N a new file", change: (d) => run(d, "add", "-N", "new.ts") },
  { name: "unstage", change: (d) => run(d, "reset", "-q") },
  { name: "stage everything", change: (d) => run(d, "add", "-A") },
  { name: "commit what is staged", change: (d) => run(d, "commit", "-qm", "more") },
  { name: "commit everything", change: (d) => { run(d, "add", "-A"); run(d, "commit", "-qm", "all"); } },
  { name: "amend only the message", change: (d) => run(d, "commit", "-q", "--amend", "--only", "-m", "reworded") },
  { name: "stash", change: (d) => run(d, "stash", "-q", "-u") },
  { name: "switch branch", change: (d) => run(d, "checkout", "-q", "-b", "elsewhere") },
  { name: "base branch moves", change: (d) => run(d, "branch", "-f", "main", "HEAD") },
  { name: "merge stops on a conflict", before: (d) => { run(d, "add", "-A"); run(d, "commit", "-qm", "all"); run(d, "checkout", "-q", "-b", "other", "HEAD~1"); add(d, "edited.ts", "theirs\n"); run(d, "commit", "-qam", "theirs"); run(d, "checkout", "-q", "work"); }, change: (d) => run(d, "merge", "other") },
  { name: "edit a conflicted file", before: (d) => { CHANGES.find((c) => c.name.startsWith("merge stops"))!.before!(d); run(d, "merge", "other"); }, change: (d) => appendFileSync(at(d, "edited.ts"), "more\n") },
  { name: "resolve the conflict", before: (d) => { CHANGES.find((c) => c.name.startsWith("merge stops"))!.before!(d); run(d, "merge", "other"); }, change: (d) => { add(d, "edited.ts", "both\n"); run(d, "add", "edited.ts"); } },
  { name: "edit an oversized file", before: (d) => { add(d, "big.txt", big("a")); run(d, "add", "big.txt"); run(d, "commit", "-qm", "big"); add(d, "big.txt", big("b")); }, change: (d) => add(d, "big.txt", `${big("b")}b`) },
  { name: "oversized, same size edit", before: (d) => { add(d, "big.txt", big("a")); run(d, "add", "big.txt"); run(d, "commit", "-qm", "big"); add(d, "big.txt", big("b")); }, change: (d) => { add(d, "big.txt", big("c")); later(d, "big.txt"); } },
  { name: "oversized new file, same size edit", before: (d) => add(d, "big.txt", big("b")), change: (d) => { add(d, "big.txt", big("c")); later(d, "big.txt"); } },
  { name: "file grows past the limit", change: (d) => add(d, "edited.ts", big("z")) },
  { name: "binary file edited", before: (d) => add(d, "pic.bin", "\0a"), change: (d) => add(d, "pic.bin", "\0b") },
  { name: "tracked binary file edited", before: (d) => { add(d, "pic.bin", "\0a"); run(d, "add", "pic.bin"); run(d, "commit", "-qm", "pic"); add(d, "pic.bin", "\0b"); }, change: (d) => add(d, "pic.bin", "\0c") },
  { name: "file made unreadable", change: (d) => chmodSync(at(d, "edited.ts"), 0) },
  { name: "submodule commit moves", before: submodule, change: (d) => { add(d, "sub/s.txt", "t\n"); run(at(d, "sub"), "commit", "-qam", "t"); } },
  { name: "submodule file edited", before: submodule, change: (d) => add(d, "sub/s.txt", "t\n") },
  { name: "dirty submodule edited again", before: (d) => { submodule(d); add(d, "sub/s.txt", "t\n"); }, change: (d) => add(d, "sub/s.txt", "u\n") },
  { name: "crlf edit under autocrlf", before: (d) => run(d, "config", "core.autocrlf", "input"), change: (d) => replace(d, "clean.ts", "\n", "\r\n") },
  { name: "edit the clean filter removes", before: (d) => { run(d, "config", "filter.squash.clean", "tr -s ' '"); add(d, ".gitattributes", "*.ts filter=squash\n"); }, change: (d) => replace(d, "edited.ts", "line 3", "line   3") },
  { name: "text conversion set for a file", before: (d) => run(d, "config", "diff.up.textconv", "tr a-z A-Z <"), change: (d) => add(d, ".git/info/attributes", "*.ts diff=up\n") },
  { name: "text conversion itself changes", before: (d) => { run(d, "config", "diff.up.textconv", "tr a-z A-Z <"); add(d, ".git/info/attributes", "*.ts diff=up\n"); }, change: (d) => run(d, "config", "diff.up.textconv", "tr a-z b-z <") },
  { name: "edit text conversion hides", before: (d) => { run(d, "config", "diff.up.textconv", "tr a-z A-Z <"); add(d, ".git/info/attributes", "*.ts diff=up\n"); }, change: (d) => replace(d, "edited.ts", "line 3", "LINE 3") },
  { name: "attributes mark the file binary", change: (d) => add(d, ".git/info/attributes", "*.ts binary\n") },
  { name: ".gitattributes marks the file binary", change: (d) => add(d, ".gitattributes", "*.ts binary\n") },
  { name: "git config diff.context", change: (d) => run(d, "config", "diff.context", "0") },
  { name: "git config diff.algorithm", change: (d) => run(d, "config", "diff.algorithm", "patience") },
  { name: "git config diff.renames", before: (d) => { run(d, "mv", "clean.ts", "moved.ts"); }, change: (d) => run(d, "config", "diff.renames", "false") },
  { name: "git config core.autocrlf", before: (d) => replace(d, "edited.ts", "\n", "\r\n"), change: (d) => run(d, "config", "core.autocrlf", "input") },
];

function submodule(dir: string): void {
  run(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", "../sub", "sub");
  run(dir, "commit", "-qm", "sub");
}

function repository(dir: string): void {
  const sub = join(dir, "../sub");
  mkdirSync(sub, { recursive: true });
  git(sub, "init", "-q");
  add(sub, "s.txt", "s\n");
  git(sub, "add", ".");
  git(sub, "commit", "-qm", "sub");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  const lines = Array.from({ length: 30 }, (_, n) => `line ${n}\n`).join("");
  for (const name of ["edited.ts", "clean.ts", "staged.ts"]) add(dir, name, `${name}\n${lines}`);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "start");
  git(dir, "checkout", "-q", "-b", "work");
  add(dir, "committed.ts", "x\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "work");
  replace(dir, "staged.ts", "line 15", "line fifteen");
  git(dir, "add", ".");
  replace(dir, "edited.ts", "line 15", "line fifteen");
  add(dir, "new.ts", `new\n${lines}`);
}

type Seen = { print: string | null; patch: string }[];
async function look(side: 0 | 1, cwd: string): Promise<Seen> {
  const { core, runtime } = sides[side];
  const prints: (string | null)[] = [];
  for (const [type, hideWhitespace] of VIEWS) prints.push(await core.getGitDiffFingerprint(runtime, type, "main", cwd, { hideWhitespace }));
  const seen: Seen = [];
  for (const [index, [type, hideWhitespace]] of VIEWS.entries()) {
    const { patch, error } = await core.runGitDiff(runtime, type, "main", cwd, { hideWhitespace });
    seen.push({ print: prints[index]!, patch: error ?? patch });
  }
  return seen;
}
const verdict = (then: string | null, now: string | null) => (then === null || now === null ? "?" : then === now ? "s" : "C");

const rows: string[][] = [];
const tally = { cells: 0, differ: 0, bothRight: 0, baseMissed: 0, nextMissed: 0, baseFalse: 0, nextFalse: 0 };
const queue = CHANGES.map((change, index) => ({ change, index }));
try {
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const { change, index } = item;
      const both = await Promise.all(([0, 1] as const).map(async (side) => {
        const dir = join(world.dir, `${index}-${side}`, "repo");
        repository(dir);
        change.before?.(dir);
        const then = await look(side, dir);
        change.change(dir);
        return { then, now: await look(side, dir) };
      }));
      rows[index] = [change.name, ...VIEWS.map((_, view) => {
        const [base, next] = both.map(({ then, now }) => verdict(then[view]!.print, now[view]!.print)) as [string, string];
        const real = both[1]!.then[view]!.patch === both[1]!.now[view]!.patch ? "s" : "C";
        tally.cells++;
        if (base !== next) tally.differ++;
        const wrong = (said: string) => (said === "?" ? "s" : said) !== real;
        if (wrong(base)) real === "C" ? tally.baseMissed++ : tally.baseFalse++;
        if (wrong(next)) real === "C" ? tally.nextMissed++ : tally.nextFalse++;
        if (base === real && next === real) { tally.bothRight++; return "="; }
        return `${real}/${base}/${next}${base === next ? "" : " !"}`;
      })];
    }
  }));
} finally {
  world.remove();
}
console.log(`| | ${VIEWS.map(([type, hide]) => `${type}${hide ? " -w" : ""}`).join(" | ")} |\n|${"---|".repeat(VIEWS.length + 1)}`);
for (const row of rows) console.log(`| ${row.join(" | ")} |`);
console.log(JSON.stringify(tally));
process.exit(tally.differ ? 1 : 0);

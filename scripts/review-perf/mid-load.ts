/**
 * Changes the repository at every point of a diff load, in two checkouts:
 *
 *   bun scripts/review-perf/mid-load.ts --base <checkout> --next <checkout>
 *
 * A load asks Git several questions. For each one this makes the change just
 * before it, while it runs, and just after it, then looks at what the load
 * returned. Each file must be shown as it was before or after the change
 * ("torn" counts the rest), and a file identity, which is what "viewed" marks
 * are kept by, must never name a version other than the one shown ("wrong").
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_REVIEW_FILE_CONTENT_BYTES, type DiffType } from "../../packages/shared/review-core";
import { flag, twoCheckouts, type Side } from "./checkouts";
import { git, scratch } from "./world";

const world = scratch("mid-load");
const sides = await twoCheckouts(world.dir);
const lines = (word: string) => Array.from({ length: 30 }, (_, n) => `${word} ${n}\n`).join("");
const big = (letter: string) => letter.repeat(MAX_REVIEW_FILE_CONTENT_BYTES + 1);

type Files = Record<string, string | null>;
const START: Files = { "edited.ts": lines("start"), "clean.ts": lines("clean"), "gone.ts": lines("gone"), "grows.ts": lines("grows"), "shrinks.txt": big("s"), "big.txt": big("a"), "staged.ts": lines("staged") };
const FIRST: Files = { ...START, "edited.ts": lines("first"), "grows.ts": lines("grown"), "shrinks.txt": big("t"), "big.txt": big("b"), "staged.ts": lines("staged once"), "new.ts": lines("new"), "added.ts": null, "new-grows.ts": lines("n") };
const SECOND: Files = { ...FIRST, "edited.ts": lines("second"), "clean.ts": lines("no longer clean"), "gone.ts": null, "grows.ts": big("g"), "shrinks.txt": lines("shrunk"), "big.txt": big("c"), "new.ts": lines("newer"), "added.ts": lines("added"), "new-grows.ts": big("n") };

function put(dir: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) text === null ? rmSync(join(dir, name), { force: true }) : writeFileSync(join(dir, name), text);
}
const run = (cwd: string, ...args: string[]) => { spawnSync("git", args, { cwd }); };

interface Repo { dir: string; head: string }
function repository(dir: string): Repo {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  put(dir, START);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "start");
  git(dir, "checkout", "-q", "-b", "work");
  put(dir, { "committed.ts": lines("committed") });
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "work");
  put(dir, { "staged.ts": FIRST["staged.ts"]! });
  git(dir, "add", "staged.ts");
  put(dir, FIRST);
  copyFileSync(join(dir, ".git/index"), join(dir, ".git/index.start"));
  return { dir, head: git(dir, "rev-parse", "HEAD").trim() };
}
function restore({ dir, head }: Repo): void {
  run(dir, "update-ref", "refs/heads/work", head);
  copyFileSync(join(dir, ".git/index.start"), join(dir, ".git/index"));
  put(dir, FIRST);
}
const CHANGES: Record<string, (repo: Repo) => void> = {
  "files edited": ({ dir }) => put(dir, SECOND),
  "all staged": ({ dir }) => run(dir, "add", "-A"),
  "all committed": ({ dir }) => { run(dir, "add", "-A"); run(dir, "commit", "-qm", "all"); },
};

type Shown = Map<string, { section: string; identity: string | undefined }>;
async function load({ core }: Side, runtime: Side["runtime"], cwd: string, type: DiffType, hideWhitespace: boolean): Promise<Shown | string> {
  const { patch, error, fileIdentities = {} } = await core.runGitDiff(runtime, type, "main", cwd, { hideWhitespace, captureFileIdentities: true });
  if (error) return error;
  return new Map(patch.split(/^(?=diff --git )/m).filter(Boolean).map((section) => {
    const path = /^diff --git a\/\S+ b\/(\S+)/.exec(section)![1]!;
    return [path, { section, identity: fileIdentities[path] }];
  }));
}

const WHEN = ["before", "during", "after"] as const;
const tally = sides.map(() => ({ loads: 0, files: 0, shownBefore: 0, shownAfter: 0, identified: 0, unidentified: 0, torn: 0, wrong: 0, errors: 0 }));
const notes = sides.map(() => new Map<string, number>());

async function attack(index: 0 | 1, type: DiffType, hideWhitespace: boolean): Promise<void> {
  const side = sides[index];
  const repo = repository(join(world.dir, `${index}-${type}-${hideWhitespace}`));
  const count = tally[index]!;
  for (const [name, change] of Object.entries(CHANGES)) {
    restore(repo);
    const then = await load(side, side.runtime, repo.dir, type, hideWhitespace);
    change(repo);
    const now = await load(side, side.runtime, repo.dir, type, hideWhitespace);
    if (typeof then === "string" || typeof now === "string") throw new Error(`${type}: ${String(then)} ${String(now)}`);
    let calls = Infinity;
    for (let target = 0; target < calls; target++) {
      for (const when of WHEN) {
        for (const flash of name === "files edited" ? [false, true] : [false]) {
          restore(repo);
          let asked = 0;
          const runtime: Side["runtime"] = {
            ...side.runtime,
            runGit: async (args, options) => {
              const call = asked++;
              if (flash && call === target + 1) put(repo.dir, FIRST);
              if (call !== target) return side.runtime.runGit(args, options);
              if (when === "before") change(repo);
              const answer = side.runtime.runGit(args, options);
              if (when === "during") change(repo);
              const result = await answer;
              if (when === "after") change(repo);
              return result;
            },
          };
          const shown = await load(side, runtime, repo.dir, type, hideWhitespace);
          calls = Math.max(asked, target + 1);
          count.loads++;
          const note = (what: string) => notes[index]!.set(what, (notes[index]!.get(what) ?? 0) + 1);
          if (typeof shown === "string") { count.errors++; note(`error, ${type}, ${name}: ${shown}`); continue; }
          for (const path of new Set([...then.keys(), ...now.keys(), ...shown.keys()])) {
            const [a, b, got] = [then.get(path), now.get(path), shown.get(path)];
            count.files++;
            const isThen = got?.section === a?.section;
            const isNow = got?.section === b?.section;
            if (isThen) count.shownBefore++;
            else if (isNow) count.shownAfter++;
            else { count.torn++; note(`torn, ${type}${hideWhitespace ? " -w" : ""}, ${name}: ${path} ${got ? got.section.split("\n").slice(0, 4).join(" / ").slice(0, 150) : "missing"}`); }
            if (!got) continue;
            if (!got.identity) { count.unidentified++; continue; }
            count.identified++;
            // The patch says which version it shows; without an index line (only the mode changed) the content is the old one.
            const [, , , , oldId, newId] = JSON.parse(got.identity) as (string | null)[];
            const [, shownOld, shownNew] = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(got.section) ?? [];
            const right = shownNew ? oldId!.startsWith(shownOld!) && newId!.startsWith(shownNew) : oldId === newId;
            if (!right) {
              count.wrong++;
              note(`wrong identity, ${type}${hideWhitespace ? " -w" : ""}, ${name}${flash ? " and back" : ""}: ${path} says ${newId}, shows ${shownNew ?? "no index line"}`);
            }
          }
        }
      }
    }
  }
}

const jobs = (["since-base", "uncommitted", "unstaged", "staged"] as const).flatMap((type) =>
  [false, true].flatMap((hideWhitespace) => ([0, 1] as const).map((index) => ({ index, type, hideWhitespace }))));
const only = flag("type");
const queue = jobs.filter((job) => !only || job.type === only);
try {
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await attack(job.index, job.type, job.hideWhitespace);
  }));
} finally {
  world.remove();
}
for (const [index, name] of ["base", "next"].entries()) {
  console.log(`${name}: ${JSON.stringify(tally[index])}`);
  for (const [what, times] of notes[index]!) console.log(`   ${times}x ${what}`);
}
process.exit(tally[1]!.wrong > 0 || tally[1]!.torn > tally[0]!.torn ? 1 : 0);

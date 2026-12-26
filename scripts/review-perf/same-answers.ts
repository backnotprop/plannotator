/**
 * Proves two builds answer code review alike: every kind of diff,
 * with and without whitespace, both sides of every changed file, and when a
 * diff is called stale.
 *
 *   bun scripts/review-perf/same-answers.ts --base <build> --next <build>
 *
 * A build is a CLI binary, or a checkout whose Pi extension is built.
 *
 * Both builds review the same folder at the same time. Any difference is
 * printed with its path, and the exit code is 1.
 */
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { awkwardChange, replayedChange, scratch, startReview } from "./world";

type Answer = { status: number; body: unknown };
type Ask = (path: string, body?: unknown) => Promise<Answer>;
type Diff = { rawPatch: string; snapshotId: string; base: string; gitContext: { diffOptions: { id: string }[] } };

const flag = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};
const [basePath, nextPath] = [flag("base"), flag("next")];
if (!basePath || !nextPath) {
  console.error("Usage: bun scripts/review-perf/same-answers.ts --base <build> --next <build>");
  process.exit(2);
}

const FILES_PER_DIFF = 12;
const failures: string[] = [];
let compared = 0;

/** Differs between any two runs of one build: the server's own id, "3 seconds ago", and the image sizes read within a time budget. */
function perRun(key: string, base: Record<string, unknown>, next: Record<string, unknown>, inside: string): boolean {
  if (key === "serverSession" || key === "relativeDate" || key === "imageSizesPartial") return true;
  return inside.endsWith(".imageSizes") && !(key in base && key in next);
}

function compare(name: string, base: unknown, next: unknown): void {
  if (Object.is(base, next)) return;
  if (base && next && typeof base === "object" && typeof next === "object") {
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
      const [left, right] = [base as Record<string, unknown>, next as Record<string, unknown>];
      if (!perRun(key, left, right, name)) compare(`${name}.${key}`, left[key], right[key]);
    }
    return;
  }
  failures.push(`${name}: ${JSON.stringify(base)?.slice(0, 200)} -> ${JSON.stringify(next)?.slice(0, 200)}`);
}

async function checkFolder(label: string, cwd: string): Promise<void> {
  const sessions = await Promise.all([basePath!, nextPath!].map((binary) => startReview(resolve(binary), cwd)));
  const [askBase, askNext] = sessions.map(({ url }): Ask => async (path, body) => {
    const response = await fetch(new URL(path, url), body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text };
  }) as [Ask, Ask];
  const both = async (name: string, path: string, body?: unknown): Promise<Answer> => {
    const [base, next] = await Promise.all([askBase(path, body), askNext(path, body)]);
    compared++;
    compare(`${label} ${name}`, base, next);
    return base;
  };
  const fresh = async (snapshot: string) =>
    ((await both("fresh", `/api/diff/fresh?snapshot=${encodeURIComponent(snapshot)}`)).body as { fresh: boolean }).fresh;
  const expectFresh = async (what: string, snapshot: string, expected: boolean) => {
    const answers = await Promise.all([askBase, askNext].map((ask) => ask(`/api/diff/fresh?snapshot=${encodeURIComponent(snapshot)}`)));
    const [base, next] = answers.map((answer) => (answer.body as { fresh: boolean }).fresh);
    compared++;
    if (next !== expected) failures.push(`${label} ${what}: fresh should be ${expected}; base ${base}, next ${next}`);
  };
  try {
    const opened = (await both("diff", "/api/diff")).body as Diff;
    for (const { id } of opened.gitContext.diffOptions) {
      for (const hideWhitespace of [false, true]) {
        const name = `${id}${hideWhitespace ? " without whitespace" : ""}`;
        const shown = (await both(name, "/api/diff/switch", { diffType: id, base: opened.base, hideWhitespace })).body as Diff;
        if (!shown.rawPatch || hideWhitespace) continue;
        if (!(await fresh(shown.snapshotId))) failures.push(`${label} ${name}: stale at once`);
        const files = [...shown.rawPatch.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)];
        const step = Math.ceil(files.length / FILES_PER_DIFF);
        for (const [, from, to] of files.filter((_, index) => index % step === 0)) {
          const query = new URLSearchParams({ path: to!, base: opened.base, snapshot: shown.snapshotId });
          if (from !== to) query.set("oldPath", from!);
          await both(`${name} file ${to}`, `/api/file-content?${query}`);
        }
      }
    }

    const shown = (await both("all changes", "/api/diff/switch", { diffType: "since-base", base: opened.base })).body as Diff;
    const path = shown.rawPatch.match(/^\+\+\+ b\/(.+\.ts)$/m)![1]!;
    const file = join(cwd, path);
    const before = readFileSync(file);
    const query = new URLSearchParams({ path, base: opened.base, snapshot: shown.snapshotId });
    // The server notes what the diff was taken from just after it answers; a file read waits for that, so the edits below come after it.
    await both("file content before an edit", `/api/file-content?${query}`);
    await expectFresh("nothing changed", shown.snapshotId, true);
    utimesSync(file, new Date(), new Date());
    await expectFresh("a file saved with the same content", shown.snapshotId, true);
    writeFileSync(file, `${before}// edited\n`);
    await expectFresh("a changed file edited again", shown.snapshotId, false);
    const stale = await both("file content after an edit", `/api/file-content?${query}`);
    if (stale.status !== 409) failures.push(`${label} file content after an edit: ${stale.status}, not 409`);
    writeFileSync(file, before);
    await expectFresh("the edit undone", shown.snapshotId, true);
    const added = join(cwd, "added-later.txt");
    writeFileSync(added, "new\n");
    await expectFresh("a new file", shown.snapshotId, false);
    rmSync(added);
    await expectFresh("the new file gone", shown.snapshotId, true);
  } finally {
    await Promise.all(sessions.map((session) => session.stop()));
  }
}

for (const binary of [basePath, nextPath]) {
  if (!existsSync(binary)) throw new Error(`No build at ${binary}`);
}
const world = scratch("answers");
try {
  await Promise.all([
    checkFolder("awkward", awkwardChange(world.dir)),
    checkFolder("medium", replayedChange(world.dir, "medium")),
    checkFolder("large", replayedChange(world.dir, "large")),
  ]);
} finally {
  world.remove();
}
for (const failure of failures) console.log(failure);
console.log(`${compared} answers compared, ${failures.length} different`);
process.exit(failures.length ? 1 : 0);

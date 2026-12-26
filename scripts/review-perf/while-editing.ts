/**
 * Reviews a repository while something keeps saving files in it, on two builds:
 *
 *   bun scripts/review-perf/while-editing.ts --base <build> --next <build> [--seconds 50] [--save once]
 *
 * By default a file is saved every 50 ms or so. With `--save once` each round
 * makes one save, at a random moment from the request to 600 ms later, which is
 * how a person or an agent meets a load.
 *
 * A build is a CLI binary or a checkout with its Pi extension built. Every
 * version of a file is one word repeated, so an answer can be checked alone:
 *
 *   failed      the diff came back as an error instead of a patch
 *   torn        one file's patch mixes two versions
 *   mixed       an opened file's contents are not the version its patch shows
 *   refused     an opened file answered 409, "the diff is stale" (this is right)
 *   missed      saving stopped, the page says up to date, but the patch is old
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { flag } from "./checkouts";
import { git, scratch, startReview } from "./world";

const builds = [flag("base"), flag("next")];
if (builds.some((build) => !build)) throw new Error("Needs --base <build> --next <build>");
const seconds = Number(flag("seconds") ?? 50);
const once = flag("save") === "once";

const FILES = ["edited.ts", "clean.ts", "new.ts", "grows.ts"];
const version = (word: string, count: number) => Array.from({ length: count }, (_, n) => `${word} ${n}\n`).join("");
const VIEWS = ["since-base", "uncommitted", "unstaged"];

interface Diff { rawPatch: string; snapshotId: string; base: string; error?: string }

async function review(build: string, cwd: string) {
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "-q", "-b", "main");
  for (const name of FILES) if (name !== "new.ts") writeFileSync(join(cwd, name), version("start", 40));
  for (let n = 0; n < 60; n++) writeFileSync(join(cwd, `other${n}.ts`), version("start", 40));
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "start");
  git(cwd, "checkout", "-q", "-b", "work");
  for (let n = 0; n < 60; n++) writeFileSync(join(cwd, `other${n}.ts`), version("changed", 40));

  let serial = 0;
  const save = () => {
    const name = FILES[serial % FILES.length]!;
    writeFileSync(join(cwd, name), version(`v${serial}`, name === "grows.ts" && serial % 8 === 3 ? 20_000 : 40));
    serial++;
  };
  FILES.forEach(save);
  const session = await startReview(resolve(build), cwd);
  const count = { diffs: 0, failed: 0, torn: 0, opened: 0, refused: 0, mixed: 0, checks: 0, missed: 0, fresh: 0 };
  const errors = new Map<string, number>();
  let saving = true;
  let paused = once;
  const writer = (async () => {
    while (saving) {
      if (!paused) save();
      await Bun.sleep(5 + (serial * 37) % 90);
    }
  })();
  const load = async (diffType: string, hideWhitespace: boolean): Promise<Diff> =>
    (await fetch(new URL("/api/diff/switch", session.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diffType, base: "main", hideWhitespace }) })).json() as Promise<Diff>;
  const shown = (patch: string, name: string): string[] | null => {
    const section = patch.split(/^(?=diff --git )/m).find((part) => part.startsWith(`diff --git a/${name} `));
    return section ? section.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1)) : null;
  };
  try {
    const end = performance.now() + seconds * 1000;
    for (let round = 0; performance.now() < end; round++) {
      const [view, hideWhitespace] = [VIEWS[round % VIEWS.length]!, round % 4 === 3];
      const saved = once ? Bun.sleep(((round * 0.618034) % 1) * 600).then(save) : undefined;
      const diff = await load(view, hideWhitespace);
      count.diffs++;
      if (diff.error || !diff.rawPatch) {
        count.failed++;
        const reason = String(diff.error).replace(/^.* failed: /s, "").replace(/\bv?\d+\b/g, "N").slice(0, 160);
        errors.set(reason, (errors.get(reason) ?? 0) + 1);
        continue;
      }
      for (const name of FILES) if (new Set(shown(diff.rawPatch, name)?.map((line) => line.split(" ")[0])).size > 1) count.torn++;
      const name = FILES[round % FILES.length]!;
      const lines = shown(diff.rawPatch, name);
      if (lines?.length) {
        const response = await fetch(new URL(`/api/file-content?${new URLSearchParams({ path: name, base: "main", snapshot: diff.snapshotId })}`, session.url));
        const body = await response.json() as { newContent: string | null };
        count.opened++;
        if (response.status === 409) count.refused++;
        else if (body.newContent !== lines.map((line) => `${line}\n`).join("")) count.mixed++;
      }
      if (once) {
        await saved;
        await Bun.sleep(120);
        const { fresh } = await (await fetch(new URL(`/api/diff/fresh?snapshot=${encodeURIComponent(diff.snapshotId)}`, session.url))).json() as { fresh: boolean };
        const now = await load(view, hideWhitespace);
        count.checks++;
        if (fresh) count.fresh++;
        if (fresh && now.rawPatch !== diff.rawPatch) count.missed++;
      } else if (round % 3 === 0) {
        const last = await load(view, hideWhitespace);
        paused = true;
        await Bun.sleep(120); // the server notes what the diff was taken from just after it answers
        const { fresh } = await (await fetch(new URL(`/api/diff/fresh?snapshot=${encodeURIComponent(last.snapshotId)}`, session.url))).json() as { fresh: boolean };
        const now = await load(view, hideWhitespace);
        paused = false;
        count.checks++;
        if (fresh) count.fresh++;
        if (fresh && now.rawPatch !== last.rawPatch) count.missed++;
      }
    }
  } finally {
    saving = false;
    await writer;
    await session.stop();
  }
  return { ...count, saves: serial, errors: Object.fromEntries(errors) };
}

const world = scratch("while-editing");
try {
  const results = await Promise.all(builds.map((build, index) => review(build!, join(world.dir, String(index)))));
  results.forEach((result, index) => console.log(`${index ? "next" : "base"}: ${JSON.stringify(result)}`));
} finally {
  world.remove();
}

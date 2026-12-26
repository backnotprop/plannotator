/**
 * A review that is not alone, on two builds:
 *
 *   bun scripts/review-perf/crowded.ts --base <build> --next <build> [--seconds 25]
 *
 * First an agent stages files as fast as it can while diffs load: `locked`
 * counts its Git commands that failed on index.lock because of the review.
 * `alone` is the same agent with no review open. Then several tabs change the
 * diff at the same moment: the server must end on one of the diffs asked for,
 * whole, and a tab holding an older one must be told so.
 */
import { utimesSync } from "node:fs";
import { join, resolve } from "node:path";
import { flag } from "./checkouts";
import { git, replayedChange, scratch, startReview } from "./world";

const builds = [flag("base"), flag("next")];
if (builds.some((build) => !build)) throw new Error("Needs --base <build> --next <build>");
const seconds = Number(flag("seconds") ?? 25);

interface Diff { rawPatch?: string; snapshotId?: string; diffType?: string; hideWhitespace?: boolean }
const VIEWS = ["since-base", "uncommitted", "unstaged", "staged", "last-commit"];

async function crowd(build: string, dir: string) {
  const cwd = replayedChange(dir, "medium");
  const files = git(cwd, "diff", "--name-only", "--diff-filter=M", "HEAD").trim().split("\n").slice(0, 40);
  let turn = 0;
  const agent = async (until: () => boolean) => {
    const count = { commands: 0, locked: 0, other: 0 };
    while (!until()) {
      const path = files[turn++ % files.length]!;
      for (const file of files) utimesSync(join(cwd, file), new Date(), new Date()); // so that Git wants to refresh its index
      const child = Bun.spawn(["git", ...(turn % 2 ? ["add", "--", path] : ["reset", "-q", "--", path])], { cwd, stderr: "pipe", stdout: "ignore" });
      const stderr = await new Response(child.stderr).text();
      count.commands++;
      if (await child.exited) stderr.includes("index.lock") ? count.locked++ : count.other++;
    }
    return count;
  };
  let end = performance.now() + 4_000;
  const alone = await agent(() => performance.now() > end);

  const session = await startReview(resolve(build), cwd);
  const ask = async (path: string, body?: unknown) => {
    const response = await fetch(new URL(path, session.url), body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
    return { status: response.status, body: await response.json() as Diff & { error?: string; fresh?: boolean } };
  };
  try {
    end = performance.now() + seconds * 1000;
    const loading = { diffs: 0, failed: 0 };
    const staging = agent(() => performance.now() > end);
    while (performance.now() < end) {
      const { status, body } = await ask("/api/diff/switch", { diffType: VIEWS[loading.diffs % 3], base: "main" });
      loading.diffs++;
      if (status !== 200 || body.error) loading.failed++;
    }
    const during = await staging;

    const truth = new Map<string, string>();
    for (const diffType of VIEWS) truth.set(diffType, (await ask("/api/diff/switch", { diffType, base: "main" })).body.rawPatch!);
    const tabs = { rounds: 0, answers: {} as Record<string, number>, wrongPatch: 0, wrongEnd: 0, oldTabServed: 0 };
    for (; tabs.rounds < 12; tabs.rounds++) {
      const asked = VIEWS.map((_, index) => VIEWS[(index + tabs.rounds) % VIEWS.length]!).slice(0, 4);
      const answers = await Promise.all(asked.map(async (diffType, index) => {
        await Bun.sleep(index * (tabs.rounds % 4) * 15);
        return { diffType, ...await ask("/api/diff/switch", { diffType, base: "main" }) };
      }));
      for (const { diffType, status, body } of answers) {
        tabs.answers[status] = (tabs.answers[status] ?? 0) + 1;
        if (status === 200 && body.rawPatch !== undefined && body.rawPatch !== truth.get(diffType)) tabs.wrongPatch++;
      }
      const { body: current } = await ask("/api/diff");
      if (current.rawPatch !== truth.get(current.diffType!) || !asked.includes(current.diffType!)) tabs.wrongEnd++;
      for (const { body } of answers) {
        if (!body.snapshotId || body.snapshotId === current.snapshotId) continue;
        const { status } = await ask(`/api/file-content?${new URLSearchParams({ path: files[0]!, base: "main", snapshot: body.snapshotId })}`);
        if (status !== 409) tabs.oldTabServed++;
      }
    }
    return { alone, during, loading, tabs };
  } finally {
    await session.stop();
  }
}

const world = scratch("crowded");
try {
  const results = await Promise.all(builds.map((build, index) => {
    const dir = join(world.dir, String(index));
    return crowd(build!, dir);
  }));
  results.forEach((result, index) => console.log(`${index ? "next" : "base"}: ${JSON.stringify(result)}`));
} finally {
  world.remove();
}

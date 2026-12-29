import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getFileBytesForDiff, type ReviewGitRuntime } from "@plannotator/shared/review-core";
import { runtime } from "./git";

const repo = mkdtempSync(join(tmpdir(), "review-image-reads-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));
const git = async (...args: string[]) => {
  const run = await runtime.runGit(["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
  if (run.exitCode !== 0) throw new Error(run.stderr);
};
const pictures = Array.from({ length: 24 }, (_, i) => `shot-${i}.png`);
const draw = (look: string) => pictures.forEach((name) => writeFileSync(join(repo, name), `${look} ${name}`));

test("the pictures of one diff ask for the merge base once, and a read after them sees a moved base", async () => {
  await git("init", "-q", "-b", "main");
  draw("old");
  await git("add", "-A");
  await git("commit", "-qm", "old look");
  await git("checkout", "-qb", "feature");
  draw("new");
  await git("commit", "-qam", "new look");

  const asked: string[] = [];
  const counting: ReviewGitRuntime = {
    ...runtime,
    runGit: (args, options) => {
      asked.push(args[0]);
      return runtime.runGit(args, options);
    },
  };
  const read = async (name: string, side: "old" | "new") => {
    const result = await getFileBytesForDiff(counting, "since-base", "main", name, undefined, side, 1_000_000, repo);
    return result.kind === "ok" ? new TextDecoder().decode(result.bytes) : result.kind;
  };

  const shown = await Promise.all(pictures.map((name) => Promise.all([read(name, "old"), read(name, "new")])));
  expect(shown).toEqual(pictures.map((name) => [`old ${name}`, `new ${name}`]));
  expect(asked.filter((command) => command === "merge-base")).toHaveLength(1);

  await git("branch", "-f", "main", "feature");
  expect(await read("shot-0.png", "old")).toBe("new shot-0.png");
});

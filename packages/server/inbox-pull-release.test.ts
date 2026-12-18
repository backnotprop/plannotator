import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { InboxThreadPullWire } from "@plannotator/core/inbox-types";
import { goalReleaseOf, goalReleases } from "./inbox-pull-release";

test("first stable tag, next release, and missing merge come from local history", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "goal-releases-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  git("init", "-q", "-b", "main");
  git("commit", "-qm", "Start", "--allow-empty");
  for (const number of [1, 2]) {
    git("checkout", "-qb", "work" + number);
    git("commit", "-qm", "Work", "--allow-empty");
    git("checkout", "-q", "main");
    git("merge", "--no-ff", "-qm", `Merge pull request #${number} from example/work`, "work" + number);
    if (number === 1) {
      git("tag", "v1.1.0-beta");
      git("tag", "v1.9.0");
      git("tag", "v1.10.0");
    }
  }
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const pulls = [1, 2, 3].map(number => ({ state: "merged", number, repo: "backnotprop/plannotator", host: "github.com" } as InboxThreadPullWire));
  await goalReleases(cwd, pulls);
  expect(pulls.map(p => p.release)).toEqual(["v1.9.0", "next", undefined]);
  // Out of time, what is left is unknown, never guessed.
  const late = [1, 2].map(number => ({ state: "merged", number, repo: "backnotprop/plannotator", host: "github.com" } as InboxThreadPullWire));
  await goalReleases(cwd, late, 0);
  expect(late.map(p => p.release)).toEqual([undefined, undefined]);
  // A goal's read: the release, or when the merge in no release yet was made; null when the checkout cannot say.
  const merged = Number(git("log", "-1", "--format=%ct").toString().trim()) * 1000;
  expect(await goalReleaseOf(cwd, 1)).toEqual({ release: "v1.9.0" });
  expect(await goalReleaseOf(cwd, 2)).toEqual({ since: merged });
  expect(await goalReleaseOf(cwd, 3)).toBeNull();
  expect(await goalReleaseOf(join(cwd, "not-a-checkout"), 1)).toBeNull();
});

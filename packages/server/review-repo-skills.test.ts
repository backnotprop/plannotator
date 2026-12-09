/**
 * Repository skills in the "Add a review" picker, through both review servers
 * (Bun and Pi): a local review lists, enables and launches the skills in the
 * working tree it reviews; a pull request lists none of the checkout's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PRMetadata } from "@plannotator/shared/pr-types";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { createFakePRRuntime } from "../../tests/helpers/fake-pr-runtime";
import { startReviewServer as startBunReviewServer } from "./review";
import { setPRCommandRuntimeForTests as setBunPRRuntime } from "./pr";
import { startReviewServer as startPiReviewServer } from "../../apps/pi-extension/server/serverReview";
import { setPRCommandRuntimeForTests as setPiPRRuntime } from "../../apps/pi-extension/server/pr";
import { getVcsContext } from "./vcs";

const ENV_KEYS = [
  "HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR",
  "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_BROWSER", "PLANNOTATOR_REMOTE", "PLANNOTATOR_PORT", "PLANNOTATOR_AI",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const tempDirs: string[] = [];
const stops: (() => void)[] = [];

const TEAM_REVIEW_BODY = "# Team review\n\nour rules";
const PATCH = "diff --git a/README.md b/README.md\n@@ -1 +1 @@\n-# repo\n+# changed\n";

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  setBunPRRuntime(null);
  setPiPRRuntime(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout;
}

function writeSkill(folder: string, name: string, body: string): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, "SKILL.md"), `---\nname: ${name}\n---\n${body}`);
}

/** A repository whose working tree holds `.agents/skills/pr-review` and a `src/` subfolder. */
function repoWithTeamSkill(): string {
  const repo = tempDir("plannotator-repo-skills-");
  git(repo, ["init", "-q"]);
  git(repo, ["branch", "-M", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "README.md"), "# repo\n");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "index.ts"), "export {};\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "initial"]);
  writeSkill(join(repo, ".agents", "skills"), "pr-review", TEAM_REVIEW_BODY);
  return repo;
}

async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return typeof address === "object" && address ? address.port : 0;
}

interface CatalogEntry { name: string; root: string; origin: string; enabled: boolean }

async function skillsListed(url: string): Promise<CatalogEntry[]> {
  const { skills } = (await (await fetch(`${url}/api/agents/skills`)).json()) as { skills: CatalogEntry[] };
  return skills;
}

for (const [runtime, start, setRuntime] of [
  ["Bun", startBunReviewServer, setBunPRRuntime],
  ["Pi", startPiReviewServer, setPiPRRuntime],
] as const) {
  describe(`repository skills in the add-a-review picker (${runtime})`, () => {
    async function environment(): Promise<void> {
      const home = tempDir("plannotator-repo-skills-home-");
      process.env.HOME = home;
      process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
      process.env.CODEX_HOME = join(home, ".codex");
      process.env.XDG_CONFIG_HOME = join(home, ".config");
      process.env.OPENCODE_CONFIG_DIR = join(home, ".config", "opencode");
      process.env.PLANNOTATOR_DATA_DIR = tempDir("plannotator-repo-skills-data-");
      process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
      process.env.PLANNOTATOR_REMOTE = "0";
      delete process.env.PLANNOTATOR_AI;
      if (runtime === "Pi") process.env.PLANNOTATOR_PORT = String(await reservePort());
      else delete process.env.PLANNOTATOR_PORT;
    }

    test("a local review started in a subfolder lists the repository's skill, enables it, and offers it as a review", async () => {
      await environment();
      const repo = repoWithTeamSkill();
      const server = await start({
        rawPatch: PATCH, gitRef: "HEAD", htmlContent: "<html></html>", diffType: "uncommitted",
        gitContext: await getVcsContext(join(repo, "src"), "git"), gitRemoteCheck: false,
      });
      stops.push(() => server.stop());

      expect(await skillsListed(server.url)).toContainEqual({
        name: "pr-review", root: "universal", origin: "repo", sourcePath: expect.stringContaining("pr-review"), enabled: false,
      });
      const enabled = await fetch(`${server.url}/api/agents/review-skills`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "pr-review" }),
      });
      expect(await enabled.json()).toEqual({ enabled: ["pr-review"] });
      const { profiles } = (await (await fetch(`${server.url}/api/agents/review-profiles`)).json()) as { profiles: { id: string }[] };
      expect(profiles.map((p) => p.id)).toContain("skill:pr-review");
    }, 30_000);

    test("switching to another worktree lists that worktree's skills instead", async () => {
      await environment();
      const repo = repoWithTeamSkill();
      const worktree = join(tempDir("plannotator-repo-skills-worktree-"), "feature");
      git(repo, ["worktree", "add", "-qb", "feature", worktree]);
      writeSkill(join(worktree, ".claude", "skills"), "feature-review", "# Feature review");
      const server = await start({
        rawPatch: PATCH, gitRef: "HEAD", htmlContent: "<html></html>", diffType: "uncommitted",
        gitContext: await getVcsContext(repo, "git"), gitRemoteCheck: false,
      });
      stops.push(() => server.stop());

      const switched = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diffType: `worktree:${worktree}:uncommitted` }),
      });
      expect(switched.status).toBe(200);
      expect((await skillsListed(server.url)).map(({ name, origin }) => ({ name, origin }))).toEqual([
        { name: "feature-review", origin: "repo" },
      ]);
    }, 30_000);

    async function enable(url: string, name: string): Promise<Response> {
      return fetch(`${url}/api/agents/review-skills`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
    }

    async function localReview(cwd: string) {
      if (runtime === "Pi") process.env.PLANNOTATOR_PORT = String(await reservePort());
      const server = await start({
        rawPatch: PATCH, gitRef: "HEAD", htmlContent: "<html></html>", diffType: "uncommitted",
        gitContext: await getVcsContext(cwd, "git"), gitRemoteCheck: false,
      });
      stops.push(() => server.stop());
      return server;
    }

    test("a repository skill enabled in one repository stays off in another that has one of the same name", async () => {
      await environment();
      const first = await localReview(repoWithTeamSkill());
      expect((await enable(first.url, "pr-review")).status).toBe(200);

      const second = await localReview(repoWithTeamSkill());
      expect((await skillsListed(second.url)).find((s) => s.name === "pr-review")?.enabled).toBe(false);
      const { profiles } = (await (await fetch(`${second.url}/api/agents/review-profiles`)).json()) as { profiles: { id: string }[] };
      expect(profiles.map((p) => p.id)).not.toContain("skill:pr-review");
    }, 30_000);

    test("a repository skill enabled in the main checkout stays on in the same clone's other worktrees", async () => {
      await environment();
      const repo = repoWithTeamSkill();
      const worktree = join(tempDir("plannotator-repo-skills-worktree-"), "feature");
      git(repo, ["worktree", "add", "-qb", "feature", worktree]);
      writeSkill(join(worktree, ".agents", "skills"), "pr-review", "# Feature branch review");
      const server = await localReview(repo);
      expect((await enable(server.url, "pr-review")).status).toBe(200);

      const switched = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diffType: `worktree:${worktree}:uncommitted` }),
      });
      expect(switched.status).toBe(200);
      expect(await skillsListed(server.url)).toContainEqual(expect.objectContaining({
        name: "pr-review", origin: "repo", sourcePath: expect.stringContaining("feature"), enabled: true,
      }));
    }, 30_000);

    test("a personal skill enabled once stays on in every repository, unless a repository skill of its name hides it", async () => {
      await environment();
      writeSkill(join(process.env.HOME!, ".agents", "skills"), "pr-review", "# Mine");
      writeSkill(join(process.env.HOME!, ".agents", "skills"), "my-review", "# Mine");
      const plain = tempDir("plannotator-repo-skills-plain-");
      git(plain, ["init", "-q"]);
      const first = await localReview(plain);
      expect((await enable(first.url, "pr-review")).status).toBe(200);
      expect((await enable(first.url, "my-review")).status).toBe(200);

      const second = await localReview(repoWithTeamSkill());
      const listed = await skillsListed(second.url);
      expect(listed.find((s) => s.name === "my-review")?.enabled).toBe(true);
      expect(listed.find((s) => s.name === "pr-review")).toEqual(expect.objectContaining({ origin: "repo", enabled: false }));
    }, 30_000);

    test("a pull request lists none of the skills in its checkout", async () => {
      await environment();
      const repo = repoWithTeamSkill();
      setRuntime(createFakePRRuntime().runtime);
      const head = git(repo, ["rev-parse", "HEAD"]).trim();
      const prMetadata: PRMetadata = {
        platform: "github", host: "github.invalid", owner: "acme", repo: "widgets", number: 7,
        title: "Change the reviewer", author: "someone", baseBranch: "main", headBranch: "feature",
        baseSha: head, headSha: head, mergeBaseSha: head, url: "https://github.invalid/acme/widgets/pull/7",
      };
      const server = await start({
        rawPatch: PATCH, gitRef: "PR #7", htmlContent: "<html></html>", prMetadata,
        gitContext: await getVcsContext(repo, "git"), agentCwd: repo, gitRemoteCheck: false,
      });
      stops.push(() => server.stop());

      expect((await skillsListed(server.url)).map((s) => s.name)).not.toContain("pr-review");
      const enabled = await fetch(`${server.url}/api/agents/review-skills`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "pr-review" }),
      });
      expect(enabled.status).toBe(400);
    }, 30_000);
  });
}

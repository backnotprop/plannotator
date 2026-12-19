/**
 * Repository skills in the "Add a review" picker, through both review servers
 * (Bun and Pi): a local review lists, enables and launches the skills in the
 * working tree it reviews; a pull request lists none of the checkout's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const ENV_KEYS = [
  "HOME", "PATH", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR",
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

interface CatalogEntry { id: string; name: string; root: string; origin: string; from: string; enabled: boolean }
interface ProfileEntry { id: string; label: string; source: string; from?: string }

async function enable(url: string, id: string): Promise<Response> {
  return fetch(`${url}/api/agents/review-skills`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
  });
}

async function profilesOffered(url: string): Promise<ProfileEntry[]> {
  const { profiles } = (await (await fetch(`${url}/api/agents/review-profiles`)).json()) as { profiles: ProfileEntry[] };
  return profiles;
}

/** Puts a `claude` first on PATH that keeps the prompt it is given on stdin; returns the file it writes. */
function fakeClaudeKeepingItsPrompt(): string {
  const bin = tempDir("plannotator-repo-skills-bin-");
  const prompt = join(bin, "prompt.txt");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncat > "${prompt}.tmp" && mv "${prompt}.tmp" "${prompt}"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  return prompt;
}

async function promptWritten(file: string): Promise<string> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(50)) {
    if (existsSync(file)) return readFileSync(file, "utf-8");
  }
  throw new Error(`the review agent was never started: ${file} was not written`);
}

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
        id: "repo-skill:pr-review", name: "pr-review", root: "universal", origin: "repo", from: "repo",
        sourcePath: expect.stringContaining("pr-review"), enabled: false,
      });
      const enabled = await enable(server.url, "repo-skill:pr-review");
      expect(await enabled.json()).toEqual({ enabled: ["repo-skill:pr-review"] });
      expect(await profilesOffered(server.url)).toContainEqual({
        id: "repo-skill:pr-review", label: "pr-review", source: "repo", from: "repo", sourcePath: expect.stringContaining("pr-review"),
      });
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
      expect((await enable(first.url, "repo-skill:pr-review")).status).toBe(200);

      const second = await localReview(repoWithTeamSkill());
      expect((await skillsListed(second.url)).find((s) => s.name === "pr-review")?.enabled).toBe(false);
      expect((await profilesOffered(second.url)).map((p) => p.id)).not.toContain("repo-skill:pr-review");
    }, 30_000);

    test("a repository skill enabled in the main checkout stays on in the same clone's other worktrees", async () => {
      await environment();
      const repo = repoWithTeamSkill();
      const worktree = join(tempDir("plannotator-repo-skills-worktree-"), "feature");
      git(repo, ["worktree", "add", "-qb", "feature", worktree]);
      writeSkill(join(worktree, ".agents", "skills"), "pr-review", "# Feature branch review");
      const server = await localReview(repo);
      expect((await enable(server.url, "repo-skill:pr-review")).status).toBe(200);

      const switched = await fetch(`${server.url}/api/diff/switch`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diffType: `worktree:${worktree}:uncommitted` }),
      });
      expect(switched.status).toBe(200);
      expect(await skillsListed(server.url)).toContainEqual(expect.objectContaining({
        name: "pr-review", origin: "repo", sourcePath: expect.stringContaining("feature"), enabled: true,
      }));
    }, 30_000);

    test("a personal skill enabled once stays on in every repository, beside a repository skill of the same name", async () => {
      await environment();
      writeSkill(join(process.env.HOME!, ".agents", "skills"), "pr-review", "# Mine");
      const plain = tempDir("plannotator-repo-skills-plain-");
      git(plain, ["init", "-q"]);
      const first = await localReview(plain);
      expect((await enable(first.url, "skill:pr-review")).status).toBe(200);

      const second = await localReview(repoWithTeamSkill());
      expect((await skillsListed(second.url)).map(({ id, origin, enabled }) => ({ id, origin, enabled }))).toEqual([
        { id: "repo-skill:pr-review", origin: "repo", enabled: false },
        { id: "skill:pr-review", origin: "personal", enabled: true },
      ]);
    }, 30_000);

    test("a repository skill and the person's own of the same name are both listed, enabled one by one, and offered apart, each tagged with where it comes from", async () => {
      await environment();
      writeSkill(join(process.env.CLAUDE_CONFIG_DIR!, "skills"), "pr-review", "# Mine");
      const server = await localReview(repoWithTeamSkill());

      expect((await skillsListed(server.url)).map(({ id, origin, from, enabled }) => ({ id, origin, from, enabled }))).toEqual([
        { id: "repo-skill:pr-review", origin: "repo", from: "repo", enabled: false },
        { id: "skill:pr-review", origin: "personal", from: "claude", enabled: false },
      ]);
      expect(await (await enable(server.url, "repo-skill:pr-review")).json()).toEqual({ enabled: ["repo-skill:pr-review"] });
      expect((await skillsListed(server.url)).map(({ id, enabled }) => ({ id, enabled }))).toEqual([
        { id: "repo-skill:pr-review", enabled: true },
        { id: "skill:pr-review", enabled: false },
      ]);
      expect(await (await enable(server.url, "skill:pr-review")).json()).toEqual({ enabled: ["repo-skill:pr-review", "skill:pr-review"] });
      expect((await profilesOffered(server.url)).map(({ id, label, source, from }) => ({ id, label, source, from }))).toEqual([
        { id: "builtin:default", label: expect.any(String), source: "builtin", from: undefined },
        { id: "repo-skill:pr-review", label: "pr-review", source: "repo", from: "repo" },
        { id: "skill:pr-review", label: "pr-review", source: "user", from: "claude" },
      ]);
    }, 30_000);

    test("enabling with anything but a skill id from the picker is refused", async () => {
      await environment();
      const server = await localReview(repoWithTeamSkill());
      for (const body of [{ name: "pr-review" }, { id: "pr-review" }, { id: "builtin:default" }]) {
        const refused = await fetch(`${server.url}/api/agents/review-skills`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        expect(refused.status).toBe(400);
      }
      expect((await skillsListed(server.url)).every((s) => !s.enabled)).toBe(true);
    }, 30_000);

    test("a review launched with a repository skill gets the skill as its prompt and only the change's context", async () => {
      await environment();
      const prompt = fakeClaudeKeepingItsPrompt();
      const server = await localReview(repoWithTeamSkill());
      expect((await enable(server.url, "repo-skill:pr-review")).status).toBe(200);

      const launched = await fetch(`${server.url}/api/agents/jobs`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "claude", reviewProfileId: "repo-skill:pr-review" }),
      });
      expect(launched.status).toBe(201);
      const sent = await promptWritten(prompt);
      expect(sent).toStartWith(TEAM_REVIEW_BODY);
      expect(sent).not.toContain("Provide prioritized, actionable findings.");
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
      expect((await enable(server.url, "repo-skill:pr-review")).status).toBe(400);
    }, 30_000);
  });
}

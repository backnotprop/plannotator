/**
 * New message's sessions read says which linked worktree a session works in (`worktree`, the worktree's folder name),
 * so To's list can tell apart two sessions that read the same (one name, one agent, one project): the Inbox files a
 * linked worktree's session under its main repository, so their project root alone is the same. What this catches:
 * the field missing, the same for two worktrees, set for a session in the main checkout (or a subfolder of it), or
 * carrying a path rather than the folder's name.
 *
 * Real git repositories in a temp folder, the Inbox's own project-root cache, the live sessions and the compose route
 * in process; no Inbox is started. The user's git config is kept out (set and restored per test).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxComposeProject } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxCompose } from "./inbox-compose";
import { createInboxProjectRoots } from "./inbox-project-root";
import { createInboxLiveSessions } from "./inbox-sessions";

const scratch: string[] = [];
const ENV_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", "-c", "init.defaultBranch=main", ...args], { cwd, env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
}

test("two sessions in two linked worktrees of one repository carry each worktree's name; one in the main checkout carries none", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-compose-worktree-")));
  scratch.push(root);
  const harbor = join(root, "harbor");
  mkdirSync(join(harbor, "src"), { recursive: true });
  git(root, "init", "-q", harbor);
  writeFileSync(join(harbor, "README.md"), "harbor\n");
  git(harbor, "add", ".");
  git(harbor, "commit", "-qm", "init");
  // One worktree beside the repository, one inside it (as Claude Code makes them).
  const fixA = join(root, "harbor-trees", "fix-a");
  const fixB = join(harbor, ".claude", "worktrees", "fix-b");
  git(harbor, "worktree", "add", "-q", fixA, "-b", "fix-a");
  git(harbor, "worktree", "add", "-q", fixB, "-b", "fix-b");
  mkdirSync(join(fixB, "src"));

  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const store = InboxStore.open(dataDir);
  const roots = createInboxProjectRoots({ home: null });
  const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: (path) => roots.resolveNamed(path) });
  const poll = async (session: string, path: string) => (await live.pollStarted(session, "claude-code", { project_path: path, label: "Crane telemetry" }))();
  await poll("ses_a", fixA);
  await poll("ses_b", join(fixB, "src"));
  await poll("ses_main", harbor);
  await poll("ses_sub", join(harbor, "src"));

  const compose = createInboxCompose({
    store,
    serverSession: "srv",
    live,
    resolveProject: async () => {
      throw new Error("never reached");
    },
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  const url = new URL("http://127.0.0.1:4000/api/inbox/sessions");
  const res = await compose.route(new Request(url, { headers: { host: "127.0.0.1:4000" } }), url, true, null);
  const body = (await res!.json()) as { projects: InboxComposeProject[] };
  // One project (the main repository), four sessions; only the two in linked worktrees say which.
  expect(body.projects.map((group) => group.project.root)).toEqual([harbor]);
  const worktrees = Object.fromEntries(body.projects[0]!.sessions.map((s) => [s.session, s.worktree ?? null]));
  expect(worktrees).toEqual({ ses_a: "fix-a", ses_b: "fix-b", ses_main: null, ses_sub: null });
  // Skill discovery is allowed to use the actual checkout, even when the poll was from a subfolder.
  expect(compose.rootForRecipient("ses_a", "claude-code")).toBe(fixA);
  expect(compose.rootForRecipient("ses_b", "claude-code")).toBe(fixB);
  expect(compose.rootForRecipient("ses_sub", "claude-code")).toBe(harbor);

  // A session that moves from its worktree to the main checkout says none from its next poll.
  await poll("ses_a", harbor);
  expect(live.allLive().find((s) => s.session === "ses_a")?.worktree).toBeUndefined();
  expect(compose.rootForRecipient("ses_a", "claude-code")).toBe(harbor);
});

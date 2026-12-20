import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanClaudeSession, cleanCodexSession, packWork, repackScript, sessionTail, takeWork, unpackScript } from "./inbox-cloud-pack";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pn-pack-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const who = { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t.invalid" };
const sh = (cwd: string, script: string) => {
  const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { ...process.env, ...who, HOME: cwd } });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trimEnd();
};
const lines = (text: string) => text.trim().split("\n").map((l) => JSON.parse(l));

describe("clean session files", () => {
  test("Claude Code: the account's lines and fields go, the chain stays whole, the folder moves", () => {
    const text = [
      { type: "session-owner", accountUuid: "acct", organizationUuid: "org", sessionId: "s" },
      { type: "user", uuid: "u1", parentUuid: null, cwd: "/Users/me/app", message: { role: "user", content: "hi" }, userType: "external" },
      { type: "attachment", uuid: "a1", parentUuid: "u1" },
      { type: "api-request", account: "acct", sessionId: "s" },
      { type: "assistant", uuid: "r1", parentUuid: "a1", cwd: "/Users/me/app/web", requestId: "req", message: { role: "assistant", content: [{ type: "thinking", thinking: "x", signature: "sig" }, { type: "text", text: "hello" }] } },
    ].map((l) => JSON.stringify(l)).join("\n");
    const clean = cleanClaudeSession(text, "/Users/me/app", "/home/user/app");
    expect(clean.lines).toBe(2);
    expect(clean.text).not.toContain("acct");
    expect(clean.text).not.toContain("sig");
    const [user, reply] = lines(clean.text);
    expect(user.cwd).toBe("/home/user/app");
    expect(user.userType).toBeUndefined();
    expect(reply.parentUuid).toBe("u1");
    expect(reply.cwd).toBe("/home/user/app/web");
    expect(reply.message.content).toEqual([{ type: "text", text: "hello" }]);
  });

  test("Codex: no creator ids, no encrypted reasoning, no events", () => {
    const text = [
      { type: "session_meta", payload: { id: "t", cwd: "/Users/me/app", creator_account_id: "acct", creator_user_id: "user", cli_version: "1" } },
      { type: "turn_context", payload: { cwd: "/Users/me/app", model: "m", cyber_access_program: "x" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [], internal_chat_message_metadata_passthrough: { a: 1 } } },
      { type: "response_item", payload: { type: "reasoning", encrypted_content: "secret" } },
      { type: "event_msg", payload: { type: "token_count", rate_limits: {} } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [] } },
    ].map((l) => JSON.stringify(l)).join("\n");
    const clean = cleanCodexSession(text, "/Users/me/app", "/home/user/app");
    expect(clean.lines).toBe(4);
    expect(clean.text).not.toMatch(/acct|"user"\s*:\s*"user"|secret|cyber|internal_chat|token_count/);
    expect(lines(clean.text)[0].payload).toEqual({ id: "t", cwd: "/home/user/app", cli_version: "1" });
  });

  test("brought back: only what the other computer added, cleaned, in this computer's folder", () => {
    const sent = cleanClaudeSession(JSON.stringify({ type: "user", uuid: "u1", cwd: "/Users/me/app", message: {} }), "/Users/me/app", "/home/user/app");
    const there = sent.text + [{ type: "session-owner", accountUuid: "other" }, { type: "assistant", uuid: "r2", parentUuid: "u1", cwd: "/home/user/app", message: {} }].map((l) => JSON.stringify(l)).join("\n");
    const tail = lines(sessionTail("claude-code", there, sent.lines, "/home/user/app", "/Users/me/app"));
    expect(tail).toEqual([{ type: "assistant", uuid: "r2", parentUuid: "u1", cwd: "/Users/me/app", message: {} }]);
  });
});

describe("the work, there and back", () => {
  const repo = () => {
    const dir = temp();
    sh(dir, "git init -q -b feat && echo one > a.txt && echo ignored.log > .gitignore && git add -A && git commit -qm one && echo two > b.txt && git add b.txt && git commit -qm two");
    sh(dir, "echo changed > a.txt && echo new > c.txt && echo noise > ignored.log && git add a.txt");
    return dir;
  };

  test("goes with its branch and uncommitted files, leaves this worktree as it was, and comes back with new commits", async () => {
    const here = repo();
    const statusBefore = sh(here, "git status --porcelain");
    const bundle = join(temp(), "work.bundle");
    const packed = await packWork(here, bundle);
    expect(packed).toMatchObject({ branch: "feat", uncommitted: 2 });
    expect(sh(here, "git status --porcelain")).toBe(statusBefore);
    expect(sh(here, "git for-each-ref refs/handoff")).toBe("");

    const there = temp();
    const session = join(there, "session.jsonl");
    writeFileSync(session, "{}\n");
    writeFileSync(join(there, "work.bundle"), readFileSync(bundle));
    const sessionPath = join(there, ".claude/projects/x/s.jsonl");
    sh(there, unpackScript({ bundle: join(there, "work.bundle"), dir: join(there, "app"), branch: "feat", session, sessionPath }));
    const app = join(there, "app");
    expect(readFileSync(join(app, "a.txt"), "utf8")).toBe("changed\n");
    expect(readFileSync(join(app, "c.txt"), "utf8")).toBe("new\n");
    expect(existsSync(join(app, "ignored.log"))).toBe(false);
    expect(sh(app, "git status --porcelain")).toBe(" M a.txt\n?? c.txt");
    expect(existsSync(sessionPath)).toBe(true);

    sh(app, "git add -A && git commit -qm three && echo later > d.txt");
    sh(there, repackScript({ bundle: join(there, "back.bundle"), dir: app, branch: "feat" }));
    const taken = await takeWork(here, join(there, "back.bundle"), packed);
    expect(taken).toEqual({ commits: 1, uncommitted: 1, aside: null });
    expect(sh(here, "git log --format=%s -1")).toBe("three");
    expect(sh(here, "git status --porcelain")).toBe("?? d.txt");
    expect(readFileSync(join(here, "ignored.log"), "utf8")).toBe("noise\n");
    expect(sh(here, "git for-each-ref refs/handoff")).toBe("");
  });

  test("lands beside the branch when this computer's copy changed meanwhile", async () => {
    const here = repo();
    const bundle = join(temp(), "work.bundle");
    const packed = await packWork(here, bundle);
    sh(here, "echo mine > a.txt");
    const taken = await takeWork(here, bundle, packed);
    expect(taken.aside).toBe("feat-back");
    expect(sh(here, "git show feat-back:c.txt")).toBe("new");
    expect(sh(here, "git rev-parse --abbrev-ref HEAD")).toBe("feat");
    expect(readFileSync(join(here, "a.txt"), "utf8")).toBe("mine\n");
  });
});

/**
 * ZCode end to end: the real CLI as a process, the way ZCode runs it.
 *
 * - Plan review: PermissionRequest on ExitPlanMode. The origin comes from
 *   `--origin zcode` (the plugin's hooks and commands pass it because the app
 *   is a GUI process) or from ZCODE_SESSION_ID / ZCODE_PROJECT_DIR. Approve
 *   carries the reviewed plan in updatedInput; deny carries the feedback and
 *   the ZCode tool name.
 * - Claude Code's ExitPlanMode payload keeps its own answer.
 * - `zcode-stop-cache` stores the Stop reply and `last` reads it back.
 *
 * Scratch data dir and temp ZCode home; never a browser, never the Inbox.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";

const entry = resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
const procs: { kill(): void }[] = [];
let stubs: string[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});
afterAll(() => {
  for (const proc of procs) proc.kill();
  removeStubbedHtml(stubs);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const AGENT_MARKERS = [
  "PLANNOTATOR_ORIGIN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "PLANNOTATOR_SESSION_TAG",
  "CLAUDE_PROJECT_DIR", "CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "PI_SESSION_ID", "CURSOR_AGENT",
  "PLANNOTATOR_CWD", "CODEX_THREAD_ID", "COPILOT_CLI", "OPENCODE", "GEMINI_CLI", "OMPCODE",
  "QWEN_CODE", "QWEN_CODE_SESSION_ID", "QWEN_CODE_PROJECT_DIR", "QWEN_PROJECT_DIR", "QWEN_HOME",
  "QWEN_RUNTIME_DIR", "ZCODE_SESSION_ID", "ZCODE_PROJECT_DIR", "ZCODE_PLUGIN_ROOT", "ZCODE_PLUGIN_DATA",
  "PLANNOTATOR_HOST_RESULT_FILE",
];

function scratch(): { root: string; data: string; ready: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-zcode-hook-")));
  roots.push(root);
  return { root, data: join(root, "data"), ready: join(root, "ready") };
}

function env(s: { root: string; data: string; ready: string }, extra: Record<string, string> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const key of AGENT_MARKERS) delete base[key];
  return {
    ...(base as Record<string, string>),
    HOME: s.root,
    ZCODE_HOME: join(s.root, ".zcode"),
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_DATA_DIR: s.data,
    PLANNOTATOR_PORT: "0",
    PLANNOTATOR_REMOTE: "0",
    PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_READY_FILE: s.ready,
    PLANNOTATOR_AI: "disabled",
    PLANNOTATOR_SHARE: "disabled",
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_UPDATE_CHECK: "0",
    ...extra,
  };
}

async function waitForBase(ready: string, ms = 20_000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (existsSync(ready)) {
      const line = readFileSync(ready, "utf8").split("\n")[0];
      if (line) return `http://localhost:${(JSON.parse(line) as { port: number }).port}`;
    }
    if (Date.now() > deadline) throw new Error("server never became ready");
    await Bun.sleep(25);
  }
}

function startHook(
  s: ReturnType<typeof scratch>,
  args: string[],
  payload: Record<string, unknown>,
  extraEnv: Record<string, string> = {},
) {
  const proc = Bun.spawn([process.execPath, "run", entry, ...args], {
    cwd: s.root,
    env: env(s, extraEnv),
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  return proc;
}

const PLAN = "# Add a cache\n\n1. Read through.\n2. Write back.\n";

function planPayload(cwd = "/nonexistent"): Record<string, unknown> {
  return {
    hook_event_name: "PermissionRequest",
    tool_name: "ExitPlanMode",
    tool_input: { plan: PLAN },
    session_id: "zcode-session-1",
    transcript_path: "/tmp/zcode-hook/transcript.jsonl",
    cwd,
    permission_mode: "plan",
  };
}

async function post(base: string, path: string, body: unknown): Promise<void> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
}

describe("ZCode plan review hook", () => {
  test("--origin zcode names the agent, and a deny carries the feedback without a feedback file", async () => {
    const s = scratch();
    const proc = startHook(s, ["--origin", "zcode"], planPayload(s.root));
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as {
      plan: string;
      origin: string;
      approvalNotesSupported?: boolean;
    };
    expect(view.origin).toBe("zcode");
    expect(view.plan).toBe(PLAN);
    expect(view.approvalNotesSupported ?? false).toBe(false);

    await post(base, "/api/deny", { feedback: "Use an LRU, not a map." });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
    expect(out.hookSpecificOutput.decision.behavior).toBe("deny");
    expect(out.hookSpecificOutput.decision.message).toContain("Use an LRU, not a map.");
    expect(out.hookSpecificOutput.decision.message).toContain("ExitPlanMode");
    expect(out.hookSpecificOutput.decision.updatedInput).toBeUndefined();
    expect(out.hookSpecificOutput.decision.updatedPermissions).toBeUndefined();

    // ZCode stops the turn here; the deny message itself carries the review,
    // and no feedback file is written for a next turn.
    expect(existsSync(join(s.data, "zcode-last", "plan-feedback.md"))).toBe(false);
    expect(existsSync(join(s.data, "zcode-last", "plan-feedback.json"))).toBe(false);
  }, 30_000);

  test("an approval carries the plan the person reviewed, with no setMode", async () => {
    // The plan file was edited after ZCode took the inline snapshot: the
    // review shows the file, and the approval must name that version.
    const s = scratch();
    const planFilePath = join(s.root, "plan.md");
    const REVIEWED = "# Add a cache\n\n1. Read through.\n2. Write back.\n3. Expire after an hour.\n";
    writeFileSync(planFilePath, REVIEWED);
    const payload = { ...planPayload(), tool_input: { plan: PLAN, planFilePath } };
    const proc = startHook(s, ["--origin", "zcode"], payload);
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { plan: string };
    expect(view.plan).toBe(REVIEWED);
    await post(base, "/api/approve", { feedback: "", permissionMode: "acceptEdits" });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: { plan: REVIEWED, planFilePath } },
      },
    });
  }, 30_000);

  test("ZCODE_SESSION_ID detects ZCode without the flag", async () => {
    const s = scratch();
    const proc = startHook(s, [], planPayload(), {
      ZCODE_SESSION_ID: "zcode-session-1",
      ZCODE_PROJECT_DIR: s.root,
    });
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { origin: string };
    expect(view.origin).toBe("zcode");
    await post(base, "/api/approve", { feedback: "" });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
  }, 30_000);

  test("improve-context no longer advertises a feedback file", async () => {
    const s = scratch();
    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "improve-context"], {
      cwd: s.root,
      env: env(s),
      stdin: new TextEncoder().encode(""),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    expect(await proc.exited).toBe(0);
    const out = (await new Response(proc.stdout).text()).trim();
    expect(out).not.toContain("plan-feedback");
  }, 30_000);

  test("a Qwen exit_plan_mode payload keeps Qwen's decision under a ZCode origin", async () => {
    // A Qwen Code started from a ZCode terminal inherits ZCODE_*; the payload
    // still names Qwen, and its deny message must keep the Qwen tool name.
    const s = scratch();
    const proc = startHook(s, ["--origin", "zcode"], { ...planPayload(), tool_name: "exit_plan_mode" });
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { origin: string };
    expect(view.origin).toBe("qwen-code");
    await post(base, "/api/deny", { feedback: "Use an LRU, not a map." });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.message).toContain("exit_plan_mode");
    expect(out.hookSpecificOutput.decision.message).not.toContain("ExitPlanMode");
  }, 30_000);

  test("Claude Code's ExitPlanMode payload keeps its own answer", async () => {
    const s = scratch();
    const proc = startHook(s, ["--origin", "claude-code"], planPayload());
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { origin: string };
    expect(view.origin).toBe("claude-code");
    await post(base, "/api/approve", { feedback: "" });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
    expect(out.hookSpecificOutput.decision.updatedInput.plan).toBe(PLAN);
  }, 30_000);
});

describe("ZCode hook subcommands", () => {
  test("improve-context returns the PreToolUse context when a hook is enabled", async () => {
    const s = scratch();
    mkdirSync(join(s.data, "hooks", "compound"), { recursive: true });
    writeFileSync(join(s.data, "hooks", "compound", "enterplanmode-improve-hook.txt"), "Prefer small steps.");
    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "improve-context"], {
      cwd: s.root,
      env: env(s),
      stdin: new TextEncoder().encode(""),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(out.hookSpecificOutput.additionalContext).toContain("Prefer small steps.");
  }, 30_000);

  test("zcode-session-start prints the SessionStart reminder through the CLI", async () => {
    const s = scratch();
    mkdirSync(join(s.data, "inbox"), { recursive: true });
    writeFileSync(join(s.data, "inbox", "turned-on"), JSON.stringify({ on: true, by: "command" }) + "\n");
    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "zcode-session-start"], {
      cwd: s.root,
      env: env(s),
      stdin: new TextEncoder().encode(JSON.stringify({ hook_event_name: "SessionStart", source: "compact" })),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("Plannotator Inbox");
  }, 30_000);
});

describe("ZCode last", () => {
  async function cacheStop(s: ReturnType<typeof scratch>, text: string, now: number): Promise<void> {
    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "zcode-stop-cache"], {
      cwd: s.root,
      env: env(s),
      stdin: new TextEncoder().encode(JSON.stringify({
        hook_event_name: "Stop",
        session_id: "zcode-session-1",
        last_assistant_message: text,
        cwd: s.root,
        timestamp: new Date(now).toISOString(),
      })),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    expect(await proc.exited).toBe(0);
  }

  test("the Stop hook's cache feeds the recent-message picker", async () => {
    const s = scratch();
    await cacheStop(s, "Earlier reply.", Date.parse("2026-12-01T10:00:00Z"));
    await cacheStop(s, "Latest reply.", Date.parse("2026-12-01T10:01:00Z"));

    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "last"], {
      cwd: s.root,
      env: env(s),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);

    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as {
      plan: string;
      origin: string;
      mode: string;
      recentMessages?: { text: string }[];
    };
    expect(view.origin).toBe("zcode");
    expect(view.mode).toBe("annotate-last");
    expect(view.plan).toBe("Latest reply.");
    expect(view.recentMessages?.map((message) => message.text)).toEqual(["Latest reply.", "Earlier reply."]);
    await post(base, "/api/exit", {});
    expect(await proc.exited).toBe(0);
  }, 30_000);

  test("an empty cache exits with the Stop-hook explanation", async () => {
    const s = scratch();
    const proc = Bun.spawn([process.execPath, "run", entry, "--origin", "zcode", "last"], {
      cwd: s.root,
      env: env(s),
      stdout: "pipe",
      stderr: "pipe",
    });
    procs.push(proc);
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("Stop hook");
  }, 30_000);
});

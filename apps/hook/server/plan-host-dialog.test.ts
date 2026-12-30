/**
 * "Decide in Claude Code instead": the real CLI as Claude Code's classic
 * PermissionRequest hook on ExitPlanMode, run as a process.
 *
 * Regressions guarded: the row offered where no dialog follows (another
 * host, `claude -p` / an Agent SDK app); the hand-over answering allow or
 * deny instead of nothing (Claude Code's dialog never shows), or being saved
 * as approved; plain Approve changing on any path.
 *
 * Scratch data dir; never a browser, never the Inbox.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { claudeCodeDialogHere } from "./claude-code-dialog";

const entry = resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
const procs: { kill(): void }[] = [];
let stubs: string[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});
afterAll(() => {
  // A failed assertion leaves its CLI waiting for a decision: stop it.
  for (const proc of procs) proc.kill();
  removeStubbedHtml(stubs);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const AGENT_MARKERS = [
  "PLANNOTATOR_ORIGIN", "CLAUDE_PROJECT_DIR", "PLANNOTATOR_CWD", "CODEX_THREAD_ID", "COPILOT_CLI", "OPENCODE",
  "GEMINI_CLI", "OMPCODE", "QWEN_CODE", "QWEN_CODE_SESSION_ID", "QWEN_CODE_PROJECT_DIR", "QWEN_PROJECT_DIR",
  "PLANNOTATOR_HOST_RESULT_FILE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDECODE", "PLANNOTATOR_PLAN_REVIEW", "PLANNOTATOR_LAUNCH",
];

function scratch(): { root: string; data: string; ready: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-host-dialog-")));
  roots.push(root);
  return { root, data: join(root, "data"), ready: join(root, "ready") };
}

function startHook(s: ReturnType<typeof scratch>, extra: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env };
  for (const key of AGENT_MARKERS) delete base[key];
  const proc = Bun.spawn([process.execPath, "run", entry], {
    cwd: s.root,
    env: {
      ...(base as Record<string, string>),
      HOME: s.root,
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
      PLANNOTATOR_ORIGIN: "claude-code",
      ...extra,
    },
    stdin: new TextEncoder().encode(JSON.stringify({
      hook_event_name: "PermissionRequest",
      tool_name: "ExitPlanMode",
      tool_input: { plan: PLAN },
      session_id: "cc-session-1",
      transcript_path: "/nonexistent/session.jsonl",
      cwd: "/nonexistent",
      permission_mode: "plan",
    })),
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  return proc;
}

const PLAN = "# Retry webhooks\n\n1. Back off.\n2. Give up after five tries.\n";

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

async function post(base: string, path: string, body: unknown): Promise<number> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.status;
}

async function view(base: string): Promise<{ hostDialogApproval?: boolean }> {
  return (await (await fetch(`${base}/api/plan`)).json()) as { hostDialogApproval?: boolean };
}

/**
 * Every file the run wrote under its scratch root (plan snapshots, the
 * feedback archive, history). Not Bun's own transpiler cache: HOME is the
 * scratch root, so a fresh machine caches the CLI's compiled source (which
 * holds the word "approved") under `.bun`.
 */
function written(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.startsWith(join(root, ".bun")));
}

async function allowOf(proc: { exited: Promise<number>; stdout: ReadableStream }) {
  expect(await proc.exited).toBe(0);
  return JSON.parse((await new Response(proc.stdout).text()).trim()).hookSpecificOutput.decision;
}

describe("Decide in Claude Code instead (classic hook)", () => {
  test("offered in a terminal session; it gives no decision and saves nothing as approved", async () => {
    const s = scratch();
    const proc = startHook(s, { CLAUDE_CODE_ENTRYPOINT: "cli" });
    const base = await waitForBase(s.ready);
    expect((await view(base)).hostDialogApproval).toBe(true);
    expect(await post(base, "/api/host-dialog", {})).toBe(200);
    expect(await proc.exited).toBe(0);
    expect((await new Response(proc.stdout).text()).trim()).toBe("");
    const files = written(s.root);
    expect(files.filter((file) => /approved|denied/.test(file))).toEqual([]);
    expect(files.filter((file) => readFileSync(file, "utf8").includes('"approved"'))).toEqual([]);
  }, 30_000);

  test("plain Approve where the row is offered is unchanged: an allow with the plan and mode, saved as approved", async () => {
    const s = scratch();
    const proc = startHook(s, { CLAUDE_CODE_ENTRYPOINT: "cli" });
    const base = await waitForBase(s.ready);
    expect(await post(base, "/api/approve", { permissionMode: "acceptEdits" })).toBe(200);
    // The row clicked in another tab afterwards: told Approve won, so that tab says so.
    const late = await fetch(`${base}/api/host-dialog`, { method: "POST", body: "{}" });
    expect(await late.json()).toEqual({ ok: true, duplicate: true, decision: "approved" });
    const decision = await allowOf(proc);
    expect(decision.behavior).toBe("allow");
    expect(decision.updatedInput.plan).toBe(PLAN);
    expect(decision.updatedPermissions).toEqual([{ type: "setMode", mode: "acceptEdits", destination: "session" }]);
    expect(written(s.root).some((file) => file.endsWith("-approved.md"))).toBe(true);
  }, 30_000);

  test("offered only where a person sees Claude Code's dialog: the terminal CLI, nothing it cannot tell", () => {
    expect(claudeCodeDialogHere({ CLAUDE_CODE_ENTRYPOINT: "cli" })).toBe(true);
    // No dialog, one nobody checked shows there, nobody watching, or an entrypoint it does not know (fails closed).
    expect(claudeCodeDialogHere({})).toBe(false);
    for (const entrypoint of ["", "sdk-cli", "sdk-ts", "t3-code", "claude-desktop", "claude-desktop-3p", "claude-vscode", "orca", "local-agent", "some-future-host"]) {
      expect([entrypoint, claudeCodeDialogHere({ CLAUDE_CODE_ENTRYPOINT: entrypoint })]).toEqual([entrypoint, false]);
    }
    expect(claudeCodeDialogHere({ CLAUDE_CODE_ENTRYPOINT: "cli", PLANNOTATOR_LAUNCH: "launch-1" })).toBe(false);
  });

  // No dialog there (unknown host, an Inbox-launched session, the Agent SDK or claude -p) or another agent
  // (ZCode answers the same ExitPlanMode call): no row, the route is refused, and Approve is as it was.
  test("not offered elsewhere: the route answers 404 and Approve still allows", async () => {
    for (const env of [
      {},
      { CLAUDE_CODE_ENTRYPOINT: "cli", PLANNOTATOR_LAUNCH: "launch-1" },
      { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" },
      { CLAUDE_CODE_ENTRYPOINT: "cli", PLANNOTATOR_ORIGIN: "zcode" },
    ]) {
      const s = scratch();
      const proc = startHook(s, env);
      const base = await waitForBase(s.ready);
      expect([env, (await view(base)).hostDialogApproval]).toEqual([env, undefined]);
      expect([env, await post(base, "/api/host-dialog", {})]).toEqual([env, 404]);
      expect(await post(base, "/api/approve", {})).toBe(200);
      expect([env, (await allowOf(proc)).behavior]).toEqual([env, "allow"]);
    }
  }, 90_000);
});

/**
 * "Approve in Claude Code’s dialog": the real CLI as Claude Code's classic
 * PermissionRequest hook on ExitPlanMode, run as a process.
 *
 * Regressions guarded: the row offered where no dialog follows (another host,
 * `claude -p` / an Agent SDK app); the hook still answering allow (Claude
 * Code's dialog never shows) or answering nothing for a plain Approve; an
 * approval that carries notes being left to a dialog that takes none.
 *
 * Scratch data dir; never a browser, never the Inbox.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { claudeCodeDialogHere } from "./claude-dialog-approval";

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

async function post(base: string, path: string, body: unknown): Promise<void> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}

async function view(base: string): Promise<{ hostDialogApproval?: boolean }> {
  return (await (await fetch(`${base}/api/plan`)).json()) as { hostDialogApproval?: boolean };
}

describe("Approve in Claude Code's dialog (classic hook)", () => {
  test("offered in an interactive session; picking it gives no decision, so Claude Code shows its own dialog", async () => {
    const s = scratch();
    const proc = startHook(s, { CLAUDE_CODE_ENTRYPOINT: "cli" });
    const base = await waitForBase(s.ready);
    expect((await view(base)).hostDialogApproval).toBe(true);
    await post(base, "/api/approve", { inHostDialog: true });
    expect(await proc.exited).toBe(0);
    expect((await new Response(proc.stdout).text()).trim()).toBe("");
  }, 30_000);

  test("plain Approve is unchanged: an allow with the reviewed plan and the picked mode", async () => {
    const s = scratch();
    const proc = startHook(s);
    const base = await waitForBase(s.ready);
    await post(base, "/api/approve", { permissionMode: "acceptEdits" });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
    expect(out.hookSpecificOutput.decision.updatedInput.plan).toBe(PLAN);
    expect(out.hookSpecificOutput.decision.updatedPermissions).toEqual([{ type: "setMode", mode: "acceptEdits", destination: "session" }]);
  }, 30_000);

  test("an approval carrying notes is never left to the dialog", async () => {
    const s = scratch();
    const proc = startHook(s, { CLAUDE_CODE_ENTRYPOINT: "cli" });
    const base = await waitForBase(s.ready);
    await post(base, "/api/approve", { inHostDialog: true, feedback: "Log each retry." });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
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

  test("not offered where the entrypoint is missing (unknown host) or the Inbox launched the session", async () => {
    for (const env of [{}, { CLAUDE_CODE_ENTRYPOINT: "cli", PLANNOTATOR_LAUNCH: "launch-1" }]) {
      const s = scratch();
      const proc = startHook(s, env);
      const base = await waitForBase(s.ready);
      expect((await view(base)).hostDialogApproval).toBeUndefined();
      await post(base, "/api/approve", { inHostDialog: true });
      expect(await proc.exited).toBe(0);
      const out = JSON.parse((await new Response(proc.stdout).text()).trim());
      expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
    }
  }, 60_000);

  test("not offered under the Agent SDK or claude -p (no dialog there); the field is ignored", async () => {
    const s = scratch();
    const proc = startHook(s, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
    const base = await waitForBase(s.ready);
    expect((await view(base)).hostDialogApproval).toBeUndefined();
    await post(base, "/api/approve", { inHostDialog: true });
    expect(await proc.exited).toBe(0);
    const out = JSON.parse((await new Response(proc.stdout).text()).trim());
    expect(out.hookSpecificOutput.decision.behavior).toBe("allow");
  }, 30_000);
});

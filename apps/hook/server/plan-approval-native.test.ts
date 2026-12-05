/**
 * Native plan approval (#4237): `PLANNOTATOR_PLAN_APPROVAL=native` or
 * config.json `{ "planApproval": "native" }`. The `plannotator`
 * PermissionRequest command hook gives Claude Code's ExitPlanMode no allow
 * once the plan is approved, so Claude Code shows its own plan dialog (with
 * "Yes, clear context" when the person has that on).
 *
 * What regresses if this fails: the hook allows the call itself and the
 * dialog never shows (the setting does nothing), a plan the mod already
 * approved opens a second review, or a request for changes stops reaching
 * Claude.
 *
 * The real CLI as a process, as Claude Code runs it, with a temp HOME and data
 * dir; never a browser, never the Inbox.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { normalizePlanForHash, planApprovalRecord } from "../hooks/mod/plan";
import { planApprovalPathOf } from "../hooks/mod/launch";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";

const entry = resolve(import.meta.dir, "index.ts");
const PLAN = "# Ship it\n\n1. Do the thing.\n";
const SESSION = "0b7c1f7e-1111-4222-8333-444455556666";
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

interface Scratch {
  root: string;
  data: string;
  ready: string;
}

function scratch(config?: Record<string, unknown>): Scratch {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-plan-approval-native-")));
  roots.push(root);
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  if (config) writeFileSync(join(data, "config.json"), JSON.stringify(config));
  return { root, data, ready: join(root, "ready") };
}

const EXIT_PLAN_MODE = {
  session_id: SESSION,
  transcript_path: "/nowhere/transcript.jsonl",
  cwd: "/work",
  permission_mode: "plan",
  hook_event_name: "PermissionRequest",
  tool_name: "ExitPlanMode",
  tool_input: { plan: PLAN },
};

function startHook(s: Scratch, approval?: string) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: join(s.root, "home"),
    PLANNOTATOR_DATA_DIR: s.data,
    PLANNOTATOR_PORT: "0",
    PLANNOTATOR_REMOTE: "0",
    PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
    PLANNOTATOR_READY_FILE: s.ready,
    NO_BROWSER,
    BROWSER: NO_BROWSER,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_AI: "disabled",
    PLANNOTATOR_SHARE: "disabled",
    PLANNOTATOR_UPDATE_CHECK: "0",
    PLANNOTATOR_ORIGIN: "claude-code",
    PLANNOTATOR_PLAN_APPROVAL: approval,
  };
  for (const key of ["PLANNOTATOR_ASK_AI_CHILD", "PLANNOTATOR_PLAN_REVIEW", "PLANNOTATOR_HOST_RESULT_FILE"]) delete env[key];
  if (approval === undefined) delete env.PLANNOTATOR_PLAN_APPROVAL;
  const proc = Bun.spawn([process.execPath, "run", entry], {
    cwd: s.root,
    env,
    stdin: new TextEncoder().encode(JSON.stringify(EXIT_PLAN_MODE)),
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.push(proc);
  return proc;
}

async function finished(proc: ReturnType<typeof startHook>, timeoutMs = 20_000) {
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { stdout, stderr, code };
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

async function post(base: string, path: string, body: unknown): Promise<void> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}

/** The mod's record of the approved call in flight, as the mod writes it (mod-plan-approval.test.ts). */
async function writeModRecord(dataDir: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizePlanForHash(PLAN)));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const { dir, path } = planApprovalPathOf(dataDir, SESSION, "toolu_02");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(planApprovalRecord({ hash, plan: PLAN, permissionMode: "acceptEdits", version: 1 }, Date.now())));
  return path;
}

const sessionsOf = (s: Scratch) => (existsSync(join(s.data, "sessions")) ? readdirSync(join(s.data, "sessions")) : []);

describe("native plan approval in the classic hook", () => {
  // The mod passed its approved call on so that Claude Code's dialog shows:
  // the hook takes the record (answers once) and gives no decision.
  test.each<{ name: string; env?: string; config?: Record<string, unknown> }>([
    { name: "PLANNOTATOR_PLAN_APPROVAL=native", env: "native" },
    { name: "config planApproval native", config: { planApproval: "native" } },
  ])("$name: a plan the mod approved gets no decision, no second review, and the record is taken", async ({ env, config }) => {
    const s = scratch(config);
    const record = await writeModRecord(s.data);

    const run = await finished(startHook(s, env));

    expect(run.code).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).not.toContain("http://");
    expect(sessionsOf(s)).toEqual([]);
    expect(existsSync(record)).toBe(false);
  }, 30_000);

  test("the env var over config: plannotator keeps the mod's allow", async () => {
    const s = scratch({ planApproval: "native" });
    await writeModRecord(s.data);

    const run = await finished(startHook(s, "plannotator"));

    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).hookSpecificOutput.decision.behavior).toBe("allow");
  }, 30_000);

  test("the classic review: Approve gives no decision, so Claude Code's dialog confirms the plan; the tab shows no permission mode", async () => {
    const s = scratch();
    const proc = startHook(s, "native");
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { origin: string; nativePlanApproval?: boolean };
    expect(view.origin).toBe("claude-code");
    expect(view.nativePlanApproval).toBe(true);

    await post(base, "/api/approve", { feedback: "", permissionMode: "acceptEdits" });
    const run = await finished(proc);

    expect(run.code).toBe(0);
    expect(run.stdout).toBe("");
  }, 30_000);

  test("the classic review: a request for changes still reaches Claude", async () => {
    const s = scratch();
    const proc = startHook(s, "native");
    const base = await waitForBase(s.ready);

    await post(base, "/api/deny", { feedback: "Split step 1." });
    const run = await finished(proc);

    expect(run.code).toBe(0);
    const decision = JSON.parse(run.stdout).hookSpecificOutput.decision;
    expect(decision.behavior).toBe("deny");
    expect(decision.message).toContain("Split step 1.");
  }, 30_000);

  test("unset: Approve allows the plan with the reviewed text, and the tab is told nothing", async () => {
    const s = scratch();
    const proc = startHook(s);
    const base = await waitForBase(s.ready);
    const view = (await (await fetch(`${base}/api/plan`)).json()) as { nativePlanApproval?: boolean };
    expect("nativePlanApproval" in view).toBe(false);

    await post(base, "/api/approve", { feedback: "" });
    const run = await finished(proc);

    const decision = JSON.parse(run.stdout).hookSpecificOutput.decision;
    expect(decision.behavior).toBe("allow");
    expect(decision.updatedInput.plan).toBe(PLAN);
  }, 30_000);
});

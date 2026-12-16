/**
 * `plannotator review --gate` run as the real process (#1907). An agent that
 * opens a code review and waits for the sign-off runs this when it has no
 * `plannotator` tool, so the CLI must accept the flag rather than refuse it as
 * an unknown option. A bare Approve stays a `noop` host record (nothing for an
 * agent that did not gate), but it carries the configured approved prompt,
 * which a gated launch delivers as an "Approved" turn.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { deliveryFor } from "../hooks/mod/delivery";

const entry = resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
let stubs: string[] = [];

const PATCH = [
  "diff --git a/app.ts b/app.ts",
  "--- a/app.ts",
  "+++ b/app.ts",
  "@@ -1 +1 @@",
  "-export const a = 1;",
  "+export const a = 2;",
  "",
].join("\n");
const APPROVAL_PROMPT = "Continue with the gated CLI test change.";

beforeAll(() => {
  // The CLI imports the built HTML; API-only tests need just a stub.
  stubs = stubHookDistHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function waitFor<T>(read: () => T | null | undefined, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

function start(flags: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-review-gate-")));
  roots.push(root);
  writeFileSync(join(root, "change.patch"), PATCH);
  const dataDir = join(root, "data");
  const launch = join(dataDir, "claude-code-mod", "session-1", "launch-1");
  mkdirSync(launch, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ prompts: { review: { approved: APPROVAL_PROMPT } } }));
  const files = { ready: join(launch, "ready"), result: join(launch, "result.json") };
  const proc = Bun.spawn([process.execPath, "run", entry, "review", ...flags, "--patch-file", "change.patch"], {
    cwd: root,
    env: {
      ...process.env,
      PLANNOTATOR_CWD: root,
      PLANNOTATOR_DATA_DIR: dataDir,
      PLANNOTATOR_PORT: "0",
      PLANNOTATOR_REMOTE: "0",
      PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
      PLANNOTATOR_READY_FILE: files.ready,
      PLANNOTATOR_HOST_RESULT_FILE: files.result,
      PLANNOTATOR_AI: "disabled",
      PLANNOTATOR_SHARE: "disabled",
      PLANNOTATOR_FEEDBACK_HISTORY: "0",
      PLANNOTATOR_REVIEW_PROGRESS: "0",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(proc.stdout).text();
  const stderr = new Response(proc.stderr).text();
  const base = async () => {
    const line = await waitFor(() => {
      if (proc.exitCode !== null) throw new Error(`review exited ${proc.exitCode}`);
      return existsSync(files.ready) ? readFileSync(files.ready, "utf8").split("\n")[0] : null;
    });
    return `http://localhost:${(JSON.parse(line) as { port: number }).port}`;
  };
  const finish = async () => {
    const [code, out, err] = await Promise.all([proc.exited, stdout, stderr]);
    return { code, stdout: out, stderr: err, record: existsSync(files.result) ? JSON.parse(readFileSync(files.result, "utf8")) : null };
  };
  return { base, finish, proc };
}

describe("review --gate", () => {
  test("is accepted, and a bare Approve is a noop record carrying the approved prompt, delivered for a gated launch", async () => {
    const run = start(["--gate"]);
    const kill = () => { if (run.proc.exitCode === null) run.proc.kill("SIGKILL"); };
    const deadline = setTimeout(kill, 25_000);
    try {
      const base = await run.base();
      const diff = await fetch(`${base}/api/diff`, { signal: AbortSignal.timeout(5_000) });
      expect(diff.status).toBe(200);
      const { snapshotId } = await diff.json();
      const response = await fetch(`${base}/api/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approved: true, snapshotId, feedback: "", annotations: [] }),
        signal: AbortSignal.timeout(5_000),
      });
      expect(response.status).toBe(200);
      const { code, stdout, record } = await run.finish();
      expect(code).toBe(0);
      expect(stdout.trim()).toStartWith(`${APPROVAL_PROMPT}\n`);
      expect(stdout.trim()).toEndWith(`Reviewed snapshot: patch ${createHash("sha256").update(PATCH).digest("hex")} (verified: bytes)`);
      expect(record).toMatchObject({ v: 1, surface: "review", decision: "approved", noop: true, message: stdout.trim() });

      // The mod only logs it for an ungated launch, and delivers it for a gated one.
      const context = { subject: "change.patch", sessionId: "pn-abc123", overflowPath: "/unused/feedback.md" };
      expect(deliveryFor(record, context).action).toBe("log");
      const gated = deliveryFor(record, { ...context, deliverApproval: true });
      expect(gated.action).toBe("submit");
      expect(gated.action === "submit" && gated.text).toStartWith("Plannotator: change.patch (pn-abc123) — Approved.");
      expect(gated.action === "submit" && gated.text).toContain(stdout.trim());
    } finally {
      clearTimeout(deadline);
      kill();
      await run.proc.exited;
    }
  }, 30_000);
});

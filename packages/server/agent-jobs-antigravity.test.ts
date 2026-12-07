/**
 * Antigravity as a review agent (marker-review.ts ANTIGRAVITY_ENGINE, run over
 * ACP by acp-review.ts), against the fake `agy` (tests/helpers/fake-agy-launch.ts)
 * on a PATH of a scratch folder plus /usr/bin:/bin. The real agy is never run.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../tests/helpers/fake-agy-launch";
import { ACP_REVIEW_SIGNED_OUT, acpReviewPermission, startAcpReview } from "./acp-review";
import { createAgentJobHandler, type AgentJobInfo } from "./agent-jobs";
import {
  buildMarkerCommand,
  buildMarkerOutputContract,
  extractMarkerNonce,
  makeMarkerNonce,
  markerClose,
  markerOpen,
  MARKER_ENGINES,
  parseMarkerStreamOutput,
  reduceMarkerStream,
  type MarkerReviewOutput,
} from "./marker-review";

const posix = process.platform !== "win32";
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-agy-review-")));
const engine = MARKER_ENGINES.antigravity;
let realPath: string | undefined;
let fake: ReturnType<typeof installFakeAgyLaunch>;

const MODELS = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select" as const,
  currentValue: "gemini-flash-test",
  options: [
    { value: "gemini-flash-test", name: "Flash (test)" },
    { value: "gemini-pro-test", name: "Pro (test)" },
  ],
};
const EFFORTS = {
  id: "thought_level",
  name: "Thinking",
  category: "thought_level",
  type: "select" as const,
  currentValue: "low",
  options: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
};

const REVIEW = {
  findings: [
    { severity: "important", file: "src/ledger.ts", line: 12, end_line: 14, description: "The total skips the last row.", reasoning: "The loop stops one short." },
    { severity: "nit", file: null, line: null, end_line: null, description: "Name the constant.", reasoning: "" },
  ],
  summary: { correctness: "patch is incorrect", explanation: "One real bug.", confidence: 0.8 },
};

/** The fake's reply for this job: prose, then the marker block with the job's nonce. */
const replyFor = (nonce: string) => `I read the diff.\n${markerOpen(nonce)}\n${JSON.stringify(REVIEW)}\n${markerClose(nonce)}\n`;

function handler(nonce: string, results: Map<string, MarkerReviewOutput | null>) {
  return createAgentJobHandler({
    mode: "review",
    getServerUrl: () => "http://localhost:1234",
    getCwd: () => root,
    async buildCommand(_provider, config) {
      const prompt = `Review the change in harbor.\n${buildMarkerOutputContract(nonce)}`;
      const model = typeof config?.model === "string" ? config.model : undefined;
      const thinking = typeof config?.thinking === "string" ? config.thinking : undefined;
      const { command, stdinPrompt } = buildMarkerCommand(engine, prompt, model, root, { thinking });
      return { command, ...(stdinPrompt !== undefined && { stdinPrompt }), prompt, cwd: root, captureStdout: true, model, thinking };
    },
    async onJobComplete(job, meta) {
      const n = extractMarkerNonce(job.prompt ?? "");
      results.set(job.id, n && meta.stdout ? parseMarkerStreamOutput(meta.stdout, engine, n) : null);
    },
  });
}

const req = (h: ReturnType<typeof handler>, path: string, init?: RequestInit) => h.handle(new Request(`http://localhost${path}`, init), new URL(`http://localhost${path}`));

async function capabilities(h: ReturnType<typeof handler>) {
  const body = (await (await req(h, "/api/agents/capabilities"))!.json()) as { providers: { id: string; available: boolean; models?: { id: string; label: string }[]; efforts?: { id: string; label: string }[] }[] };
  return body.providers;
}

async function launch(h: ReturnType<typeof handler>, extra: Record<string, unknown> = {}): Promise<AgentJobInfo> {
  const res = await req(h, "/api/agents/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "antigravity", ...extra }) });
  expect(res!.status).toBe(201);
  return ((await res!.json()) as { job: AgentJobInfo }).job;
}

/** The SSE stream's text so far (job:started, job:log, job:completed). */
async function listen(h: ReturnType<typeof handler>) {
  const res = await req(h, "/api/agents/jobs/stream");
  const reader = res!.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) break;
      text += decoder.decode(value);
    }
  })();
  return { text: () => text, stop: () => void reader.cancel().catch(() => {}) };
}

async function until<T>(read: () => T | undefined | null | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const terminal = (h: ReturnType<typeof handler>, id: string) => until(() => {
  const job = h.getJob(id);
  return job && ["done", "failed", "killed"].includes(job.status) ? job : undefined;
});

function useFake(state: FakeAgyLaunchState) {
  fake = installFakeAgyLaunch(mkdtempSync(join(root, "agy-")), { title: null, turnMs: 20, ...state });
  process.env.PATH = `${fake.bin}:/usr/bin:/bin`;
}

beforeEach(() => {
  realPath = process.env.PATH;
  process.env.PATH = `${mkdtempSync(join(root, "empty-"))}:/usr/bin:/bin`;
});
afterEach(() => {
  process.env.PATH = realPath;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.if(posix)("Antigravity review agent", () => {
  test("not offered without agy on PATH, and nothing starts", async () => {
    const h = handler(makeMarkerNonce(), new Map());
    const agy = (await capabilities(h)).find((p) => p.id === "antigravity")!;
    expect(agy.available).toBe(false);
    const res = await req(h, "/api/agents/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "antigravity" }) });
    expect(res!.status).toBe(400);
  });

  test("offered with agy on PATH: its models and efforts are its session's own, and it never turns on Guided Review", async () => {
    useFake({ configOptions: [MODELS, EFFORTS] });
    const h = handler(makeMarkerNonce(), new Map());
    const providers = await capabilities(h);
    const agy = providers.find((p) => p.id === "antigravity")!;
    expect(agy.available).toBe(true);
    expect(agy.models).toEqual([{ id: "gemini-flash-test", label: "Flash (test)" }, { id: "gemini-pro-test", label: "Pro (test)" }]);
    expect(agy.efforts).toEqual([{ id: "low", label: "Low" }, { id: "high", label: "High" }]);
    expect(providers.find((p) => p.id === "guide")!.available).toBe(false);
    // The probe opened a session and prompted nothing.
    expect(fake.rpc("session/new").length).toBe(1);
    expect(fake.rpc("session/prompt").length).toBe(0);
  });

  test("no model select in its session: no models, no efforts (the picker offers Default)", async () => {
    useFake({});
    const agy = (await capabilities(handler(makeMarkerNonce(), new Map()))).find((p) => p.id === "antigravity")!;
    expect(agy.available).toBe(true);
    expect(agy.models).toEqual([]);
    expect(agy.efforts).toBeUndefined();
  });

  test("a review: one prompt turn with the job's prompt, the chosen model and effort, progress on the live log, findings parsed", async () => {
    const nonce = makeMarkerNonce();
    useFake({ configOptions: [MODELS, EFFORTS], reply: replyFor(nonce), chunk: 17 });
    const results = new Map<string, MarkerReviewOutput | null>();
    const h = handler(nonce, results);
    const events = await listen(h);
    const job = await launch(h, { model: "gemini-pro-test", thinking: "high" });
    expect(job.status).toBe("running");
    const done = await terminal(h, job.id);
    events.stop();
    expect(done.status).toBe("done");
    expect(done.model).toBe("gemini-pro-test");
    expect(done.thinking).toBe("high");
    const out = results.get(job.id)!;
    expect(out.findings.map((f) => [f.severity, f.file, f.line, f.description])).toEqual([
      ["important", "src/ledger.ts", 12, "The total skips the last row."],
      ["nit", null, null, "Name the constant."],
    ]);
    expect(fake.promptTexts()).toEqual([`Review the change in harbor.\n${buildMarkerOutputContract(nonce)}`]);
    expect(fake.rpc("session/set_config_option").map((c) => [c.params.configId, c.params.value])).toEqual([["model", "gemini-pro-test"], ["thought_level", "high"]]);
    // No MCP server of Plannotator's is handed to it.
    expect(fake.rpc("session/new").at(-1)!.params.mcpServers).toEqual([]);
    expect(events.text()).toContain('"type":"job:log"');
    expect(events.text()).toContain("I read the diff.");
    // The process is gone once the turn ended.
    const pid = fake.starts().at(-1)!.pid;
    await until(() => !fake.alive(pid), 6000);
  });

  test("a write and an unlisted shell command are refused; a read and an allowlisted git command are allowed", async () => {
    const nonce = makeMarkerNonce();
    useFake({
      reply: replyFor(nonce),
      askTools: [
        { kind: "edit", title: "Edit src/ledger.ts", rawInput: { path: join(root, "src/ledger.ts") } },
        { kind: "edit", title: "Write notes.md", kindOnlyInUpdate: true },
        { kind: "execute", title: "Run rm", rawInput: { command: "rm -rf src" } },
        { kind: "execute", title: "Run git diff", rawInput: { command: "git diff HEAD~1" } },
        { kind: "execute", title: "Run git diff piped", rawInput: { command: "git diff | sh" } },
        { kind: "read", title: "Read src/ledger.ts", rawInput: { path: join(root, "src/ledger.ts") } },
      ],
    });
    const results = new Map<string, MarkerReviewOutput | null>();
    const h = handler(nonce, results);
    const done = await terminal(h, (await launch(h)).id);
    expect(done.status).toBe("done");
    const answers = fake.answers().filter((a) => a.method === "session/request_permission").map((a) => (a.result as { outcome: { optionId?: string } }).outcome.optionId);
    expect(answers).toEqual(["deny", "deny", "deny", "allow", "deny", "allow"]);
  });

  test("a failed turn fails the job with agy's words", async () => {
    useFake({ failPrompt: { code: -32603, message: "quota exhausted for ledger" } });
    const h = handler(makeMarkerNonce(), new Map());
    const done = await terminal(h, (await launch(h)).id);
    expect(done.status).toBe("failed");
    expect(done.error).toContain("quota exhausted for ledger");
  });

  test("signed out: the job says to sign in", async () => {
    useFake({ signedOut: true });
    const h = handler(makeMarkerNonce(), new Map());
    const done = await terminal(h, (await launch(h)).id);
    expect(done.status).toBe("failed");
    expect(done.error).toContain(ACP_REVIEW_SIGNED_OUT);
  });

  test("a turn that ends in a refusal is a provider failure, not findings", async () => {
    useFake({ stopReason: "refusal", reply: "No." });
    const results = new Map<string, MarkerReviewOutput | null>();
    const h = handler(makeMarkerNonce(), results);
    const job = await launch(h);
    const done = await terminal(h, job.id);
    expect(done.status).toBe("done");
    expect(results.get(job.id)).toBeNull();
  });

  test("Stop cancels the turn and ends agy", async () => {
    useFake({ turnMs: 600_000 });
    const h = handler(makeMarkerNonce(), new Map());
    const job = await launch(h);
    await until(() => fake.rpc("session/prompt").length > 0);
    const res = await req(h, `/api/agents/jobs/${job.id}`, { method: "DELETE" });
    expect(res!.status).toBe(200);
    expect(h.getJob(job.id)!.status).toBe("killed");
    await until(() => fake.rpc("session/cancel").length > 0);
    const pid = fake.starts().at(-1)!.pid;
    await until(() => !fake.alive(pid), 8000);
    expect(h.getJob(job.id)!.status).toBe("killed");
  });
});

describe.if(posix)("acp-review run", () => {
  test("an agy that never answers initialize fails within its time limit", async () => {
    useFake({ hangInitialize: true });
    const proc = startAcpReview({ command: ["agy", "acp"], cwd: root, env: { ...process.env }, prompt: "review", initializeTimeoutMs: 300 });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    expect(await proc.exited).toBe(1);
    expect(stderr).toContain("did not answer within");
  });

  test("the turn's stop reason reaches the reducer: a token limit reads as a failure", () => {
    const stdout = [JSON.stringify({ type: "text", text: "partial" }), JSON.stringify({ type: "end", stopReason: "max_tokens" })].join("\n");
    expect(reduceMarkerStream(stdout, engine).providerError).toBe("Antigravity reached its token limit before it finished.");
    const ok = [JSON.stringify({ type: "end", stopReason: "end_turn" })].join("\n");
    expect(reduceMarkerStream(ok, engine).providerError).toBeNull();
  });

  test("a request with no allow_once option is never allowed by another allow kind", () => {
    const { response, allowed } = acpReviewPermission({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind: "read", title: "Read a file" },
      options: [{ optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "no", name: "Deny", kind: "reject_once" }],
    });
    expect(allowed).toBe(false);
    expect(response).toEqual({ outcome: { outcome: "cancelled" } });
  });
});

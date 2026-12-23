/**
 * Antigravity as a review agent (marker-review.ts ANTIGRAVITY_ENGINE, run over
 * ACP by acp-review.ts), against the fake `agy` (tests/helpers/fake-agy-launch.ts)
 * on a PATH of a scratch folder plus /usr/bin:/bin. The real agy is never run.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeAgyLaunch, type FakeAgyLaunchState } from "../../tests/helpers/fake-agy-launch";
import { ACP_REVIEW_CANCEL_GRACE_MS, ACP_REVIEW_SIGNED_OUT, acpCommandOf, acpReviewPermission, startAcpReview, withMacosSandboxGitPath } from "./acp-review";
import { createAgentJobHandler, type AgentJobInfo } from "./agent-jobs";
import { createGuideSession } from "./guide/guide-review";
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
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

/** The Agents tab's request when a person picks the engine. */
const choices = async (h: ReturnType<typeof createAgentJobHandler>, id = "antigravity") => (await req(h as ReturnType<typeof handler>, `/api/agents/engine-choices?engine=${id}`, { method: "POST" }))!;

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

  test("offered with agy on PATH from PATH alone: the capabilities never start agy, and it turns on Guided Review", async () => {
    useFake({ configOptions: [MODELS, EFFORTS] });
    const h = handler(makeMarkerNonce(), new Map());
    const providers = await capabilities(h);
    const agy = providers.find((p) => p.id === "antigravity")!;
    expect(agy.available).toBe(true);
    expect(agy.models).toBeUndefined();
    expect(agy.efforts).toBeUndefined();
    expect(providers.find((p) => p.id === "guide")!.available).toBe(true);
    await capabilities(h);
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.execs()).toEqual([]);
  });

  test("picking it reads its session's models and efforts once; the capabilities then carry them", async () => {
    useFake({ configOptions: [MODELS, EFFORTS] });
    const h = handler(makeMarkerNonce(), new Map());
    const res = await choices(h);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      models: [{ id: "gemini-flash-test", label: "Flash (test)" }, { id: "gemini-pro-test", label: "Pro (test)" }],
      efforts: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
    });
    // The probe opened a session and prompted nothing.
    expect(fake.rpc("session/new").length).toBe(1);
    expect(fake.rpc("session/prompt").length).toBe(0);
    const agy = (await capabilities(h)).find((p) => p.id === "antigravity")!;
    expect(agy.models!.map((m) => m.id)).toEqual(["gemini-flash-test", "gemini-pro-test"]);
    expect(agy.efforts!.map((e) => e.id)).toEqual(["low", "high"]);
    expect((await choices(h)).status).toBe(200);
    expect(fake.execs().length).toBe(1);
    // The read starts it as the review does: in its sandbox mode.
    expect(fake.execs()[0]!.argv).toEqual(["acp", "--sandbox"]);
  });

  test("a failed read is not kept: the next pick tries again", async () => {
    useFake({ failNew: { code: -32603, message: "busy" } });
    const h = handler(makeMarkerNonce(), new Map());
    expect((await choices(h)).status).toBe(502);
    expect((await capabilities(h)).find((p) => p.id === "antigravity")!.models).toBeUndefined();
    fake.set({ title: null, configOptions: [MODELS] });
    const res = await choices(h);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { models: unknown[] }).models.length).toBe(2);
    expect(fake.execs().length).toBe(2);
  });

  test("no model select in its session: empty lists (the picker offers Default)", async () => {
    useFake({});
    const res = await choices(handler(makeMarkerNonce(), new Map()));
    expect(await res.json()).toEqual({ models: [], efforts: [] });
  });

  test("the read does not wait on session/close, which an agent may never answer", async () => {
    useFake({ configOptions: [MODELS], closeHangs: true });
    const started = Date.now();
    const res = await choices(handler(makeMarkerNonce(), new Map()));
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(fake.rpc("session/close")).toEqual([]);
    const pid = fake.starts().at(-1)!.pid;
    await until(() => !fake.alive(pid), 6000);
  });

  test("only for an ACP engine, and never for another site's page", async () => {
    useFake({ configOptions: [MODELS] });
    const h = handler(makeMarkerNonce(), new Map());
    expect((await choices(h, "cursor")).status).toBe(404);
    const cross = await req(h, "/api/agents/engine-choices?engine=antigravity", { method: "POST", headers: { origin: "http://harbor.example", "sec-fetch-site": "cross-site" } });
    expect(cross!.status).toBe(403);
    expect((await req(h, "/api/agents/engine-choices?engine=antigravity"))).toBeNull();
    expect(fake.execs()).toEqual([]);
  });

  test("a command sent by the browser is never run for it", async () => {
    useFake({});
    const h = createAgentJobHandler({ mode: "review", getServerUrl: () => "http://localhost:1234", getCwd: () => root, buildCommand: async () => null });
    const res = await req(h, "/api/agents/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "antigravity", command: ["agy", "acp"] }) });
    expect(res!.status).toBeGreaterThanOrEqual(400);
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.execs()).toEqual([]);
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
    // Started in its sandbox mode, never with its skip-permissions flag; the job shows what ran.
    expect(fake.execs().map((e) => e.argv)).toEqual([["acp", "--sandbox"]]);
    expect(done.command).toEqual(["agy", "acp", "--sandbox"]);
    // The process is gone once the turn ended.
    const pid = fake.starts().at(-1)!.pid;
    await until(() => !fake.alive(pid), 6000);
  });

  test("a write and an unlisted shell command are refused; a read and an allowlisted git command are allowed", async () => {
    const nonce = makeMarkerNonce();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "ledger.ts"), "export const total = 1;\n");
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

  test("a refusal that ends agy's turn does not end the review: it goes on without that call and its findings arrive", async () => {
    const nonce = makeMarkerNonce();
    useFake({
      reply: replyFor(nonce),
      stopsAtRefusal: true,
      askTools: [{ kind: "execute", title: "ls -la", rawInput: { CommandLine: "ls -la", WaitMsBeforeAsync: 5000, toolSummary: "List files" } }],
    });
    const results = new Map<string, MarkerReviewOutput | null>();
    const h = handler(nonce, results);
    const job = await launch(h);
    expect((await terminal(h, job.id)).status).toBe("done");
    expect(results.get(job.id)?.findings.length).toBe(2);
    expect(fake.promptTexts().length).toBe(2);
    expect(fake.promptTexts()[1]).toContain("ls -la");
  });

  const RAN_UNASKED = "[session] Antigravity ran a command without asking; its own settings allowed it.";
  const logOf = (stream: string) => stream.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as { type: string; delta?: string }).filter((e) => e.type === "job:log").map((e) => e.delta ?? "").join("");

  test("a command it ran without asking is said once on the log; one this gate allowed is not", async () => {
    const nonce = makeMarkerNonce();
    useFake({
      reply: replyFor(nonce),
      askTools: [{ kind: "execute", title: "Run git diff", rawInput: { command: "git diff HEAD~1" } }],
      unaskedTools: [
        { kind: "read", title: "Read src/ledger.ts" },
        { kind: "execute", title: "Run git status" },
        { kind: "execute", title: "Run ls -la" },
      ],
    });
    const h = handler(nonce, new Map());
    const events = await listen(h);
    const done = await terminal(h, (await launch(h)).id);
    await new Promise((r) => setTimeout(r, 100));
    events.stop();
    expect(done.status).toBe("done");
    const log = logOf(events.text());
    expect(log.split(RAN_UNASKED).length - 1).toBe(1);
    // Said after the unasked command, not after the allowed one.
    expect(log.indexOf(RAN_UNASKED)).toBeGreaterThan(log.indexOf("Run git status"));
  });

  test("only commands this gate allowed: nothing is said", async () => {
    const nonce = makeMarkerNonce();
    useFake({ reply: replyFor(nonce), askTools: [{ kind: "execute", title: "Run git diff", rawInput: { command: "git diff HEAD~1" } }] });
    const h = handler(nonce, new Map());
    const events = await listen(h);
    const done = await terminal(h, (await launch(h)).id);
    await new Promise((r) => setTimeout(r, 100));
    events.stop();
    expect(done.status).toBe("done");
    const log = logOf(events.text());
    expect(log).toContain("Run git diff");
    expect(log).not.toContain(RAN_UNASKED);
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

  test("a request with no allow_once option is never allowed by another allow kind: it is declined with its reject option", async () => {
    writeFileSync(join(root, "ledger-readme.md"), "ledger\n");
    const { response, allowed } = await acpReviewPermission({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind: "read", title: "Read a file", rawInput: { path: join(root, "ledger-readme.md") } },
      options: [{ optionId: "always", name: "Always allow", kind: "allow_always" }, { optionId: "no", name: "Deny", kind: "reject_once" }],
    }, undefined, { root });
    expect(allowed).toBe(false);
    expect(response).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
  });

  test("a refused request that offers no reject option is answered cancelled (ACP's only other outcome)", async () => {
    const { response, allowed } = await acpReviewPermission({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind: "edit", title: "Edit src/ledger.ts" },
      options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
    }, undefined, { root });
    expect(allowed).toBe(false);
    expect(response).toEqual({ outcome: { outcome: "cancelled" } });
  });

  test("a command request is judged on the one command it names: two different command fields are refused", async () => {
    const ask = async (rawInput: Record<string, unknown>) => (await acpReviewPermission({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind: "execute", title: "Run", rawInput },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
    }, undefined, { root })).allowed;
    expect(await ask({ command: "git diff HEAD~1" })).toBe(true);
    expect(await ask({ command: "git diff HEAD~1", CommandLine: "git diff HEAD~1" })).toBe(true);
    expect(await ask({ command: "git diff HEAD~1", cmd: "rm -rf src" })).toBe(false);
    expect(await ask({ commandLine: "git status", CommandLine: "git diff --output=notes.txt" })).toBe(false);
    expect(await ask({ command: ["git", "diff", "HEAD~1"] })).toBe(true);
    expect(await ask({ command: ["git", "diff", "HEAD --output=notes.txt"] })).toBe(false);
    expect(await ask({ command: "git diff", cmd: 7 })).toBe(false);
    expect(acpCommandOf({ command: "git diff", cmd: "rm -rf src" })).toBeNull();
  });

  test("Stop ends agy even when the cancel never gets written", async () => {
    useFake({ turnMs: 600_000 });
    const proc = startAcpReview({ command: ["agy", "acp"], cwd: root, env: { ...process.env }, prompt: "review" });
    await until(() => fake.rpc("session/prompt").length > 0);
    const client = (proc as unknown as { client: { cancel: () => Promise<void> } }).client;
    client.cancel = () => new Promise<void>(() => {});
    const pid = fake.starts().at(-1)!.pid;
    expect(proc.kill()).toBe(true);
    await until(() => !fake.alive(pid), ACP_REVIEW_CANCEL_GRACE_MS + 6000);
    expect(await proc.exited).toBe(1);
    expect(fake.rpc("session/cancel")).toEqual([]);
  });
});

describe.if(posix)("acp-review: what a review may read and which mode it runs in", () => {
  const nonce = makeMarkerNonce();
  const folder = () => {
    const dir = realpathSync(mkdtempSync(join(root, "ledger-")));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "ledger.ts"), "export const total = 1;\n");
    writeFileSync(join(root, "outside-notes.txt"), "not for the review\n");
    symlinkSync(join(root, "outside-notes.txt"), join(dir, "src", "notes-link.txt"));
    return dir;
  };
  const run = async (dir: string) => {
    const proc = startAcpReview({ command: ["agy", "acp"], cwd: dir, env: { ...process.env }, prompt: `review\n${buildMarkerOutputContract(nonce)}` });
    let stdout = "";
    proc.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    expect(await proc.exited).toBe(0);
    return stdout;
  };
  const reads = () => fake.answers().filter((a) => a.method === "fs/read_text_file").map((a) => a.result as { content?: string; error?: { message: string } });

  test("a file inside the review's folder is served; `..`, another absolute path and a symlink out are refused", async () => {
    const dir = folder();
    useFake({ readFiles: [join(dir, "src", "ledger.ts"), `${dir}/src/../../outside-notes.txt`,join(root, "outside-notes.txt"), join(dir, "src", "notes-link.txt"), "/etc/hosts", join(dir, "src")] });
    await run(dir);
    const answers = reads();
    expect(answers.length).toBe(6);
    expect(answers[0]).toEqual({ content: "export const total = 1;\n" });
    for (const a of answers.slice(1, 5)) {
      expect(a.content).toBeUndefined();
      expect(a.error!.message).toBeDefined();
    }
    expect(JSON.stringify(answers)).not.toContain("not for the review");
    expect(answers[5].content).toBeUndefined();
  });

  test("a session that offers a read-only mode is put in it; one that offers none says so on the log", async () => {
    const dir = folder();
    useFake({ modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] } });
    const withMode = await run(dir);
    expect(fake.rpc("session/set_mode").map((c) => c.params.modeId)).toEqual(["plan"]);
    expect(withMode).toContain("is in its plan mode");

    useFake({ configOptions: [{ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "agent", options: [{ value: "agent", name: "Agent" }, { value: "read-only", name: "Read only" }] }] });
    await run(dir);
    expect(fake.rpc("session/set_config_option").map((c) => [c.params.configId, c.params.value])).toEqual([["mode", "read-only"]]);

    useFake({ modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "yolo", name: "Yolo" }] } });
    const none = await run(dir);
    expect(fake.rpc("session/set_mode")).toEqual([]);
    expect(none).toContain("offers no read-only mode");
  });
});

describe.if(posix)("acp-review: the whole request is judged, inside the reviewed folder", () => {
  const dir = (() => {
    const d = realpathSync(mkdtempSync(join(root, "gate-")));
    mkdirSync(join(d, "src", "inner"), { recursive: true });
    writeFileSync(join(d, "src", "ledger.ts"), "export const total = 1;\n");
    writeFileSync(join(root, "outside-gate.txt"), "not for the review\n");
    symlinkSync(root, join(d, "src", "out-link"));
    symlinkSync(join(root, "outside-gate.txt"), join(d, "src", "file-link"));
    // A repository of its own inside the folder: an embedded `.git`, and a bare one.
    mkdirSync(join(d, "vendor", "lib", ".git"), { recursive: true });
    mkdirSync(join(d, "vendor", "lib", "deeper"), { recursive: true });
    mkdirSync(join(d, "bare", "objects"), { recursive: true });
    mkdirSync(join(d, "bare", "refs"), { recursive: true });
    writeFileSync(join(d, "bare", "HEAD"), "ref: refs/heads/main\n");
    // A jj repository inside the folder; the reviewed folder's own `.jj` is not counted.
    mkdirSync(join(d, ".jj"), { recursive: true });
    mkdirSync(join(d, "jj-lib", ".jj"), { recursive: true });
    mkdirSync(join(d, "jj-lib", "deeper"), { recursive: true });
    return d;
  })();
  let lines: string[] = [];
  const gate = () => ({ root: dir, log: (line: string) => lines.push(line) });
  const ask = async (kind: string, rawInput?: unknown) => {
    const { allowed } = await acpReviewPermission({
      sessionId: "s",
      toolCall: { toolCallId: "t", kind: kind as "read", title: "Tool", ...(rawInput !== undefined ? { rawInput } : {}) },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }],
    }, undefined, gate());
    return allowed;
  };
  beforeEach(() => {
    lines = [];
  });

  test("a run in the folder or a plain folder inside it is allowed, under each working-directory name", async () => {
    expect(await ask("execute", { CommandLine: "git status", Cwd: dir })).toBe(true);
    expect(await ask("execute", { CommandLine: "git status", Cwd: join(dir, "src", "inner") })).toBe(true);
    expect(await ask("execute", { command: "git status", cwd: "src" })).toBe(true);
    for (const key of ["cwd", "Cwd", "workingDirectory", "working_directory", "workdir", "dir", "directory", "path"]) {
      expect([key, await ask("execute", { command: "git status", [key]: join(dir, "src") })]).toEqual([key, true]);
      expect([key, await ask("execute", { command: "git status", [key]: root })]).toEqual([key, false]);
    }
  });

  test("a run anywhere else is refused: outside, `..`, a symlink out, home, missing, or two different folders", async () => {
    for (const cwd of [root, "/private/tmp", "..", "src/../..", join(dir, "src", "out-link"), "~", "~/src", join(dir, "missing")]) {
      expect([cwd, await ask("execute", { command: "git status", cwd })]).toEqual([cwd, false]);
    }
    expect(await ask("execute", { command: "git status", cwd: dir, Cwd: root })).toBe(false);
    expect(await ask("execute", { command: "git status", cwd: 7 })).toBe(false);
  });

  test("a run inside a folder that is a git repository of its own is refused", async () => {
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "vendor", "lib") })).toBe(false);
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "vendor", "lib", "deeper") })).toBe(false);
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "bare") })).toBe(false);
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "vendor") })).toBe(true);
  });

  test("a run inside a folder that is a jj repository of its own is refused; the folder's own `.jj` is not", async () => {
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "jj-lib") })).toBe(false);
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "jj-lib", "deeper") })).toBe(false);
    expect(await ask("execute", { command: "git log -n 3", cwd: join(dir, "src") })).toBe(true);
  });

  test("an argument list must agree with the command text", async () => {
    expect(await ask("execute", { command: "git", args: ["diff", "HEAD~1"] })).toBe(true);
    expect(await ask("execute", { command: "git diff HEAD~1", args: ["git", "diff", "HEAD~1"] })).toBe(true);
    expect(await ask("execute", { argv: ["git", "status"] })).toBe(true);
    expect(await ask("execute", { command: "git diff HEAD~1", args: ["log"] })).toBe(false);
    expect(await ask("execute", { command: "git status", argv: ["diff", "--output=notes.txt"] })).toBe(false);
    expect(await ask("execute", { command: "git", args: ["diff", "--output=notes.txt"] })).toBe(false);
    expect(await ask("execute", { command: "git", arguments: { a: "diff" } })).toBe(false);
    expect(await ask("execute", { command: "git", args: ["diff"], argv: ["log"] })).toBe(false);
  });

  test("a field the review does not read refuses the request, with one log line naming the fields only", async () => {
    expect(await ask("execute", { command: "git status", env: { GIT_DIR: "VALUE-CANARY" } })).toBe(false);
    expect(await ask("execute", { command: "git status", shell: "VALUE-CANARY", stdin: "VALUE-CANARY" })).toBe(false);
    expect(lines.length).toBe(2);
    expect(lines[0]).toContain("env");
    expect(lines[1]).toContain("shell, stdin");
    expect(lines.join("\n")).not.toContain("VALUE-CANARY");
    // Fields that cannot change what runs are passed over.
    lines = [];
    expect(await ask("execute", { CommandLine: "git status", Cwd: dir, SafeToAutoRun: true, WaitMsBeforeAsync: 500, NotificationTimeoutSeconds: 60, IsDaemon: false, toolSummary: "Check git status", Blocking: true, description: "Check status", timeout: 30 })).toBe(true);
    expect(lines).toEqual([]);
    // Daemon processes are never allowed in a review.
    expect(await ask("execute", { CommandLine: "git status", IsDaemon: true, toolSummary: "Daemon" })).toBe(false);
  });

  test("wc counts only files inside the folder, symlinks resolved", async () => {
    expect(await ask("execute", { command: "wc -l src/ledger.ts" })).toBe(true);
    expect(await ask("execute", { command: "wc -l ledger.ts", cwd: "src" })).toBe(true);
    expect(await ask("execute", { command: "wc -l src/file-link" })).toBe(false);
    expect(await ask("execute", { command: "wc -l src/out-link/outside-gate.txt" })).toBe(false);
  });

  test("a read or search naming a path inside the folder is allowed", async () => {
    expect(await ask("read", { path: join(dir, "src", "ledger.ts") })).toBe(true);
    expect(await ask("read", { file_path: "src/ledger.ts" })).toBe(true);
    expect(await ask("read", { AbsolutePath: join(dir, "src", "ledger.ts"), StartLine: 1, EndLine: 20 })).toBe(true);
    expect(await ask("read", { Path: join(dir, "src", "ledger.ts"), StartLine: 1, EndLine: 20 })).toBe(true);
    expect(await ask("read", { uri: `file://${join(dir, "src", "ledger.ts")}` })).toBe(true);
    expect(await ask("search", { SearchPath: dir, Query: "total", Includes: ["*.ts"] })).toBe(true);
    expect(await ask("search", { DirectoryPath: join(dir, "src") })).toBe(true);
    expect(lines).toEqual([]);
  });

  test("a read or search is declined for `..`, an outside path, a symlink out, home, no path, or a web query; each logs its field names once", async () => {
    const declined: unknown[] = [
      { path: `${dir}/src/../../outside-gate.txt` },
      { path: join(root, "outside-gate.txt") },
      { Path: join(root, "outside-gate.txt") },
      { TargetFile: "/etc/hosts" },
      { path: join(dir, "src", "file-link") },
      { SearchDirectory: join(dir, "src", "out-link") },
      { filePath: "~/notes.txt" },
      { Query: "total" },
      { query: "ledger rounding bug", url: "https://example.test/search" },
      { uri: "https://example.test/ledger.ts" },
      { path: join(dir, "src", "ledger.ts"), OtherPath: "/etc/hosts" },
      { path: join(dir, "src", "ledger.ts"), options: { root: "/" } },
    ];
    for (const rawInput of declined) expect([rawInput, await ask("read", rawInput)]).toEqual([rawInput, false]);
    expect(await ask("search")).toBe(false);
    expect(lines.length).toBe(declined.length + 1);
    expect(lines[7]).toContain("Query");
    expect(lines.join("\n")).not.toContain("outside-gate");
    expect(lines.join("\n")).not.toContain("example.test");
  });

  test("a read or search that also carries a command or argument field is refused", async () => {
    const ledger = join(dir, "src", "ledger.ts");
    for (const [key, value] of [["command", "git status"], ["commandLine", "git status"], ["CommandLine", "git status"], ["cmd", "git status"], ["args", ["status"]], ["argv", ["git", "status"]], ["arguments", "status"]] as const) {
      expect([key, await ask("read", { path: ledger, [key]: value })]).toEqual([key, false]);
      expect([key, await ask("search", { SearchPath: dir, Query: "total", [key]: value })]).toEqual([key, false]);
    }
  });

  test("thinking that carries a command or argument field is refused", async () => {
    expect(await ask("think", { thought: "check the ledger" })).toBe(true);
    for (const rawInput of [{ command: "git status" }, { CommandLine: "git status" }, { cmd: "git status" }, { args: ["status"] }, { argv: ["git", "status"] }, { arguments: "status" }]) {
      expect([rawInput, await ask("think", rawInput)]).toEqual([rawInput, false]);
    }
  });

  test("thinking needs no path; other kinds stay refused", async () => {
    expect(await ask("think")).toBe(true);
    for (const kind of ["edit", "delete", "move", "fetch", "switch_mode", "other"]) expect([kind, await ask(kind, { path: join(dir, "src", "ledger.ts") })]).toEqual([kind, false]);
  });
});

describe.if(posix)("acp-review: the review job's environment", () => {
  const saved: Record<string, string | undefined> = {};
  const set = (name: string, value: string | undefined) => {
    if (!(name in saved)) saved[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) set(name, value);
    for (const name of Object.keys(saved)) delete saved[name];
  });

  test("agy gets the same forge tokens as the other engines' jobs and none of Plannotator's scrubbed secrets", async () => {
    set("GH_ENTERPRISE_TOKEN", "ghe-canary-token");
    set("GITLAB_TOKEN", "gitlab-canary-token");
    // What the CLI deletes from its env at startup (apps/hook/server/scrubbed-env-cli.test.ts): gone by the time a job starts.
    set("PLANNOTATOR_SESSION_BRIDGE_TOKEN", "bridge-canary-token");
    set("PLANNOTATOR_HOST_REVIEW_ID", "pn-canary");
    set("PLANNOTATOR_SESSION_BRIDGE_TOKEN", undefined);
    set("PLANNOTATOR_HOST_REVIEW_ID", undefined);

    const nonce = makeMarkerNonce();
    useFake({ reply: replyFor(nonce), recordEnv: true });
    // Another engine's job through the same handler: a `claude` that writes the env it got.
    const claudeEnv = join(fake.bin, "claude-env.txt");
    writeFileSync(join(fake.bin, "claude"), `#!/bin/sh\n/usr/bin/env > "${claudeEnv}"\n`);
    chmodSync(join(fake.bin, "claude"), 0o755);
    const h = createAgentJobHandler({
      mode: "review",
      getServerUrl: () => "http://localhost:1234",
      getCwd: () => root,
      async buildCommand(provider) {
        if (provider === "claude") return { command: ["claude"], prompt: "review", cwd: root, captureStdout: true };
        const prompt = `Review the change in harbor.\n${buildMarkerOutputContract(nonce)}`;
        const { command, stdinPrompt } = buildMarkerCommand(engine, prompt, undefined, root, {});
        return { command, ...(stdinPrompt !== undefined && { stdinPrompt }), prompt, cwd: root, captureStdout: true };
      },
    });
    expect((await terminal(h as ReturnType<typeof handler>, (await launch(h as ReturnType<typeof handler>)).id)).status).toBe("done");
    const res = await req(h as ReturnType<typeof handler>, "/api/agents/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "claude" }) });
    expect(res!.status).toBe(201);
    await until(() => existsSync(claudeEnv) && readFileSync(claudeEnv, "utf8").includes("PATH="));

    const agy = fake.starts().at(-1)!.env;
    const other = Object.fromEntries(readFileSync(claudeEnv, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    for (const name of ["GH_ENTERPRISE_TOKEN", "GITLAB_TOKEN", "GH_TOKEN", "PLANNOTATOR_INBOX_TOOL", "PLANNOTATOR_AGENT_TOOL", "PLANNOTATOR_ASK_AI_CHILD"]) {
      expect([name, agy[name]]).toEqual([name, other[name]]);
    }
    expect(agy.GH_ENTERPRISE_TOKEN).toBe("ghe-canary-token");
    expect(agy.GITLAB_TOKEN).toBe("gitlab-canary-token");
    expect(agy.PLANNOTATOR_INBOX_TOOL).toBe("0");
    expect(agy.PLANNOTATOR_ASK_AI_CHILD).toBe("1");
    const text = JSON.stringify(agy);
    for (const secret of ["bridge-canary-token", "pn-canary"]) expect(text).not.toContain(secret);
    expect(Object.keys(agy).filter((k) => /^PLANNOTATOR_(SESSION_BRIDGE|HOST_REVIEW|HOST_RESULT|HOST_MESSAGES)/.test(k))).toEqual([]);
  });

  // Plannotator run from a command inside an Antigravity session: the review's agy
  // must not reach the parent's language server with its address and token.
  test("agy gets none of an enclosing Antigravity session's variables; the person's own ANTIGRAVITY_* stay", async () => {
    set("ANTIGRAVITY_LS_ADDRESS", "127.0.0.1:43210");
    set("ANTIGRAVITY_CSRF_TOKEN", "parent-secret");
    set("ANTIGRAVITY_CONVERSATION_ID", "3f1c2b9a-7d4e-4f10-9a2b-6c8d0e1f2a3b");
    set("ANTIGRAVITY_USER_CUSTOM", "keep-me");
    const nonce = makeMarkerNonce();
    useFake({ configOptions: [MODELS], reply: replyFor(nonce), recordEnv: true });
    const h = handler(nonce, new Map());
    expect((await choices(h)).status).toBe(200);
    expect((await terminal(h, (await launch(h)).id)).status).toBe("done");
    const starts = fake.starts();
    expect(starts.length).toBe(2);
    for (const { env } of starts) {
      expect([env.ANTIGRAVITY_LS_ADDRESS, env.ANTIGRAVITY_CSRF_TOKEN, env.ANTIGRAVITY_CONVERSATION_ID]).toEqual([undefined, undefined, undefined]);
      expect(env.ANTIGRAVITY_USER_CUSTOM).toBe("keep-me");
    }
  });

  test("guided review runs over agy acp --sandbox with chosen model and effort and parses the guide", async () => {
    useFake({ configOptions: [MODELS, EFFORTS] });
    const guide = createGuideSession();
    const fakeGuide = {
      title: "Ledger total constant",
      intent: "Exports the initial total value.",
      sections: [
        { title: "Total export", overview: "Adds `total` in `src/ledger.ts`.", diffs: [{ file: "src/ledger.ts", summary: "Exports `total = 1`." }] },
      ],
      unplacedFiles: [],
    };
    const h = createAgentJobHandler({
      mode: "review",
      getServerUrl: () => "http://localhost:1234",
      getCwd: () => root,
      async buildCommand(provider, config) {
        if (provider !== "guide") return null;
        const built = await guide.buildCommand({
          cwd: root,
          patch: "diff --git a/src/ledger.ts b/src/ledger.ts\n+export const total = 1;\n",
          diffType: "uncommitted",
          changedFiles: [{ path: "src/ledger.ts", additions: 1, deletions: 0 }],
          config,
        });
        const promptNonce = extractMarkerNonce(built.prompt ?? "") ?? "";
        fake.set({
          title: null,
          turnMs: 20,
          configOptions: [MODELS, EFFORTS],
          reply: `Done.\n${markerOpen(promptNonce)}\n${JSON.stringify(fakeGuide)}\n${markerClose(promptNonce)}\n`,
        });
        return built;
      },
      async onJobComplete(job, meta) {
        await guide.onJobComplete({ job, meta, changedFiles: ["src/ledger.ts"] });
      },
    });
    const res = await req(h, "/api/agents/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "guide", engine: "antigravity", model: "gemini-pro-test", thinking: "high" }),
    });
    expect(res!.status).toBe(201);
    const { job } = (await res!.json()) as { job: AgentJobInfo };
    const done = await terminal(h, job.id);
    expect(done.status).toBe("done");
    expect(done.engine).toBe("antigravity");
    expect(done.command).toEqual(["agy", "acp", "--sandbox"]);
    expect(fake.execs().map((e) => e.argv)).toEqual([["acp", "--sandbox"]]);
    expect(fake.rpc("session/set_config_option").map((c) => c.params.value)).toEqual(["gemini-pro-test", "high"]);
    expect(guide.getGuide(job.id)?.title).toBe("Ledger total constant");
    expect(guide.getGuide(job.id)?.sections[0]?.diffs[0]?.file).toBe("src/ledger.ts");
  });

  test("withMacosSandboxGitPath inserts CommandLineTools before /usr/bin only when no earlier git exists on darwin", () => {
    const clt = "/Library/Developer/CommandLineTools/usr/bin";
    const cltOnly = (p: string) => p === `${clt}/git`;
    expect(withMacosSandboxGitPath({ PATH: "/opt/homebrew/bin:/usr/bin:/bin" }, { platform: "darwin", exists: cltOnly }).PATH)
      .toBe(`/opt/homebrew/bin:${clt}:/usr/bin:/bin`);
    // Earlier Homebrew git wins untouched.
    const brewGit = (p: string) => p === "/opt/homebrew/bin/git" || p === `${clt}/git`;
    expect(withMacosSandboxGitPath({ PATH: "/opt/homebrew/bin:/usr/bin:/bin" }, { platform: "darwin", exists: brewGit }).PATH)
      .toBe("/opt/homebrew/bin:/usr/bin:/bin");
    // Non-darwin platforms stay untouched.
    expect(withMacosSandboxGitPath({ PATH: "/usr/bin:/bin" }, { platform: "linux", exists: cltOnly }).PATH)
      .toBe("/usr/bin:/bin");
  });
});

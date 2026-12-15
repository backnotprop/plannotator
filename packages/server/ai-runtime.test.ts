import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeQwenCli, fakeQwenRuns } from "../../tests/test-fixtures/fake-qwen-cli.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("createAIRuntime Codex discovery", () => {
  test("capabilities does not execute Codex and session activation does", async () => {
    if (process.platform === "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "plannotator-lazy-codex-"));
    tempDirs.push(dir);
    const marker = join(dir, "codex-ran");
    const codex = join(dir, "codex");
    writeFileSync(codex, `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`);
    chmodSync(codex, 0o755);

    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { existsSync } from "node:fs";
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)} });
      const capabilities = await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities"),
      );
      const data = await capabilities.json();
      const afterCapabilities = existsSync(${JSON.stringify(marker)});
      const session = await runtime.endpoints["/api/ai/session"](
        new Request("http://localhost/api/ai/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            context: { mode: "plan-review", plan: { plan: "# Test" } },
            providerId: "codex-sdk",
          }),
        }),
      );
      console.log(JSON.stringify({
        hasCodex: data.providers.some((provider) => provider.id === "codex-sdk"),
        afterCapabilities,
        sessionStatus: session.status,
        afterSession: existsSync(${JSON.stringify(marker)}),
      }));
      runtime.dispose();
    `);

    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({
      hasCodex: true,
      afterCapabilities: false,
      sessionStatus: 200,
      afterSession: true,
    });
  }, 15_000);

  test("capabilities?activate= runs discovery once and shares it with the session path", async () => {
    if (process.platform === "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "plannotator-activate-codex-"));
    tempDirs.push(dir);
    const marker = join(dir, "codex-ran");
    const codex = join(dir, "codex");
    writeFileSync(codex, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`);
    chmodSync(codex, 0o755);

    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { existsSync, readFileSync } from "node:fs";
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runs = () => existsSync(${JSON.stringify(marker)})
        ? readFileSync(${JSON.stringify(marker)}, "utf8").trim().split("\\n").length
        : 0;
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)} });
      const probe = await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities"),
      );
      const runsAfterProbe = runs();
      const activate = await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities?activate=codex-sdk"),
      );
      const runsAfterActivate = runs();
      const session = await runtime.endpoints["/api/ai/session"](
        new Request("http://localhost/api/ai/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            context: { mode: "plan-review", plan: { plan: "# Test" } },
            providerId: "codex-sdk",
          }),
        }),
      );
      console.log(JSON.stringify({
        probeStatus: probe.status,
        runsAfterProbe,
        activateStatus: activate.status,
        runsAfterActivate,
        sessionStatus: session.status,
        runsAfterSession: runs(),
      }));
      runtime.dispose();
    `);

    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({
      probeStatus: 200,
      runsAfterProbe: 0,
      activateStatus: 200,
      runsAfterActivate: 1,
      sessionStatus: 200,
      runsAfterSession: 1,
    });
  }, 15_000);
});

describe("createAIRuntime Pi discovery", () => {
  // Pi's model discovery spawns `pi` and waits up to 10s for its answer. It
  // used to run at startup and hold every plain capabilities answer until it
  // finished; it now waits for ?activate= (or a session) like Codex.
  test("plain capabilities answers at once without spawning a slow pi; ?activate= spawns it", async () => {
    if (process.platform === "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "plannotator-lazy-pi-"));
    tempDirs.push(dir);
    const marker = join(dir, "pi-ran");
    const pi = join(dir, "pi");
    writeFileSync(pi, `#!/bin/sh\necho ran >> '${marker}'\nsleep 5\n`);
    chmodSync(pi, 0o755);

    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { existsSync } from "node:fs";
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)} });
      const startedAt = Date.now();
      const capabilities = await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities"),
      );
      const elapsedMs = Date.now() - startedAt;
      const data = await capabilities.json();
      const afterCapabilities = existsSync(${JSON.stringify(marker)});
      void runtime.endpoints["/api/ai/capabilities"](
        new Request("http://localhost/api/ai/capabilities?activate=pi-sdk"),
      );
      let afterActivate = false;
      for (let i = 0; i < 60 && !afterActivate; i++) {
        await Bun.sleep(50);
        afterActivate = existsSync(${JSON.stringify(marker)});
      }
      console.log(JSON.stringify({
        hasPi: data.providers.some((provider) => provider.id === "pi-sdk"),
        fast: elapsedMs < 2000,
        afterCapabilities,
        afterActivate,
      }));
      process.exit(0);
    `);

    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({
      hasPi: true,
      fast: true,
      afterCapabilities: false,
      afterActivate: true,
    });
  }, 15_000);
});

describe("createAIRuntime Qwen Code", () => {
  // `qwen` on PATH registers the qwen-sdk provider. Its models come from
  // $QWEN_HOME/settings.json (no qwen runs for that), and a question is
  // answered by one qwen run (tests/test-fixtures/fake-qwen-cli.ts).
  test("registers qwen-sdk, lists the settings models without running qwen, and answers a question", async () => {
    if (process.platform === "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "plannotator-qwen-runtime-"));
    tempDirs.push(dir);
    const fake = fakeQwenCli(dir);
    const qwenHome = join(dir, "qwen-home");
    mkdirSync(qwenHome);
    writeFileSync(
      join(qwenHome, "settings.json"),
      JSON.stringify({ model: { name: "qwen-a" }, modelProviders: { openai: [{ id: "qwen-a" }, { id: "qwen-b", name: "Qwen B" }] } }),
    );

    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { existsSync } from "node:fs";
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)} });
      const call = (path, body) => runtime.endpoints[path.split("?")[0]](new Request("http://localhost" + path, body === undefined ? undefined : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
      const plain = await (await call("/api/ai/capabilities")).json();
      const activated = await (await call("/api/ai/capabilities?activate=qwen-sdk")).json();
      const ranBeforeSession = existsSync(${JSON.stringify(fake.log)});
      const session = await (await call("/api/ai/session", {
        context: { mode: "plan-review", plan: { plan: "# Test" } },
        providerId: "qwen-sdk",
        model: "qwen-b",
      })).json();
      const stream = await (await call("/api/ai/query", { sessionId: session.sessionId, prompt: "ping" })).text();
      const events = stream.split("\\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
      console.log(JSON.stringify({
        listed: plain.providers.some((p) => p.id === "qwen-sdk"),
        models: activated.providers.find((p) => p.id === "qwen-sdk")?.models,
        ranBeforeSession,
        answer: events.filter((e) => e.type === "text_delta").map((e) => e.delta).join(""),
        result: events.find((e) => e.type === "result")?.success,
      }));
      runtime.dispose();
    `);

    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, HOME: dir, QWEN_HOME: qwenHome },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({
      listed: true,
      models: [
        { id: "qwen-a", label: "qwen-a", default: true },
        { id: "qwen-b", label: "Qwen B" },
      ],
      ranBeforeSession: false,
      answer: "pong",
      result: true,
    });
    const runs = fakeQwenRuns(fake.log);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.args.join(" ")).toContain("--model qwen-b");
    expect(runs[0]!.cwd).toBe(realpathSync(dir));
  }, 15_000);
});

describe("createAIRuntime Antigravity", () => {
  test("capabilities does not run agy; ?activate= discovers models and a session answers", async () => {
    if (process.platform === "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-runtime-"));
    tempDirs.push(dir);
    const marker = join(dir, "agy-ran");
    const agy = join(dir, "agy");
    writeFileSync(
      agy,
      `#!${process.execPath}
import readline from "node:readline";
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(marker)}, "ran\\n");
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "Fake", version: "1.0.0" } } });
  if (method === "session/new") return send({ jsonrpc: "2.0", id, result: { sessionId: "s-1", models: { currentModelId: "m-a-high", availableModels: [{ modelId: "m-a-high", name: "Model A (High)" }] }, modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] }, configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "m-a", options: [{ value: "m-a", name: "Model A" }] }, { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high", name: "High" }] }, { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }, { value: "plan", name: "Plan" }] }] } });
  if (method === "session/set_config_option") return send({ jsonrpc: "2.0", id, result: { configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "m-a", options: [{ value: "m-a", name: "Model A" }] }, { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high", name: "High" }] }, { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: params.configId === "mode" ? params.value : "plan", options: [{ value: "default", name: "Default" }, { value: "plan", name: "Plan" }] }] } });
  if (method === "session/prompt") {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "pong" } } } });
    return send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
  }
});
`,
    );
    chmodSync(agy, 0o755);

    const runner = join(dir, "runner.ts");
    const runtimeUrl = pathToFileURL(join(import.meta.dir, "ai-runtime.ts")).href;
    writeFileSync(runner, `
      import { existsSync } from "node:fs";
      import { createAIRuntime } from ${JSON.stringify(runtimeUrl)};
      const runtime = await createAIRuntime({ cwd: ${JSON.stringify(dir)} });
      const call = (path, body) => runtime.endpoints[path.split("?")[0]](new Request("http://localhost" + path, body === undefined ? undefined : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
      const plain = await (await call("/api/ai/capabilities")).json();
      const ranAfterPlain = existsSync(${JSON.stringify(marker)});
      const activated = await (await call("/api/ai/capabilities?activate=antigravity-sdk")).json();
      const session = await (await call("/api/ai/session", {
        context: { mode: "plan-review", plan: { plan: "# Test" } },
        providerId: "antigravity-sdk",
        model: "m-a",
        reasoningEffort: "high",
      })).json();
      const stream = await (await call("/api/ai/query", { sessionId: session.sessionId, prompt: "ping" })).text();
      const events = stream.split("\\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
      const ag = activated.providers.find((p) => p.id === "antigravity-sdk");
      console.log(JSON.stringify({
        listed: plain.providers.some((p) => p.id === "antigravity-sdk"),
        ranAfterPlain,
        toolVersion: ag?.toolVersion,
        modelsSource: ag?.modelsSource,
        modelIds: ag?.models?.map((m) => m.id),
        answer: events.filter((e) => e.type === "text_delta").map((e) => e.delta).join(""),
        result: events.find((e) => e.type === "result")?.success,
      }));
      runtime.dispose();
    `);

    const proc = Bun.spawn([process.execPath, runner], {
      cwd: import.meta.dir,
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout.trim())).toEqual({
      listed: true,
      ranAfterPlain: false,
      toolVersion: "1.0.0",
      modelsSource: "discovered",
      modelIds: ["m-a"],
      answer: "pong",
      result: true,
    });
  }, 15_000);
});

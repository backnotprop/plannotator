import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AIMessage } from "../types.ts";
import { ANTIGRAVITY_CHILD_ENV_VARS, withoutAntigravityEnv } from "./ask-ai-env.ts";
import {
  antigravityCatalogFromSession,
  AntigravitySDKProvider,
  mapAcpSessionUpdate,
  pickPermissionOption,
} from "./antigravity-acp.ts";

const posix = process.platform !== "win32";
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface FakeAgyOptions {
  noReadOnlyMode?: boolean;
  failReadOnlySwitch?: boolean;
  grandchildPidFile?: string;
  promptLogFile?: string;
}

function makeFakeAgy(opts: FakeAgyOptions = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-test-"));
  tempDirs.push(dir);
  const script = join(dir, "fake-agy.mjs");
  const configJson = JSON.stringify(opts);
  writeFileSync(
    script,
    `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";

const CFG = ${configJson};
const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");

let activePromptId = null;
let pendingServerReq = null;
let sessionSeq = 1;
let currentMode = "default";

if (CFG.grandchildPidFile) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], { stdio: "ignore" });
  writeFileSync(CFG.grandchildPidFile, String(child.pid));
}

function sessionPayload(sessionId) {
  const modes = CFG.noReadOnlyMode
    ? { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] }
    : {
        currentModeId: currentMode,
        availableModes: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan" },
        ],
      };
  const configOptions = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "model-pro",
      options: [
        { value: "model-pro", name: "Model Pro" },
        { value: "model-fast", name: "Model Fast" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
    },
  ];
  if (!CFG.noReadOnlyMode) {
    configOptions.push({
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: currentMode,
      options: [
        { value: "default", name: "Default" },
        { value: "plan", name: "Plan" },
      ],
    });
  }
  return {
    ...(sessionId ? { sessionId } : {}),
    models: {
      currentModelId: "model-pro-high",
      availableModels: [
        { modelId: "model-pro-low", name: "Model Pro (Low)" },
        { modelId: "model-pro-high", name: "Model Pro (High)" },
        { modelId: "model-pro-xhigh", name: "Model Pro (XHigh)" },
        { modelId: "model-fast-low", name: "Model Fast (Low)" },
        { modelId: "model-fast-high", name: "Model Fast (High)" },
      ],
    },
    modes,
    configOptions,
  };
}

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const { id, method, params } = msg;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Fake Antigravity ACP", version: "1.0.0" },
        agentCapabilities: { loadSession: true },
      },
    });
    return;
  }

  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: sessionPayload("agy-ses-" + (sessionSeq++)),
    });
    return;
  }

  if (method === "session/load") {
    // Emit a replayed chunk that the client must ignore during load.
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED" } },
      },
    });
    send({ jsonrpc: "2.0", id, result: sessionPayload(null) });
    return;
  }

  if (method === "session/set_config_option") {
    if (params.configId === "mode") {
      if (CFG.failReadOnlySwitch) {
        send({ jsonrpc: "2.0", id, error: { code: -32001, message: "mode switch refused" } });
        return;
      }
      currentMode = params.value;
    }
    send({ jsonrpc: "2.0", id, result: { configOptions: sessionPayload(null).configOptions } });
    return;
  }

  if (method === "session/cancel") {
    if (activePromptId !== null) {
      const cancelledId = activePromptId;
      activePromptId = null;
      send({ jsonrpc: "2.0", id: cancelledId, result: { stopReason: "cancelled" } });
    }
    return;
  }

  if (method === "session/prompt") {
    if (CFG.promptLogFile) appendFileSync(CFG.promptLogFile, "prompt\\n");
    const text = params.prompt?.[0]?.text ?? "";
    const sid = params.sessionId;
    if (text.includes("CHECK_ENV")) {
      const leaked = Object.keys(process.env).filter((k) => k.startsWith("ANTIGRAVITY_")).sort();
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "agy=" + leaked.join(",") + ";mode=" + currentMode + ";child=" + process.env.PLANNOTATOR_ASK_AI_CHILD + ";argv=" + process.argv.slice(2).join(","),
            },
          },
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("ASK_PERM_ALWAYS_ONLY")) {
      activePromptId = id;
      pendingServerReq = "perm-always";
      send({
        jsonrpc: "2.0",
        id: "perm-always",
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: "tc-always", title: "run_command" },
          options: [
            { optionId: "opt-always", name: "Allow always", kind: "allow_always" },
            { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (text.includes("ASK_PERM")) {
      activePromptId = id;
      pendingServerReq = "perm-1";
      send({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: "tc-1", title: "run_command", rawInput: { cmd: "git status" } },
          options: [
            { optionId: "opt-allow", name: "Allow once", kind: "allow_once" },
            { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (text.includes("UNHANDLED_FS_WRITE")) {
      activePromptId = id;
      pendingServerReq = "fs-write-1";
      send({
        jsonrpc: "2.0",
        id: "fs-write-1",
        method: "fs/write_text_file",
        params: { sessionId: sid, path: "/tmp/should-not-write.txt", content: "bad" },
      });
      return;
    }
    if (text.includes("UNHANDLED_TERMINAL")) {
      activePromptId = id;
      pendingServerReq = "term-1";
      send({
        jsonrpc: "2.0",
        id: "term-1",
        method: "terminal/create",
        params: { sessionId: sid, command: "echo hi" },
      });
      return;
    }
    if (text.includes("USE_TOOL")) {
      activePromptId = id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: { sessionUpdate: "tool_call", toolCallId: "tc-2", title: "read_file", rawInput: { Path: "a.ts" } },
        },
      });
      setTimeout(() => {
        if (activePromptId === id) {
          activePromptId = null;
          send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        }
      }, 150);
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "tool_call", toolCallId: "tc-read", title: "read_file", rawInput: { Path: "package.json" } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc-read",
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: "ok" } }],
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: sid,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } },
      },
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }

  // Response to a server->client request.
  if (id === pendingServerReq && activePromptId !== null) {
    const promptId = activePromptId;
    const reqId = pendingServerReq;
    activePromptId = null;
    pendingServerReq = null;
    const text = msg.error
      ? "err=" + msg.error.code
      : "perm=" + (msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome);
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "agy-ses-1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reqId + ":" + text } },
      },
    });
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  }
});
`,
    "utf8",
  );
  chmodSync(script, 0o755);
  return script;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(check()).toBe(true);
}

describe("antigravity-acp pure helpers", () => {
  test("antigravityCatalogFromSession filters efforts per model using availableModels", () => {
    const catalog = antigravityCatalogFromSession({
      models: {
        currentModelId: "model-pro-high",
        availableModels: [
          { modelId: "model-pro-low", name: "Model Pro (Low)" },
          { modelId: "model-pro-high", name: "Model Pro (High)" },
          { modelId: "model-pro-xhigh", name: "Model Pro (XHigh)" },
          { modelId: "model-fast-low", name: "Model Fast (Low)" },
          { modelId: "model-fast-high", name: "Model Fast (High)" },
          { modelId: "model-router", name: "Model Router" },
        ],
      },
      configOptions: [
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "model-pro",
          options: [
            { value: "model-pro", name: "Model Pro" },
            { value: "model-fast", name: "Model Fast" },
            { value: "model-router", name: "Model Router" },
          ],
        },
        {
          id: "thought_level",
          name: "Thinking Level",
          category: "thought_level",
          type: "select",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
            { value: "xhigh", name: "Extra" },
          ],
        },
      ],
    });

    expect(catalog).toEqual([
      {
        id: "model-pro",
        label: "Model Pro",
        default: true,
        reasoningEfforts: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
          { id: "xhigh", label: "XHigh" },
        ],
        defaultReasoningEffort: "high",
      },
      {
        id: "model-fast",
        label: "Model Fast",
        reasoningEfforts: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
        defaultReasoningEffort: "high",
      },
      {
        id: "model-router",
        label: "Model Router",
      },
    ]);
  });

  test("antigravityCatalogFromSession falls back to models.availableModels", () => {
    const catalog = antigravityCatalogFromSession({
      models: {
        currentModelId: "m2",
        availableModels: [
          { modelId: "m1", name: "Model 1" },
          { modelId: "m2", name: "Model 2" },
        ],
      },
    });
    expect(catalog).toEqual([
      { id: "m1", label: "Model 1" },
      { id: "m2", label: "Model 2", default: true },
    ]);
  });

  test("mapAcpSessionUpdate maps text chunks, tool calls, and completed tool updates", () => {
    expect(
      mapAcpSessionUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "abc" },
      }),
    ).toEqual([{ type: "text_delta", delta: "abc" }]);

    expect(
      mapAcpSessionUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        name: "read_file",
        args: { Path: "x.ts" },
      }),
    ).toEqual([{ type: "tool_use", toolName: "read_file", toolInput: { Path: "x.ts" }, toolUseId: "t1" }]);

    expect(
      mapAcpSessionUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "in_progress",
      }),
    ).toEqual([]);

    expect(
      mapAcpSessionUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        rawOutput: "done",
      }),
    ).toEqual([{ type: "tool_result", toolUseId: "t1", result: "done" }]);
  });

  test("pickPermissionOption uses allow_once only and treats missing allow_once as a denial", () => {
    const withOnce = [
      { optionId: "a", name: "Allow once", kind: "allow_once" as const },
      { optionId: "r", name: "Reject once", kind: "reject_once" as const },
    ];
    expect(pickPermissionOption(withOnce, true)).toBe("a");
    expect(pickPermissionOption(withOnce, false)).toBe("r");

    // Never select allow_always; fall back to reject_once or cancelled (null).
    const alwaysOnlyWithDeny = [
      { optionId: "always", name: "Allow always", kind: "allow_always" as const },
      { optionId: "deny", name: "Reject once", kind: "reject_once" as const },
    ];
    expect(pickPermissionOption(alwaysOnlyWithDeny, true)).toBe("deny");

    const alwaysOnly = [
      { optionId: "always", name: "Allow always", kind: "allow_always" as const },
    ];
    expect(pickPermissionOption(alwaysOnly, true)).toBeNull();
    expect(pickPermissionOption([], true)).toBeNull();
  });

  test("withoutAntigravityEnv strips only known agy child env vars and preserves user ANTIGRAVITY_* vars", () => {
    const input: Record<string, string> = {
      PATH: "/usr/bin",
      PLANNOTATOR_ASK_AI_CHILD: "1",
      ANTIGRAVITY_USER_CUSTOM: "keep-me",
    };
    for (const key of ANTIGRAVITY_CHILD_ENV_VARS) input[key] = "parent-value";

    const out = withoutAntigravityEnv(input);
    expect(out).toEqual({
      PATH: "/usr/bin",
      PLANNOTATOR_ASK_AI_CHILD: "1",
      ANTIGRAVITY_USER_CUSTOM: "keep-me",
    });
  });
});

describe.if(posix)("AntigravitySDKProvider subprocess flow", () => {
  test("fetchModels discovers version, models, and per-model efforts", async () => {
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy(),
      cwd: process.cwd(),
    });
    try {
      await provider.fetchModels();
      expect(provider.toolVersion).toBe("1.0.0");
      expect(provider.modelsSource).toBe("discovered");
      expect(provider.models?.map((m) => m.id)).toEqual(["model-pro", "model-fast"]);
      expect(provider.models?.[1]?.reasoningEfforts?.map((e) => e.id)).toEqual(["low", "high"]);
    } finally {
      provider.dispose();
    }
  });

  test("createSession enters read-only mode, streams events, strips only child env vars, and handles allow_once permissions", async () => {
    const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
    const prevCustom = process.env.ANTIGRAVITY_USER_CUSTOM;
    process.env.ANTIGRAVITY_LS_ADDRESS = "127.0.0.1:43210";
    process.env.ANTIGRAVITY_USER_CUSTOM = "keep-me";
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy(),
      cwd: process.cwd(),
    });
    try {
      const session = await provider.createSession({
        context: { mode: "code-review", patch: "" },
        model: "model-fast",
        reasoningEffort: "low",
      });

      const msgs: AIMessage[] = [];
      for await (const msg of session.query("Explain this diff")) msgs.push(msg);
      expect(msgs.some((m) => m.type === "tool_use" && m.toolName === "read_file")).toBe(true);
      expect(msgs.some((m) => m.type === "tool_result" && m.result === "ok")).toBe(true);
      expect(msgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("Hello world");
      expect(msgs.at(-1)).toEqual({ type: "result", sessionId: "agy-ses-1", success: true });

      const envMsgs: AIMessage[] = [];
      for await (const msg of session.query("CHECK_ENV")) envMsgs.push(msg);
      const envText = envMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("");
      expect(envText).toBe("agy=ANTIGRAVITY_USER_CUSTOM;mode=plan;child=1;argv=acp,--sandbox");

      const permMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_PERM")) {
        permMsgs.push(msg);
        if (msg.type === "permission_request") {
          session.respondToPermission(msg.requestId, true);
        }
      }
      expect(permMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-1:perm=opt-allow");

      // A permission request without allow_once is denied automatically (never allow_always).
      const alwaysMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_PERM_ALWAYS_ONLY")) alwaysMsgs.push(msg);
      expect(alwaysMsgs.some((m) => m.type === "permission_request")).toBe(false);
      expect(alwaysMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-always:perm=opt-deny");
    } finally {
      provider.dispose();
      if (prevLs === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS;
      else process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
      if (prevCustom === undefined) delete process.env.ANTIGRAVITY_USER_CUSTOM;
      else process.env.ANTIGRAVITY_USER_CUSTOM = prevCustom;
    }
  });

  test("refuses to start a turn when read-only mode is unavailable or switching fails", async () => {
    for (const opts of [{ noReadOnlyMode: true }, { failReadOnlySwitch: true }]) {
      const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-ro-"));
      tempDirs.push(dir);
      const promptLog = join(dir, "prompts.log");
      const provider = new AntigravitySDKProvider({
        type: "antigravity-sdk",
        agyExecutablePath: makeFakeAgy({ ...opts, promptLogFile: promptLog }),
        cwd: process.cwd(),
      });
      try {
        const session = await provider.createSession({
          context: { mode: "code-review", patch: "" },
        });
        const msgs: AIMessage[] = [];
        for await (const msg of session.query("Should not run")) msgs.push(msg);
        expect(msgs.some((m) => m.type === "error")).toBe(true);
        expect(msgs.some((m) => m.type === "result")).toBe(false);
        expect(existsSync(promptLog)).toBe(false);
      } finally {
        provider.dispose();
      }
    }
  });

  test("answers unhandled fs/write_text_file and terminal/create requests with JSON-RPC errors instead of hanging", async () => {
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy(),
      cwd: process.cwd(),
    });
    try {
      const session = await provider.createSession({
        context: { mode: "code-review", patch: "" },
      });

      const fsMsgs: AIMessage[] = [];
      for await (const msg of session.query("UNHANDLED_FS_WRITE")) fsMsgs.push(msg);
      expect(fsMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("fs-write-1:err=-32601");

      const termMsgs: AIMessage[] = [];
      for await (const msg of session.query("UNHANDLED_TERMINAL")) termMsgs.push(msg);
      expect(termMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("term-1:err=-32601");
    } finally {
      provider.dispose();
    }
  });

  test("dispose stops the whole process group including grandchildren", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-pg-"));
    tempDirs.push(dir);
    const grandchildPidFile = join(dir, "grandchild.pid");
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy({ grandchildPidFile }),
      cwd: process.cwd(),
    });
    try {
      const session = await provider.createSession({
        context: { mode: "code-review", patch: "" },
      });
      const msgs: AIMessage[] = [];
      for await (const msg of session.query("Hello")) msgs.push(msg);
      expect(msgs.at(-1)).toEqual({ type: "result", sessionId: "agy-ses-1", success: true });

      await until(() => existsSync(grandchildPidFile));
      const grandchildPid = Number(readFileSync(grandchildPidFile, "utf8").trim());
      expect(grandchildPid).toBeGreaterThan(0);
      expect(pidAlive(grandchildPid)).toBe(true);

      session.dispose();
      await until(() => !pidAlive(grandchildPid), 6_000);
    } finally {
      provider.dispose();
    }
  }, 15_000);

  test("resumeSession suppresses replayed chunks and oneShot cancels on tool use", async () => {
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy(),
      cwd: process.cwd(),
    });
    try {
      const resumed = await provider.resumeSession("agy-ses-99");
      const resumedMsgs: AIMessage[] = [];
      for await (const msg of resumed.query("Continue")) resumedMsgs.push(msg);
      const resumedText = resumedMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("");
      expect(resumedText).toBe("Hello world");
      expect(resumedText).not.toContain("REPLAYED");

      const oneShot = await provider.createSession({
        context: { mode: "code-review", patch: "" },
        oneShot: { systemPrompt: "Answer directly." },
      });
      const oneShotMsgs: AIMessage[] = [];
      for await (const msg of oneShot.query("USE_TOOL")) oneShotMsgs.push(msg);
      expect(oneShotMsgs.some((m) => m.type === "tool_use")).toBe(true);
    } finally {
      provider.dispose();
    }
  });
});

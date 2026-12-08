import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AIMessage } from "../types.ts";
import { withoutAntigravityEnv } from "./ask-ai-env.ts";
import {
  antigravityCatalogFromSession,
  AntigravitySDKProvider,
  mapAcpSessionUpdate,
  pickPermissionOption,
} from "./antigravity-acp.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeAgy(): string {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-test-"));
  tempDirs.push(dir);
  const script = join(dir, "fake-agy.mjs");
  writeFileSync(
    script,
    `#!/usr/bin/env node
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");

let activePromptId = null;
let sessionSeq = 1;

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
      },
    });
    return;
  }

  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "agy-ses-" + (sessionSeq++),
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
        configOptions: [
          {
            id: "model",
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
      },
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
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });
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
    const text = params.prompt?.[0]?.text ?? "";
    const sid = params.sessionId;
    if (text.includes("CHECK_ENV")) {
      const leaked = Object.keys(process.env).filter((k) => k.startsWith("ANTIGRAVITY_"));
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "leaked=" + leaked.join(",") + ";child=" + process.env.PLANNOTATOR_ASK_AI_CHILD + ";argv=" + process.argv.slice(2).join(",") },
          },
        },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("ASK_PERM")) {
      activePromptId = id;
      send({
        jsonrpc: "2.0",
        id: "perm-1",
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: "tc-1", name: "run_command", args: { cmd: "git status" } },
          options: [
            { optionId: "opt-allow", kind: "allow_once" },
            { optionId: "opt-deny", kind: "reject_once" },
          ],
        },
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
          update: { sessionUpdate: "tool_call", toolCallId: "tc-2", name: "read_file", args: { Path: "a.ts" } },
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
        update: { sessionUpdate: "tool_call", toolCallId: "tc-read", name: "read_file", args: { Path: "package.json" } },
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

  // Response to our server->client permission request.
  if (id === "perm-1" && activePromptId !== null) {
    const chosen = msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome;
    const promptId = activePromptId;
    activePromptId = null;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "perm=" + chosen } },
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

  test("pickPermissionOption prefers allow/reject options", () => {
    const opts = [
      { optionId: "a", kind: "allow_once" },
      { optionId: "r", kind: "reject_once" },
    ];
    expect(pickPermissionOption(opts, true)).toBe("a");
    expect(pickPermissionOption(opts, false)).toBe("r");
    expect(pickPermissionOption([], true)).toBeNull();
  });

  test("withoutAntigravityEnv strips only ANTIGRAVITY_* keys", () => {
    const out = withoutAntigravityEnv({
      PATH: "/usr/bin",
      ANTIGRAVITY_AGENT: "1",
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9999",
      PLANNOTATOR_ASK_AI_CHILD: "1",
    });
    expect(out).toEqual({
      PATH: "/usr/bin",
      PLANNOTATOR_ASK_AI_CHILD: "1",
    });
  });
});

describe("AntigravitySDKProvider subprocess flow", () => {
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

  test("createSession streams text, tool events, strips ANTIGRAVITY_* env, and handles permissions", async () => {
    const prevAgy = process.env.ANTIGRAVITY_TEST_LEAK;
    process.env.ANTIGRAVITY_TEST_LEAK = "secret";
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
      expect(envText).toBe("leaked=;child=1;argv=acp,--sandbox");

      const permMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_PERM")) {
        permMsgs.push(msg);
        if (msg.type === "permission_request") {
          session.respondToPermission(msg.requestId, true);
        }
      }
      expect(permMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm=opt-allow");
    } finally {
      provider.dispose();
      if (prevAgy === undefined) delete process.env.ANTIGRAVITY_TEST_LEAK;
      else process.env.ANTIGRAVITY_TEST_LEAK = prevAgy;
    }
  });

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

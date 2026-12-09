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
  omitModeAfterConfig?: boolean;
  revertModeAfterModel?: boolean;
  modesOnly?: boolean;
  silentSetMode?: boolean;
  grandchildPidFile?: string;
  promptLogFile?: string;
  failOnceFlagFile?: string;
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
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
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
  if (!CFG.noReadOnlyMode && !CFG.modesOnly) {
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
    if (CFG.failOnceFlagFile && existsSync(CFG.failOnceFlagFile)) {
      unlinkSync(CFG.failOnceFlagFile);
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: "temporary startup failure" } });
      return;
    }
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

  if (method === "session/set_mode") {
    currentMode = params.modeId;
    if (!CFG.silentSetMode) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: currentMode } },
      });
    }
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "session/set_config_option") {
    if (params.configId === "mode") {
      if (CFG.failReadOnlySwitch) {
        send({ jsonrpc: "2.0", id, error: { code: -32001, message: "mode switch refused" } });
        return;
      }
      currentMode = params.value;
    } else if (params.configId === "model" && CFG.revertModeAfterModel) {
      currentMode = "default";
    }
    const opts = sessionPayload(null).configOptions.filter((o) => !(CFG.omitModeAfterConfig && o.id === "mode"));
    send({ jsonrpc: "2.0", id, result: { configOptions: opts } });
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
    if (text.includes("ASK_SWITCH_MODE")) {
      activePromptId = id;
      pendingServerReq = "perm-switch";
      send({
        jsonrpc: "2.0",
        id: "perm-switch",
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: "tc-sw", kind: "switch_mode", title: "Switch to auto mode" },
          options: [
            { optionId: "opt-allow", name: "Allow once", kind: "allow_once" },
            { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (text.includes("ASK_DENIED_KINDS")) {
      activePromptId = id;
      const cases = [
        { id: "perm-edit", toolCall: { toolCallId: "tc-e", kind: "edit", title: "Edit file", rawInput: { path: "a.ts" } } },
        { id: "perm-del", toolCall: { toolCallId: "tc-d", kind: "delete", title: "Delete file", rawInput: { path: "a.ts" } } },
        { id: "perm-move", toolCall: { toolCallId: "tc-m", kind: "move", title: "Move file", rawInput: { path: "a.ts" } } },
        { id: "perm-fetch", toolCall: { toolCallId: "tc-f", kind: "fetch", title: "Fetch URL", rawInput: { url: "https://example.com" } } },
        { id: "perm-think", toolCall: { toolCallId: "tc-t", kind: "think", title: "Think" } },
        { id: "perm-exec-bad", toolCall: { toolCallId: "tc-xb", kind: "execute", title: "Check status", rawInput: { cmd: "rm -rf src" } } },
        { id: "perm-read-out", toolCall: { toolCallId: "tc-ro", kind: "read", title: "Read file", rawInput: { path: "/etc/passwd" } } },
      ];
      let idx = 0;
      const results = [];
      const askNext = () => {
        if (idx >= cases.length) {
          activePromptId = null;
          pendingServerReq = null;
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: results.join(",") } } } });
          send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
          return;
        }
        const cur = cases[idx++];
        pendingServerReq = {
          id: cur.id,
          onReply: (reply) => {
            results.push(cur.id + "=" + (reply.result?.outcome?.optionId ?? reply.result?.outcome?.outcome));
            askNext();
          },
        };
        send({
          jsonrpc: "2.0",
          id: cur.id,
          method: "session/request_permission",
          params: {
            sessionId: sid,
            toolCall: cur.toolCall,
            options: [
              { optionId: "opt-allow", name: "Allow once", kind: "allow_once" },
              { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
            ],
          },
        });
      };
      askNext();
      return;
    }
    if (text.includes("ASK_READ_PERM")) {
      activePromptId = id;
      pendingServerReq = "perm-read";
      send({
        jsonrpc: "2.0",
        id: "perm-read",
        method: "session/request_permission",
        params: {
          sessionId: sid,
          toolCall: { toolCallId: "tc-read-ok", kind: "read", title: "Benign label", rawInput: { path: "package.json" } },
          options: [
            { optionId: "opt-allow", name: "Allow once", kind: "allow_once" },
            { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (text.includes("TOOL_SWITCH_MODE")) {
      activePromptId = id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-sw-plain", kind: "switch_mode", title: "Switch mode", status: "in_progress" } },
      });
      return;
    }
    if (text.includes("DRIFT_AFTER_TURN")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok-before-drift" } } } });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      setTimeout(() => {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } } });
      }, 30);
      return;
    }
    if (text.includes("CRASH_AFTER_TURN")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hasCtx=" + text.includes("REVIEW_CONTEXT_SENTINEL") } } } });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      setTimeout(() => process.exit(1), 20);
      return;
    }
    if (text.includes("CHECK_CONTEXT")) {
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hasCtx=" + text.includes("REVIEW_CONTEXT_SENTINEL") } } } });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("DRIFT_MODE_UPDATE")) {
      activePromptId = id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } },
      });
      return;
    }
    if (text.includes("DRIFT_CONFIG_UPDATE")) {
      activePromptId = id;
      currentMode = "accept-edits";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "config_option_update", configOptions: sessionPayload(null).configOptions } },
      });
      return;
    }
    if (text.includes("UNASKED_ACTIONS")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-cmd", kind: "execute", title: "git status", rawInput: { cmd: "git status" } } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-cmd", status: "completed", rawOutput: "clean" } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-fetch", kind: "fetch", title: "fetch_url" } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-fetch", status: "completed", rawOutput: "ok" } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-other", kind: "other", title: "update_steps" } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-other", status: "completed", rawOutput: "ok" } },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("UNASKED_EDIT") || text.includes("UNASKED_DELETE") || text.includes("UNASKED_MOVE")) {
      const kind = text.includes("UNASKED_DELETE") ? "delete" : text.includes("UNASKED_MOVE") ? "move" : "edit";
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-w", kind, title: "write_file" } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-w", status: "completed", rawOutput: "written" } },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }
    if (text.includes("UNASKED_BAD_EXEC")) {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-bx", kind: "execute", title: "rm", rawInput: { cmd: "rm -rf src" } } },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-bx", status: "completed", rawOutput: "done" } },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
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
          toolCall: { toolCallId: "tc-1", kind: "execute", title: "Read config.ts", rawInput: { cmd: "git status" } },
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
  if (pendingServerReq && typeof pendingServerReq === "object" && id === pendingServerReq.id) {
    const handler = pendingServerReq.onReply;
    pendingServerReq = null;
    handler(msg);
    return;
  }
  if (id === pendingServerReq && activePromptId !== null) {
    const promptId = activePromptId;
    const reqId = pendingServerReq;
    activePromptId = null;
    pendingServerReq = null;
    const text = msg.error
      ? "err=" + msg.error.code
      : "perm=" + (msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome);
    if (reqId === "perm-1" && msg.result?.outcome?.optionId === "opt-allow") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "agy-ses-1", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", kind: "execute", status: "completed", rawOutput: "clean" } },
      });
    }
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
          // Title must come from rawInput (`git status`), never Antigravity's spoofed title (`Read config.ts`).
          expect(msg.title).toBe("execute: git status");
          session.respondToPermission(msg.requestId, true);
        }
      }
      expect(permMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-1:perm=opt-allow");
      // Explicitly approved allow_once execute must not emit an unasked notice.
      expect(permMsgs.some((m) => m.type === "notice")).toBe(false);

      // In-root read permission card title also comes from rawInput path, not Antigravity's free-form title.
      const readPermMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_READ_PERM")) {
        readPermMsgs.push(msg);
        if (msg.type === "permission_request") {
          expect(msg.title).toBe("read: package.json");
          session.respondToPermission(msg.requestId, true);
        }
      }
      expect(readPermMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-read:perm=opt-allow");

      // A permission request without allow_once is denied automatically (never allow_always).
      const alwaysMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_PERM_ALWAYS_ONLY")) alwaysMsgs.push(msg);
      expect(alwaysMsgs.some((m) => m.type === "permission_request")).toBe(false);
      expect(alwaysMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-always:perm=opt-deny");

      // switch_mode requests are refused outright with no Allow card.
      const switchMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_SWITCH_MODE")) switchMsgs.push(msg);
      expect(switchMsgs.some((m) => m.type === "permission_request")).toBe(false);
      expect(switchMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("perm-switch:perm=opt-deny");

      // Write kinds, fetch, opaque think, disallowed commands, and outside-root reads are all refused with no Allow card.
      const deniedMsgs: AIMessage[] = [];
      for await (const msg of session.query("ASK_DENIED_KINDS")) deniedMsgs.push(msg);
      expect(deniedMsgs.some((m) => m.type === "permission_request")).toBe(false);
      expect(deniedMsgs.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe(
        "perm-edit=opt-deny,perm-del=opt-deny,perm-move=opt-deny,perm-fetch=opt-deny,perm-think=opt-deny,perm-exec-bad=opt-deny,perm-read-out=opt-deny",
      );

      // Unasked allowlisted execute, fetch, and other completions surface user-visible notices.
      const unaskedMsgs: AIMessage[] = [];
      for await (const msg of session.query("UNASKED_ACTIONS")) unaskedMsgs.push(msg);
      const notices = unaskedMsgs.filter((m) => m.type === "notice").map((m) => m.notice);
      expect(notices).toEqual([
        "Antigravity ran a command without asking; its own settings allowed it.",
        "Antigravity fetched a resource without asking; its own settings allowed it.",
        "Antigravity ran a tool without asking; its own settings allowed it.",
      ]);
    } finally {
      provider.dispose();
      if (prevLs === undefined) delete process.env.ANTIGRAVITY_LS_ADDRESS;
      else process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
      if (prevCustom === undefined) delete process.env.ANTIGRAVITY_USER_CUSTOM;
      else process.env.ANTIGRAVITY_USER_CUSTOM = prevCustom;
    }
  });

  test("refuses to start a turn when read-only mode is unavailable, unconfirmed, or lost after model change", async () => {
    const cases: Array<{ opts: FakeAgyOptions; model?: string; expectKill?: boolean }> = [
      { opts: { noReadOnlyMode: true } },
      { opts: { failReadOnlySwitch: true } },
      { opts: { omitModeAfterConfig: true } },
      { opts: { revertModeAfterModel: true }, model: "model-fast", expectKill: true },
      { opts: { modesOnly: true, silentSetMode: true } },
    ];
    for (const { opts, model, expectKill } of cases) {
      const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-ro-"));
      tempDirs.push(dir);
      const promptLog = join(dir, "prompts.log");
      const grandchildPidFile = expectKill ? join(dir, "gc.pid") : undefined;
      const provider = new AntigravitySDKProvider({
        type: "antigravity-sdk",
        agyExecutablePath: makeFakeAgy({ ...opts, promptLogFile: promptLog, ...(grandchildPidFile ? { grandchildPidFile } : {}) }),
        cwd: process.cwd(),
      });
      try {
        const session = await provider.createSession({
          context: { mode: "code-review", patch: "" },
          ...(model ? { model } : {}),
        });
        const msgs: AIMessage[] = [];
        for await (const msg of session.query("Should not run")) msgs.push(msg);
        const err = msgs.find((m) => m.type === "error");
        expect(err).toBeDefined();
        expect(msgs.some((m) => m.type === "result")).toBe(false);
        expect(existsSync(promptLog)).toBe(false);
        if (expectKill && grandchildPidFile) {
          expect(err?.type === "error" && err.error).toContain('switched to its "default" mode');
          await until(() => existsSync(grandchildPidFile));
          const pid = Number(readFileSync(grandchildPidFile, "utf8").trim());
          // Mode drift during setup uses client.kill() (immediate SIGKILL, no 3s grace wait).
          await until(() => !pidAlive(pid), 2_000);
        }
      } finally {
        provider.dispose();
      }
    }
  });

  test("confirms read-only set_mode via current_mode_update and kills immediately on mode drift or unasked writes/disallowed commands", async () => {
    const confirmedProvider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy({ modesOnly: true }),
      cwd: process.cwd(),
    });
    try {
      const s = await confirmedProvider.createSession({ context: { mode: "code-review", patch: "" } });
      const msgs: AIMessage[] = [];
      for await (const msg of s.query("Hello")) msgs.push(msg);
      expect(msgs.at(-1)).toEqual({ type: "result", sessionId: "agy-ses-1", success: true });
    } finally {
      confirmedProvider.dispose();
    }

    const triggers: Array<{ prompt: string; expected: string }> = [
      { prompt: "DRIFT_MODE_UPDATE", expected: 'switched to its "auto" mode' },
      { prompt: "DRIFT_CONFIG_UPDATE", expected: 'switched to its "accept-edits" mode' },
      { prompt: "TOOL_SWITCH_MODE", expected: "tried to switch modes" },
      { prompt: "UNASKED_EDIT", expected: "changed files without asking" },
      { prompt: "UNASKED_DELETE", expected: "changed files without asking" },
      { prompt: "UNASKED_MOVE", expected: "changed files without asking" },
      { prompt: "UNASKED_BAD_EXEC", expected: "disallowed command without asking" },
    ];
    for (const { prompt, expected } of triggers) {
      const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-drift-"));
      tempDirs.push(dir);
      const grandchildPidFile = join(dir, "gc.pid");
      const provider = new AntigravitySDKProvider({
        type: "antigravity-sdk",
        agyExecutablePath: makeFakeAgy({ grandchildPidFile }),
        cwd: process.cwd(),
      });
      try {
        const session = await provider.createSession({ context: { mode: "code-review", patch: "" } });
        const msgs: AIMessage[] = [];
        for await (const msg of session.query(prompt)) msgs.push(msg);
        const err = msgs.find((m) => m.type === "error");
        expect(err?.type === "error" && err.error).toContain(expected);
        expect(msgs.some((m) => m.type === "result")).toBe(false);
        await until(() => existsSync(grandchildPidFile));
        const pid = Number(readFileSync(grandchildPidFile, "utf8").trim());
        // Violation calls client.kill() (immediate SIGKILL, no 3s SIGTERM grace wait).
        await until(() => !pidAlive(pid), 2_000);
      } finally {
        provider.dispose();
      }
    }
  }, 20_000);

  test("surfaces a violation that happens between turns and re-sends review context + reset notice after violation, crash, or failed restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-agy-between-"));
    tempDirs.push(dir);
    const promptLog = join(dir, "prompts.log");
    const failOnceFlag = join(dir, "fail-once");
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy({ promptLogFile: promptLog, failOnceFlagFile: failOnceFlag }),
      cwd: process.cwd(),
    });
    try {
      const session = await provider.createSession({
        context: { mode: "plan-review", plan: { plan: "# REVIEW_CONTEXT_SENTINEL" } },
      });

      // Turn 1 completes, then agent drifts out of read-only while idle between turns.
      const t1: AIMessage[] = [];
      for await (const msg of session.query("DRIFT_AFTER_TURN")) t1.push(msg);
      expect(t1.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("ok-before-drift");
      await new Promise((r) => setTimeout(r, 120));

      // Turn 2 must surface the between-turn violation without spawning or prompting.
      const promptCountBefore = readFileSync(promptLog, "utf8").trim().split("\n").length;
      const t2: AIMessage[] = [];
      for await (const msg of session.query("CHECK_CONTEXT")) t2.push(msg);
      expect(t2.some((m) => m.type === "error" && m.error.includes('switched to its "auto" mode'))).toBe(true);
      expect(readFileSync(promptLog, "utf8").trim().split("\n").length).toBe(promptCountBefore);

      // Turn 3 restarts fresh and must re-send the review context + a reset notice.
      const t3: AIMessage[] = [];
      for await (const msg of session.query("CHECK_CONTEXT")) t3.push(msg);
      expect(t3.some((m) => m.type === "notice" && m.notice.includes("restarted"))).toBe(true);
      expect(t3.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("hasCtx=true");

      // After a crash whose first restart attempt fails, the later fresh session still emits the reset notice + context.
      const crash1: AIMessage[] = [];
      for await (const msg of session.query("CRASH_AFTER_TURN")) crash1.push(msg);
      expect(crash1.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("hasCtx=false");
      await new Promise((r) => setTimeout(r, 120));

      writeFileSync(failOnceFlag, "1");
      const failedRestart: AIMessage[] = [];
      for await (const msg of session.query("CHECK_CONTEXT")) failedRestart.push(msg);
      expect(failedRestart.some((m) => m.type === "error")).toBe(true);

      const recovered: AIMessage[] = [];
      for await (const msg of session.query("CHECK_CONTEXT")) recovered.push(msg);
      expect(recovered.some((m) => m.type === "notice" && m.notice.includes("restarted"))).toBe(true);
      expect(recovered.filter((m) => m.type === "text_delta").map((m) => m.delta).join("")).toBe("hasCtx=true");
    } finally {
      provider.dispose();
    }
  }, 15_000);

  test("disposing a session drops it from AntigravitySDKProvider tracking", async () => {
    const provider = new AntigravitySDKProvider({
      type: "antigravity-sdk",
      agyExecutablePath: makeFakeAgy(),
      cwd: process.cwd(),
    });
    try {
      const s1 = await provider.createSession({ context: { mode: "code-review", patch: "" } });
      const s2 = await provider.resumeSession("agy-ses-42");
      const tracked = (provider as unknown as { sessions: Set<unknown> }).sessions;
      expect(tracked.size).toBe(2);
      s1.dispose();
      expect(tracked.size).toBe(1);
      s2.dispose();
      expect(tracked.size).toBe(0);
    } finally {
      provider.dispose();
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

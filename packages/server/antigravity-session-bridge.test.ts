import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SESSION_BRIDGE_ERROR,
  SESSION_BRIDGE_PROVIDER_NAME,
  SessionBridgeProvider,
  sessionBridgeLabel,
  type SessionBridgeSink,
} from "@plannotator/ai/session-bridge";
import { takePullSessionBridgeConfig } from "@plannotator/ai/session-bridge-pull";
import { agentToolHostForServer, createAIRuntime } from "./ai-runtime";
import {
  AntigravitySessionBridge,
  antigravitySessionBridgeConfigFromEnv,
  createAntigravityCliSessionBridge,
  type AgentApiRunResult,
  type AgentApiRunner,
  type AntigravitySessionBridgeConfig,
} from "./antigravity-session-bridge";
import { findAntigravityAgentApiClient, runAntigravityAgentApi } from "./inbox-antigravity-wake";

const CONV_ID = "3f1c2b9a-7d4e-4f10-9a2b-6c8d0e1f2a3b";
const TOKEN = "csrf-token-for-antigravity-test-123456";

const tempDirs: string[] = [];
const activeServers: Array<{ stop: (close?: boolean) => void }> = [];

afterEach(() => {
  while (activeServers.length > 0) {
    activeServers.pop()?.stop(true);
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDataDir(): { dataDir: string; logsDir: string; transcriptPath: string } {
  const root = mkdtempSync(join(tmpdir(), "plannotator-agy-bridge-"));
  tempDirs.push(root);
  const dataDir = join(root, ".gemini", "antigravity-cli");
  const logsDir = join(dataDir, "brain", CONV_ID, ".system_generated", "logs");
  mkdirSync(logsDir, { recursive: true });
  return { dataDir, logsDir, transcriptPath: join(logsDir, "transcript_full.jsonl") };
}

function appendEntry(path: string, entry: Record<string, unknown>): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`, "utf8");
}

function startMockConversationServer(options: {
  token?: string;
  runState?: () => string;
  statusCode?: () => number;
  body?: () => Record<string, unknown>;
} = {}) {
  const expectedToken = options.token ?? TOKEN;
  const requests: Array<{ path: string; tokenOk: boolean; conversationId: unknown }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      const tokenOk = req.headers.get("x-antigravity-csrf-token") === expectedToken;
      let conversationId: unknown = null;
      try {
        conversationId = ((await req.json()) as { conversationId?: unknown }).conversationId;
      } catch {}
      requests.push({ path, tokenOk, conversationId });
      if (options.statusCode) {
        const code = options.statusCode();
        if (code !== 200) {
          return Response.json(options.body?.() ?? { code: "error" }, { status: code });
        }
      }
      if (!tokenOk) {
        return Response.json({ code: "unauthenticated" }, { status: 401 });
      }
      return Response.json(
        options.body?.() ?? {
          id: conversationId,
          state: { runState: options.runState?.() ?? "RUN_STATE_IDLE" },
        },
      );
    },
  });
  activeServers.push(server);
  return {
    address: `localhost:${server.port}`,
    port: server.port,
    requests,
    stop: () => server.stop(true),
  };
}

function makeConfig(address: string, dataDir: string): AntigravitySessionBridgeConfig {
  return {
    conversationId: CONV_ID,
    address,
    token: TOKEN,
    dataDir,
  };
}

function collectSink() {
  const deltas: string[] = [];
  const tools: string[] = [];
  let doneAnswer: string | undefined;
  let errorResult: { code: string; message?: string } | undefined;
  let resolveSettled!: () => void;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const sink: SessionBridgeSink = {
    delta: (text) => deltas.push(text),
    tool: (name) => tools.push(name),
    done: (answer) => {
      doneAnswer = answer;
      resolveSettled();
    },
    error: (code, message) => {
      errorResult = { code, message };
      resolveSettled();
    },
  };
  return {
    sink,
    settled,
    deltas,
    tools,
    done: () => doneAnswer,
    error: () => errorResult,
  };
}

describe("antigravitySessionBridgeConfigFromEnv", () => {
  test("extracts valid Antigravity env vars and normalizes conversation ID", () => {
    const config = antigravitySessionBridgeConfigFromEnv(
      {
        ANTIGRAVITY_CONVERSATION_ID: CONV_ID.toUpperCase(),
        ANTIGRAVITY_LS_ADDRESS: "localhost:51234",
        ANTIGRAVITY_CSRF_TOKEN: TOKEN,
        ANTIGRAVITY_APP_DATA_DIR: "/tmp/custom-agy",
        ANTIGRAVITY_AGENTAPI_EXE: "/tmp/bin/agentapi",
      },
      { homeDir: "/tmp/home" },
    );
    expect(config).toEqual({
      conversationId: CONV_ID,
      address: "localhost:51234",
      token: TOKEN,
      dataDir: "/tmp/custom-agy",
      agentApiExe: "/tmp/bin/agentapi",
    });
  });

  test("defaults dataDir to ~/.gemini/antigravity-cli when ANTIGRAVITY_APP_DATA_DIR is absent", () => {
    const config = antigravitySessionBridgeConfigFromEnv(
      {
        ANTIGRAVITY_CONVERSATION_ID: CONV_ID,
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:51234",
        ANTIGRAVITY_CSRF_TOKEN: TOKEN,
      },
      { homeDir: "/tmp/home" },
    );
    expect(config?.dataDir).toBe(join("/tmp/home", ".gemini", "antigravity-cli"));
  });

  test("rejects missing, non-loopback, or malformed Antigravity env vars", () => {
    expect(antigravitySessionBridgeConfigFromEnv({})).toBeUndefined();
    expect(
      antigravitySessionBridgeConfigFromEnv({
        ANTIGRAVITY_CONVERSATION_ID: "not-a-uuid",
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:51234",
        ANTIGRAVITY_CSRF_TOKEN: TOKEN,
      }),
    ).toBeUndefined();
    expect(
      antigravitySessionBridgeConfigFromEnv({
        ANTIGRAVITY_CONVERSATION_ID: CONV_ID,
        ANTIGRAVITY_LS_ADDRESS: "evil.example:51234",
        ANTIGRAVITY_CSRF_TOKEN: TOKEN,
      }),
    ).toBeUndefined();
    expect(
      antigravitySessionBridgeConfigFromEnv({
        ANTIGRAVITY_CONVERSATION_ID: CONV_ID,
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:51234",
        ANTIGRAVITY_CSRF_TOKEN: "bad token with spaces",
      }),
    ).toBeUndefined();
  });
});

describe("AntigravitySessionBridge status and metadata fallback", () => {
  test("maps GetConversation runState to ready, busy, and gone", async () => {
    let runState = "RUN_STATE_IDLE";
    let statusCode = 200;
    const server = startMockConversationServer({
      runState: () => runState,
      statusCode: () => statusCode,
    });
    const { dataDir } = makeTempDataDir();
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
    });

    expect(await bridge.refresh()).toBe("ready");
    expect(server.requests[0]).toEqual({
      path: "/product.v1.ConversationService/GetConversation",
      tokenOk: true,
      conversationId: CONV_ID,
    });

    runState = "RUN_STATE_RUNNING";
    expect(await bridge.refresh()).toBe("busy");

    statusCode = 401;
    expect(await bridge.refresh()).toBe("gone");
    bridge.dispose();
  });

  test("falls back to agentapi get-conversation-metadata when GetConversation is unimplemented", async () => {
    const server = startMockConversationServer({
      statusCode: () => 404,
      body: () => ({ code: "unimplemented" }),
    });
    const { dataDir, transcriptPath } = makeTempDataDir();
    // Completed prior turn proves the conversation is idle in fallback mode.
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Prior reply." });
    const calls: string[][] = [];
    const runner: AgentApiRunner = async (command, opts): Promise<AgentApiRunResult> => {
      calls.push([...command]);
      expect(opts.env.ANTIGRAVITY_CSRF_TOKEN).toBe(TOKEN);
      expect(opts.env.ANTIGRAVITY_LS_ADDRESS).toBe(server.address);
      return {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
        stderr: "",
      };
    };
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
    });
    expect(await bridge.refresh()).toBe("ready");
    expect(calls).toEqual([["fake-agentapi", "get-conversation-metadata", CONV_ID]]);
    bridge.dispose();
  });

  test("treats 3xx redirect as gone and does not follow it", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 307, headers: { location: "http://127.0.0.1:9/evil" } }),
    });
    activeServers.push(server);
    const { dataDir } = makeTempDataDir();
    const bridge = new AntigravitySessionBridge(makeConfig(`localhost:${server.port}`, dataDir), {
      agentApiClient: ["fake-agentapi"],
    });
    expect(await bridge.refresh()).toBe("gone");
    bridge.dispose();
  });

  test("falls back to get-conversation-metadata when GetConversation body exceeds size cap", async () => {
    const server = startMockConversationServer({
      body: () => ({ id: CONV_ID, state: { runState: "RUN_STATE_IDLE" }, padding: "x".repeat(4096) }),
    });
    const { dataDir, transcriptPath } = makeTempDataDir();
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Prior reply." });
    let metadataCalled = false;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      maxConversationBytes: 256,
      runAgentApi: async (command) => {
        if (command[1] === "get-conversation-metadata") metadataCalled = true;
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      },
    });
    expect(await bridge.refresh()).toBe("ready");
    expect(metadataCalled).toBe(true);
    bridge.dispose();
  });

  test("metadata fallback treats a huge unparseable trailing transcript entry (>128 KiB) as busy", async () => {
    const server = startMockConversationServer({
      body: () => ({ id: CONV_ID, state: { runState: "RUN_STATE_IDLE" }, padding: "x".repeat(4096) }),
    });
    const { dataDir, transcriptPath } = makeTempDataDir();
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Earlier." });
    appendEntry(transcriptPath, { source: "MODEL", type: "GENERIC", status: "DONE", content: "y".repeat(150 * 1024) });

    let sendCalled = false;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      maxConversationBytes: 256,
      runAgentApi: async (command) => {
        if (command[1] === "send-message") sendCalled = true;
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      },
    });
    expect(await bridge.refresh()).toBe("busy");
    const collected = collectSink();
    bridge.ask({ askId: "a-huge-tail", text: "Should not send", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;
    expect(sendCalled).toBe(false);
    expect(collected.error()?.code).toBe("busy");
    bridge.dispose();
  });

  test("metadata fallback refuses ask when no transcript file exists to prove idle state", async () => {
    const server = startMockConversationServer({
      statusCode: () => 404,
      body: () => ({ code: "unimplemented" }),
    });
    const { dataDir } = makeTempDataDir();
    let sendCalled = false;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: async (command) => {
        if (command[1] === "send-message") sendCalled = true;
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      },
    });
    const collected = collectSink();
    bridge.ask({ askId: "a-no-transcript", text: "Should not send", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;
    expect(sendCalled).toBe(false);
    expect(collected.error()?.code).toBe("failed");
    bridge.dispose();
  });

  test("oversized GetConversation infers busy from open transcript turn and refuses ask without sending", async () => {
    const server = startMockConversationServer({
      body: () => ({ id: CONV_ID, state: { runState: "RUN_STATE_RUNNING" }, padding: "x".repeat(4096) }),
    });
    const { dataDir, transcriptPath } = makeTempDataDir();
    // An active turn in the transcript (tool call still open, no final non-tool response).
    appendEntry(transcriptPath, { source: "USER", type: "USER_INPUT", status: "DONE", content: "Run tests" });
    appendEntry(transcriptPath, {
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [{ name: "run_command" }],
    });

    let sendCalled = false;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      maxConversationBytes: 256,
      runAgentApi: async (command) => {
        if (command[1] === "send-message") sendCalled = true;
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      },
    });

    expect(await bridge.refresh()).toBe("busy");
    const collected = collectSink();
    bridge.ask({ askId: "a-busy-fallback", text: "Should not send", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(sendCalled).toBe(false);
    expect(collected.error()).toEqual({ code: "busy", message: undefined });
    // Second probe reuses metadata fallback directly instead of re-fetching oversized GetConversation.
    expect(server.requests.length).toBe(1);
    bridge.dispose();
  });

  test("settles after idleGracePolls when a turn ends on a planner response with tool_calls", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      appendEntry(transcriptPath, {
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Checking the file now.",
        tool_calls: [{ name: "read_file" }],
      });
      setTimeout(() => {
        runState = "RUN_STATE_IDLE";
      }, 20);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 10,
      idleGracePolls: 2,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a-tool-end", text: "Inspect file", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.tools).toEqual(["read_file"]);
    expect(collected.done()).toBe("Checking the file now.");
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  test("settles a fast tool-ending turn even when RUN_STATE_RUNNING is never observed between polls", async () => {
    const server = startMockConversationServer({ runState: () => "RUN_STATE_IDLE" });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      appendEntry(transcriptPath, {
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Fast tool response.",
        tool_calls: [{ name: "read_file" }],
      });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 10,
      idleGracePolls: 2,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a-fast-tool-end", text: "Fast turn", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.done()).toBe("Fast tool response.");
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  test("fallback mode does not cut off a long-running tool turn after fallbackQuietMs and settles once the final answer arrives", async () => {
    const server = startMockConversationServer({
      body: () => ({ id: CONV_ID, state: { runState: "RUN_STATE_IDLE" }, padding: "x".repeat(4096) }),
    });
    const { dataDir, transcriptPath } = makeTempDataDir();
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Prior completed turn." });

    let fakeNow = Date.now();
    const runner: AgentApiRunner = async (command) => {
      if (command[1] === "get-conversation-metadata") {
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      }
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      appendEntry(transcriptPath, {
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Running tests...",
        tool_calls: [{ name: "run_command" }],
      });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      maxConversationBytes: 256,
      runAgentApi: runner,
      pollMs: 10,
      fallbackQuietMs: 50,
      now: () => fakeNow,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a-fallback-tool-wait", text: "Run the test suite", mode: "turn" }, collected.sink, new AbortController().signal);
    await Bun.sleep(40);
    // Advance clock well past fallbackQuietMs while the tool call is still in flight.
    fakeNow += 60_000;
    await Bun.sleep(50);
    expect(collected.done()).toBeUndefined();
    expect(collected.error()).toBeUndefined();

    // Once the tool completes and the final non-tool answer lands, the turn settles cleanly.
    appendEntry(transcriptPath, {
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      content: "All tests passed.",
    });
    await collected.settled;
    expect(collected.done()).toBe("Running tests...\n\nAll tests passed.");
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  /** agy's CLI: no GetConversation, so the transcript alone says when a turn is over. `send` is what agy writes as a question goes in. */
  function cliConversation(send: (path: string, text: string) => void) {
    const server = startMockConversationServer({ statusCode: () => 404 });
    const { dataDir, transcriptPath } = makeTempDataDir();
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Prior completed turn." });
    const clock = { now: Date.now() };
    let looks = 0;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: async (command) => {
        const asked = command[1] === "get-conversation-metadata";
        if (asked) looks++;
        else send(transcriptPath, command[3]!);
        return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: asked ? { conversationMetadata: {} } : { sendMessage: {} } }), stderr: "" };
      },
      pollMs: 5,
      fallbackQuietMs: 50,
      now: () => clock.now,
    });
    const collected = collectSink();
    return {
      transcriptPath,
      collected,
      bridge,
      ask: () => bridge.ask({ askId: "a-cli", text: "Explain it at length", mode: "turn" }, collected.sink, new AbortController().signal),
      /** A minute passes with nothing written, and the bridge has looked at the conversation in it. */
      quietMinute: async () => {
        await Bun.sleep(30);
        const before = looks;
        clock.now += 60_000;
        while (looks < before + 1 && !collected.error()) await Bun.sleep(5);
        await Bun.sleep(30);
      },
    };
  }

  test("an answer agy writes in one piece after a long quiet is the answer, not a failure", async () => {
    const t = cliConversation((path, text) => appendEntry(path, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text }));
    t.ask();
    await t.quietMinute();
    await t.quietMinute();
    expect(t.collected.error()).toBeUndefined();
    appendEntry(t.transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "The long answer." });
    await t.collected.settled;
    expect(t.collected.done()).toBe("The long answer.");
    t.bridge.dispose();
  });

  test("a question asked while agy still writes waits for its turn", async () => {
    const t = cliConversation(() => {});
    appendEntry(t.transcriptPath, { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Write a story" });
    // Quiet for a while: agy looks idle, but is still writing the story.
    utimesSync(t.transcriptPath, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    t.ask();
    await t.quietMinute();
    await t.quietMinute();
    expect(t.collected.error()).toBeUndefined();
    appendEntry(t.transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "The story." });
    appendEntry(t.transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "Explain it at length" });
    appendEntry(t.transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "The answer." });
    await t.collected.settled;
    expect(t.collected.done()).toBe("The answer.");
    t.bridge.dispose();
  });

  test.each([
    ["answer", { type: "PLANNER_RESPONSE", content: "Half an ans" }],
    ["tool step", { type: "GENERIC", content: "Step was canceled" }],
  ])("a question the person stops inside agy ends in the page (%s)", async (_what, entry) => {
    const t = cliConversation((path, text) => {
      appendEntry(path, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text });
      appendEntry(path, { source: "MODEL", status: "CANCELED", ...entry });
    });
    t.ask();
    await t.quietMinute();
    await t.collected.settled;
    expect(t.collected.error()?.message).toBe("The question was stopped in Antigravity.");
    t.bridge.dispose();
  });

  test("transient unknown status probes keep previous status until maxUnknownProbes consecutive misses", async () => {
    let statusCode = 200;
    const server = startMockConversationServer({ statusCode: () => statusCode });
    const { dataDir } = makeTempDataDir();
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      maxUnknownProbes: 3,
    });
    expect(await bridge.refresh()).toBe("ready");

    statusCode = 500;
    expect(await bridge.refresh()).toBe("ready");
    expect(await bridge.refresh()).toBe("ready");
    expect(await bridge.refresh()).toBe("gone");
    bridge.dispose();
  });
});

describe("AntigravitySessionBridge ask, streaming, busy, and takeover", () => {
  test("sends message via agentapi, streams tool calls and final answer from transcript_full.jsonl", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    // Seed an earlier turn that must be ignored.
    appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "old prompt" });
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "old answer" });

    const sentPayloads: Array<{ cmd: string[]; env: Record<string, string> }> = [];
    const runner: AgentApiRunner = async (command, opts) => {
      sentPayloads.push({ cmd: [...command], env: { ...opts.env } });
      runState = "RUN_STATE_RUNNING";
      const text = command[3]!;
      appendEntry(transcriptPath, {
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        content: `<SYSTEM_MESSAGE>\n[Message] content=${text}\n</SYSTEM_MESSAGE>`,
      });
      setTimeout(() => {
        appendEntry(transcriptPath, {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          tool_calls: [{ name: "read_file", args: { Path: "a.ts" } }],
        });
      }, 20);
      setTimeout(() => {
        appendEntry(transcriptPath, {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "The function validates loopback addresses.",
        });
        runState = "RUN_STATE_IDLE";
      }, 50);
      return {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify({ response: { sendMessage: { recipientId: CONV_ID, content: text } } }),
        stderr: "",
      };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a1", text: "What does antigravityLoopbackAddress do?", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(sentPayloads.length).toBe(1);
    expect(sentPayloads[0]!.cmd).toEqual(["fake-agentapi", "send-message", CONV_ID, "What does antigravityLoopbackAddress do?"]);
    expect(sentPayloads[0]!.env.ANTIGRAVITY_CSRF_TOKEN).toBe(TOKEN);
    expect(collected.tools).toEqual(["read_file"]);
    expect(collected.deltas).toEqual(["The function validates loopback addresses."]);
    expect(collected.done()).toBe("The function validates loopback addresses.");
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  test("refuses ask with busy when conversation is RUN_STATE_RUNNING and does not send", async () => {
    const server = startMockConversationServer({ runState: () => "RUN_STATE_RUNNING" });
    const { dataDir } = makeTempDataDir();
    let sendCalled = false;
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: async () => {
        sendCalled = true;
        return { exitCode: 0, timedOut: false, stdout: "{}", stderr: "" };
      },
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a2", text: "Hello?", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(sendCalled).toBe(false);
    expect(collected.error()).toEqual({ code: "busy", message: undefined });
    bridge.dispose();
  });

  test("settles taken_over when a USER prompt enters mid-turn before a final answer", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      const text = command[3]!;
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text });
      setTimeout(() => {
        appendEntry(transcriptPath, {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Checking the file first.",
          tool_calls: [{ name: "read_file" }],
        });
        appendEntry(transcriptPath, {
          source: "USER",
          type: "USER_INPUT",
          status: "DONE",
          content: "Actually stop and do something else",
        });
        appendEntry(transcriptPath, {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Sure, doing the new user task instead.",
        });
        runState = "RUN_STATE_IDLE";
      }, 25);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a3", text: "Explain line 10", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.deltas).toEqual(["Checking the file first."]);
    expect(collected.done()).toBeUndefined();
    expect(collected.error()?.code).toBe("taken_over");
    bridge.dispose();
  });

  test("settles done if a completed non-tool answer finished before a later USER prompt", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      const text = command[3]!;
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text });
      appendEntry(transcriptPath, {
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "Complete answer before user follow-up.",
      });
      appendEntry(transcriptPath, {
        source: "USER",
        type: "USER_INPUT",
        status: "DONE",
        content: "Thanks, next task",
      });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a4", text: "Quick question", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.done()).toBe("Complete answer before user follow-up.");
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  test("aborting stops local listening without failing as gone", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 25,
    });
    const abort = new AbortController();
    const collected = collectSink();
    bridge.ask({ askId: "a5", text: "Long question", mode: "turn" }, collected.sink, abort.signal);
    setTimeout(() => abort.abort(), 40);
    await collected.settled;

    expect(collected.error()?.code).toBe("aborted");
    bridge.dispose();
  });

  test("stops at the end of our turn so a later SYSTEM_MESSAGE turn never leaks into the answer", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      const text = command[3]!;
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text });
      appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Only our turn's answer." });
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "Background task finished" });
      appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Unrelated later turn text." });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a6", text: "Question before background notice", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.done()).toBe("Only our turn's answer.");
    expect(collected.deltas).toEqual(["Only our turn's answer."]);
    expect(collected.error()).toBeUndefined();
    bridge.dispose();
  });

  test("reads from transcript.jsonl when transcript_full.jsonl is absent and works with metadata fallback", async () => {
    const server = startMockConversationServer({
      statusCode: () => 404,
      body: () => ({ code: "unimplemented" }),
    });
    const { dataDir, logsDir } = makeTempDataDir();
    const compactTranscript = join(logsDir, "transcript.jsonl");
    appendEntry(compactTranscript, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Prior reply." });

    const runner: AgentApiRunner = async (command) => {
      if (command[1] === "get-conversation-metadata") {
        return {
          exitCode: 0,
          timedOut: false,
          stdout: JSON.stringify({ response: { conversationMetadata: { metadata: { rootConversationId: CONV_ID } } } }),
          stderr: "",
        };
      }
      const text = command[3]!;
      appendEntry(compactTranscript, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: text });
      setTimeout(() => {
        appendEntry(compactTranscript, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Answer from compact transcript." });
      }, 20);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a7", text: "Compact transcript question", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.done()).toBe("Answer from compact transcript.");
    bridge.dispose();
  });

  test("fails early when turn goes running then idle without recording the question in transcript", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir } = makeTempDataDir();

    const runner: AgentApiRunner = async () => {
      runState = "RUN_STATE_RUNNING";
      setTimeout(() => {
        runState = "RUN_STATE_IDLE";
      }, 25);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 10,
      idleGracePolls: 2,
    });
    const collected = collectSink();
    bridge.ask({ askId: "a8", text: "Unrecorded prompt", mode: "turn" }, collected.sink, new AbortController().signal);
    await collected.settled;

    expect(collected.error()?.code).toBe("failed");
    expect(collected.error()?.message).toContain("without recording the question");
    bridge.dispose();
  });
});

describe("createAntigravityCliSessionBridge selection rules", () => {
  test("attaches only for antigravity origin with valid env, no outer pull bridge, and not a print run", () => {
    const server = startMockConversationServer({ runState: () => "RUN_STATE_IDLE" });
    const { dataDir } = makeTempDataDir();
    const validEnv = {
      ANTIGRAVITY_CONVERSATION_ID: CONV_ID,
      ANTIGRAVITY_LS_ADDRESS: server.address,
      ANTIGRAVITY_CSRF_TOKEN: TOKEN,
      ANTIGRAVITY_APP_DATA_DIR: dataDir,
    };

    // Outer pull bridge takes precedence.
    expect(
      createAntigravityCliSessionBridge({
        origin: "antigravity",
        hasOuterPullBridge: true,
        env: validEnv,
        isPrintRun: () => false,
      }),
    ).toBeUndefined();

    // Non-antigravity origin (e.g. Claude Code inside agy shell) is skipped.
    expect(
      createAntigravityCliSessionBridge({
        origin: "claude-code",
        hasOuterPullBridge: false,
        env: validEnv,
        isPrintRun: () => false,
      }),
    ).toBeUndefined();

    // Print run (`agy -p`) is skipped.
    expect(
      createAntigravityCliSessionBridge({
        origin: "antigravity",
        hasOuterPullBridge: false,
        env: validEnv,
        isPrintRun: () => true,
      }),
    ).toBeUndefined();

    // Valid Antigravity launch attaches an AntigravitySessionBridge.
    const bridge = createAntigravityCliSessionBridge({
      origin: "antigravity",
      hasOuterPullBridge: false,
      env: validEnv,
      isPrintRun: () => false,
      bridgeOptions: { agentApiClient: ["fake-agentapi"] },
    });
    expect(bridge).toBeDefined();
    expect(bridge?.host).toBe("antigravity");
    bridge?.dispose();
  });
});

describe("Antigravity session bridge integration with AI runtime and pull bridge", () => {
  test("registers as default Ask this session provider with Antigravity label and no agentToolHost", async () => {
    const server = startMockConversationServer({ runState: () => "RUN_STATE_IDLE" });
    const { dataDir } = makeTempDataDir();
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
    });
    await bridge.refresh();

    expect(sessionBridgeLabel("antigravity")).toBe("Ask this session · Antigravity");
    expect(agentToolHostForServer(bridge)).toBeUndefined();

    const runtime = await createAIRuntime({
      sessionBridge: bridge,
      getServerPort: () => 4321,
      localHostname: null,
    });
    try {
      const capRes = await runtime.endpoints["/api/ai/capabilities"](
        new Request("http://127.0.0.1:4321/api/ai/capabilities", { headers: { host: "127.0.0.1:4321" } }),
      );
      expect(capRes.status).toBe(200);
      const caps = (await capRes.json()) as {
        defaultProvider: string;
        providers: Array<{ id: string; label?: string; sessionBridge?: { host: string; status: string; interruptible?: false } }>;
      };
      expect(caps.defaultProvider).toBe(SESSION_BRIDGE_PROVIDER_NAME);
      expect(caps.providers[0]).toMatchObject({
        id: SESSION_BRIDGE_PROVIDER_NAME,
        label: "Ask this session · Antigravity",
        sessionBridge: { host: "antigravity", status: "ready", interruptible: false },
      });
    } finally {
      runtime.dispose();
    }
  });

  test("pull bridge config accepts PLANNOTATOR_SESSION_BRIDGE_HOST=antigravity", () => {
    const env: Record<string, string | undefined> = {
      PLANNOTATOR_SESSION_BRIDGE_TOKEN: "a".repeat(40),
      PLANNOTATOR_SESSION_BRIDGE_HOST: "antigravity",
      PLANNOTATOR_SESSION_BRIDGE_MODES: "turn",
    };
    const parsed = takePullSessionBridgeConfig(env);
    expect(parsed).toEqual({
      token: "a".repeat(40),
      host: "antigravity",
      modes: { turn: true, transient: false },
    });
    expect(env.PLANNOTATOR_SESSION_BRIDGE_TOKEN).toBeUndefined();
  });

  test("SessionBridgeProvider waits when busyPolicy=wait until Antigravity returns to idle", async () => {
    let runState = "RUN_STATE_RUNNING";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();

    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      setTimeout(() => {
        appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Answered after waiting." });
        runState = "RUN_STATE_IDLE";
      }, 30);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };

    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 15,
      refreshThrottleMs: 15,
    });
    await bridge.refresh();
    const provider = new SessionBridgeProvider(bridge, { pollIntervalMs: 20 });
    const session = await provider.createSession({
      context: { mode: "annotate", annotate: { content: "# Doc", filePath: "doc.md" } },
    });

    // Without busyPolicy, returns agent_busy immediately.
    const firstMessages: Array<{ type: string; code?: string }> = [];
    for await (const msg of session.query("First try")) {
      firstMessages.push({ type: msg.type, code: "code" in msg ? msg.code : undefined });
    }
    expect(firstMessages).toEqual([{ type: "error", code: SESSION_BRIDGE_ERROR.agentBusy }]);

    // With busyPolicy="wait", transitions to idle and answers.
    setTimeout(() => {
      runState = "RUN_STATE_IDLE";
    }, 60);
    const secondMessages: Array<{ type: string; status?: string; result?: string }> = [];
    for await (const msg of session.query("Second try", { busyPolicy: "wait" })) {
      secondMessages.push({
        type: msg.type,
        status: "status" in msg ? msg.status : undefined,
        result: "result" in msg ? msg.result : undefined,
      });
    }
    expect(secondMessages.some((m) => m.type === "status" && m.status === "waiting")).toBe(true);
    expect(secondMessages.some((m) => m.type === "result" && m.result === "Answered after waiting.")).toBe(true);
    bridge.dispose();
  });

  test("falls back to get-conversation-metadata on plain-text 404 (agy CLI 1.6.3) while Connect not_found returns gone", async () => {
    const { dataDir, transcriptPath } = makeTempDataDir();
    appendEntry(transcriptPath, { source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "Ready." });

    let mode: "plain404" | "connectNotFound" = "plain404";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        mode === "plain404"
          ? new Response("404 page not found\n", { status: 404, headers: { "Content-Type": "text/plain" } })
          : Response.json({ code: "not_found", message: "conversation gone" }, { status: 404 }),
    });
    activeServers.push(server);

    const metadataCalls: string[][] = [];
    const runner: AgentApiRunner = async (command) => {
      metadataCalls.push([...command]);
      return {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify({ response: { conversationMetadata: { metadata: {} } } }),
        stderr: "",
      };
    };

    const cliBridge = new AntigravitySessionBridge(makeConfig(`localhost:${server.port}`, dataDir), {
      agentApiClient: ["agy.exe", "agentapi"],
      runAgentApi: runner,
    });
    expect(await cliBridge.refresh()).toBe("ready");
    expect(metadataCalls).toHaveLength(1);
    expect(metadataCalls[0]).toEqual(["agy.exe", "agentapi", "get-conversation-metadata", CONV_ID]);
    cliBridge.dispose();

    mode = "connectNotFound";
    const goneBridge = new AntigravitySessionBridge(makeConfig(`localhost:${server.port}`, dataDir), {
      agentApiClient: ["agy.exe", "agentapi"],
      runAgentApi: runner,
    });
    expect(await goneBridge.refresh()).toBe("gone");
    goneBridge.dispose();
  });

  test("shared agentapi client resolution appends agentapi for agy.exe/language_server.exe and strips session env on send", async () => {
    const { dataDir } = makeTempDataDir();
    const fakeHome = join(dataDir, "..", "..");
    const agyExe = join(fakeHome, "agy.exe");
    const lsExe = join(fakeHome, "language_server.exe");
    const standaloneExe = join(fakeHome, "agentapi.exe");
    writeFileSync(agyExe, "");
    writeFileSync(lsExe, "");
    writeFileSync(standaloneExe, "");

    let capturedEnv: Readonly<Record<string, string>> | undefined;
    let capturedCleanEnv: boolean | undefined;
    const env = {
      platform: "win32" as const,
      homeDir: fakeHome,
      env: {
        PATH: "",
        HOME: fakeHome,
        ANTIGRAVITY_CONVERSATION_ID: CONV_ID,
        ANTIGRAVITY_ROOT_CONVERSATION_ID: CONV_ID,
        ANTIGRAVITY_AGENT: "1",
        KEEP_ME: "yes",
      },
      which: () => null,
      run: async (_argv: readonly string[], opts: { env?: Readonly<Record<string, string>>; cleanEnv?: boolean }) => {
        capturedEnv = opts.env;
        capturedCleanEnv = opts.cleanEnv;
        return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
      },
    };

    expect(findAntigravityAgentApiClient(env, { dataDir, agentApiExe: agyExe, appClients: [] })).toEqual([agyExe, "agentapi"]);
    expect(findAntigravityAgentApiClient(env, { dataDir, agentApiExe: lsExe, appClients: [] })).toEqual([lsExe, "agentapi"]);
    expect(findAntigravityAgentApiClient(env, { dataDir, agentApiExe: standaloneExe, appClients: [] })).toEqual([standaloneExe]);

    await runAntigravityAgentApi(
      env,
      { address: "localhost:54008", token: TOKEN, dataDir, agentApiExe: agyExe },
      ["send-message", CONV_ID, "hello"],
      { timeoutMs: 5_000, appClients: [], stripSessionEnv: true },
    );
    expect(capturedCleanEnv).toBe(true);
    expect(capturedEnv?.ANTIGRAVITY_LS_ADDRESS).toBe("localhost:54008");
    expect(capturedEnv?.ANTIGRAVITY_CSRF_TOKEN).toBe(TOKEN);
    expect(capturedEnv?.KEEP_ME).toBe("yes");
    expect(capturedEnv?.ANTIGRAVITY_CONVERSATION_ID).toBeUndefined();
    expect(capturedEnv?.ANTIGRAVITY_ROOT_CONVERSATION_ID).toBeUndefined();
    expect(capturedEnv?.ANTIGRAVITY_AGENT).toBeUndefined();
  });

  test("settles taken_over on USER_EXPLICIT entry from agy 1.6.3 transcript", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();
    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      setTimeout(() => {
        appendEntry(transcriptPath, { source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "Never mind" });
        runState = "RUN_STATE_IDLE";
      }, 20);
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 10,
    });
    const sink = collectSink();
    bridge.ask({ askId: "a1", text: "What does app.ts do?", mode: "turn" }, sink.sink, new AbortController().signal);
    await sink.settled;
    expect(sink.error()?.code).toBe("taken_over");
    bridge.dispose();
  });

  test("detach() aborts an active ask and marks the bridge gone", async () => {
    let runState = "RUN_STATE_IDLE";
    const server = startMockConversationServer({ runState: () => runState });
    const { dataDir, transcriptPath } = makeTempDataDir();
    const runner: AgentApiRunner = async (command) => {
      runState = "RUN_STATE_RUNNING";
      appendEntry(transcriptPath, { source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: command[3]! });
      return { exitCode: 0, timedOut: false, stdout: JSON.stringify({ response: { sendMessage: {} } }), stderr: "" };
    };
    const bridge = new AntigravitySessionBridge(makeConfig(server.address, dataDir), {
      agentApiClient: ["fake-agentapi"],
      runAgentApi: runner,
      pollMs: 10,
    });
    const sink = collectSink();
    bridge.ask({ askId: "a-detach", text: "Will be detached", mode: "turn" }, sink.sink, new AbortController().signal);
    await Bun.sleep(25);
    bridge.detach();
    await sink.settled;
    expect(sink.error()?.code).toBe("aborted");
    expect(bridge.status()).toBe("gone");
  });
});

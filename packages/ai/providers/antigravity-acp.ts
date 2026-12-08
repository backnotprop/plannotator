/**
 * Antigravity provider (registered as "antigravity-sdk"): Ask AI answered by
 * the user's installed `agy` CLI over Agent Client Protocol (ACP) stdio.
 *
 * Keeps one `agy acp --sandbox` process per Ask AI session for fast multi-turn
 * follow-ups and native `session/cancel`. Sessions run in ACP `plan` mode
 * (read-only) with parent `ANTIGRAVITY_*` env vars stripped so a child `agy`
 * never inherits an enclosing Antigravity session's language-server or identity.
 *
 * Written with node:child_process so one file serves both the Bun server and
 * the Pi (Node) extension.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { effortList, type CatalogModel } from "@plannotator/core/model-catalog";
import { BaseSession } from "../base-session.ts";
import { buildEffectivePrompt, buildSystemPrompt } from "../context.ts";
import { registerProviderFactory } from "../provider.ts";
import type {
  AIMessage,
  AIPermissionRequestMessage,
  AIProvider,
  AIProviderCapabilities,
  AntigravitySDKConfig,
  CreateSessionOptions,
} from "../types.ts";
import { askAiChildEnv, withoutAntigravityEnv } from "./ask-ai-env.ts";
import { guardChildStreams, toChildError, writeChildLine } from "./child-io.ts";
import {
  buildWindowsCommandScriptSpawnCommand,
  killWindowsProcessTree,
  resolveWindowsCommandShim,
} from "./command-path.ts";

const PROVIDER_NAME = "antigravity-sdk";
const PROCESS_LABEL = "Antigravity ACP";
const ACP_PROTOCOL_VERSION = 1;
const ACP_INIT_PARAMS: RpcRecord = {
  protocolVersion: ACP_PROTOCOL_VERSION,
  clientInfo: { name: "plannotator", version: "1.0.0" },
  clientCapabilities: {},
};
const DISCOVERY_TIMEOUT_MS = 10_000;
const RPC_TIMEOUT_MS = 30_000;
const STDERR_TAIL_CHARS = 4000;

type RpcRecord = Record<string, unknown>;

interface AcpPermissionOption {
  optionId?: string;
  kind?: string;
}

interface AcpConfigOption {
  id?: string;
  category?: string;
  type?: string;
  currentValue?: unknown;
  options?: Array<{ value?: string; name?: string }>;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** Build Plannotator's model catalog from an ACP `session/new` result. */
export function antigravityCatalogFromSession(result: RpcRecord | undefined): CatalogModel[] {
  if (!result) return [];
  const configOptions = Array.isArray(result.configOptions)
    ? (result.configOptions as AcpConfigOption[])
    : [];
  const modelsObj = result.models as {
    availableModels?: Array<{ modelId?: string; name?: string }>;
    currentModelId?: string;
  } | undefined;
  const availableIds = new Set(
    (modelsObj?.availableModels ?? [])
      .map((m) => m.modelId)
      .filter((id): id is string => typeof id === "string" && !!id),
  );

  const modelSelect = configOptions.find(
    (o) => o.type === "select" && (o.category === "model" || o.id === "model"),
  );
  const effortSelect = configOptions.find(
    (o) => o.type === "select" && (o.category === "thought_level" || o.id === "thought_level"),
  );

  if (modelSelect?.options?.length) {
    const currentModel = typeof modelSelect.currentValue === "string" ? modelSelect.currentValue : "";
    const currentEffort = typeof effortSelect?.currentValue === "string" ? effortSelect.currentValue : "";
    const allEfforts = (effortSelect?.options ?? [])
      .map((o) => o.value)
      .filter((v): v is string => typeof v === "string" && !!v);

    const catalog: CatalogModel[] = [];
    for (const opt of modelSelect.options) {
      if (!opt.value) continue;
      const efforts = availableIds.size > 0
        ? allEfforts.filter((e) => availableIds.has(`${opt.value}-${e}`))
        : allEfforts;
      catalog.push({
        id: opt.value,
        label: opt.name?.trim() || opt.value,
        ...(opt.value === currentModel ? { default: true } : {}),
        ...(efforts.length
          ? {
              reasoningEfforts: effortList(efforts),
              ...(efforts.includes(currentEffort) ? { defaultReasoningEffort: currentEffort } : {}),
            }
          : {}),
      });
    }
    if (catalog.length > 0 && !catalog.some((m) => m.default)) catalog[0]!.default = true;
    return catalog;
  }

  // Fallback when an ACP server only exposes `models.availableModels`.
  const currentId = modelsObj?.currentModelId ?? "";
  return (modelsObj?.availableModels ?? [])
    .filter((m): m is { modelId: string; name?: string } => typeof m.modelId === "string" && !!m.modelId)
    .map((m, i) => ({
      id: m.modelId,
      label: m.name?.trim() || m.modelId,
      ...((currentId ? m.modelId === currentId : i === 0) ? { default: true } : {}),
    }));
}

function extractToolResultText(update: RpcRecord): string {
  const content = update.content;
  if (Array.isArray(content)) {
    const parts = content
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const rec = item as RpcRecord;
        const inner = rec.content as RpcRecord | undefined;
        if (typeof inner?.text === "string") return inner.text;
        if (typeof rec.text === "string") return rec.text;
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
  }
  if (typeof update.rawOutput === "string") return update.rawOutput;
  if (update.rawOutput && typeof update.rawOutput === "object") return JSON.stringify(update.rawOutput);
  return typeof update.status === "string" ? update.status : "";
}

function extractToolInfo(rec: RpcRecord): { toolName: string; toolInput: Record<string, unknown> } {
  const toolName =
    (typeof rec.name === "string" && rec.name) ||
    (typeof rec.title === "string" && rec.title) ||
    "tool";
  const input = (rec.args ?? rec.rawInput) as Record<string, unknown> | undefined;
  return { toolName, toolInput: input && typeof input === "object" ? input : {} };
}

function respondPermission(
  proc: AgyAcpProcess,
  rpcId: string | number,
  options: readonly AcpPermissionOption[],
  allow: boolean,
): void {
  const optionId = pickPermissionOption(options, allow);
  proc.respond(rpcId, {
    outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
  });
}

/** Map one ACP `session/update` payload to zero or more AIMessages. */
export function mapAcpSessionUpdate(update: RpcRecord | undefined): AIMessage[] {
  if (!update) return [];
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const content = update.content as { type?: string; text?: string } | undefined;
      return content?.type === "text" && content.text
        ? [{ type: "text_delta", delta: content.text }]
        : [];
    }
    case "tool_call": {
      const { toolName, toolInput } = extractToolInfo(update);
      return [{
        type: "tool_use",
        toolName,
        toolInput,
        toolUseId: typeof update.toolCallId === "string" ? update.toolCallId : "",
      }];
    }
    case "tool_call_update": {
      if (update.status !== "completed" && update.status !== "failed") return [];
      return [{
        type: "tool_result",
        toolUseId: typeof update.toolCallId === "string" ? update.toolCallId : "",
        result: extractToolResultText(update),
      }];
    }
    default:
      return [];
  }
}

/** Pick an ACP permission optionId matching allow/deny. */
export function pickPermissionOption(
  options: readonly AcpPermissionOption[] | undefined,
  allow: boolean,
): string | null {
  const preferred = allow ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of preferred) {
    const match = options?.find((o) => o.kind === kind && typeof o.optionId === "string");
    if (match?.optionId) return match.optionId;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Minimal ACP JSON-RPC stdio process
// ---------------------------------------------------------------------------

interface AcpHandlers {
  onNotification?: (method: string, params: RpcRecord) => void;
  onServerRequest?: (id: string | number, method: string, params: RpcRecord) => void;
}

/** One `agy acp` stdio subprocess. Exported for tests. */
export class AgyAcpProcess {
  private proc: ChildProcess | null = null;
  private buffer = "";
  private stderrTail = "";
  private nextId = 1;
  private closed = false;
  private handlers: AcpHandlers = {};
  private pending = new Map<number, {
    resolve: (value: RpcRecord) => void;
    reject: (err: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
  }>();

  start(agyPath: string, cwd: string, handlers: AcpHandlers = {}): void {
    this.handlers = handlers;
    const commandPath = resolveWindowsCommandShim(agyPath);
    const args = ["acp", "--sandbox"];
    const [file, ...rest] =
      buildWindowsCommandScriptSpawnCommand(commandPath, args) ?? [commandPath, ...args];

    const proc = spawn(file!, rest, {
      cwd,
      env: withoutAntigravityEnv(askAiChildEnv()),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = proc;

    guardChildStreams(proc, PROCESS_LABEL, (err) => this.closeAll(err));
    proc.stdout?.on("data", (chunk: Buffer) => this.readChunk(chunk.toString()));
    proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });
    proc.once("close", (code) => {
      const tail = this.stderrTail.trim().slice(-400);
      const detail = tail ? ` Stderr: ${tail}` : "";
      this.closeAll(new Error(`Antigravity ACP exited (code ${code ?? "null"}).${detail}`));
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private send(payload: RpcRecord): Error | null {
    if (this.closed || !this.proc) return new Error("Antigravity ACP process is not running.");
    return writeChildLine(
      this.proc,
      JSON.stringify(payload) + "\n",
      PROCESS_LABEL,
      (err) => this.closeAll(err),
    );
  }

  request(method: string, params: RpcRecord, timeoutMs?: number): Promise<RpcRecord> {
    if (this.closed || !this.proc) {
      return Promise.reject(new Error("Antigravity ACP process is not running."));
    }
    const id = this.nextId++;
    return new Promise<RpcRecord>((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`Antigravity ACP request "${method}" timed out.`));
          }, timeoutMs)
        : undefined;
      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer });

      const err = this.send({ jsonrpc: "2.0", id, method, params });
      if (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err);
      }
    });
  }

  notify(method: string, params: RpcRecord): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  respond(id: string | number, result: RpcRecord): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  dispose(): void {
    this.closeAll(new Error("Antigravity ACP disposed."));
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try {
      proc.stdin?.end();
    } catch {
      // Already closed.
    }
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        if (!killWindowsProcessTree(proc.pid)) proc.kill("SIGTERM");
      } catch {
        // Already exited.
      }
    }
  }

  private readChunk(text: string): void {
    this.buffer += text;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      if (!line) continue;
      let msg: RpcRecord;
      try {
        msg = JSON.parse(line) as RpcRecord;
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: RpcRecord): void {
    const hasId = msg.id !== undefined && msg.id !== null;
    const method = typeof msg.method === "string" ? msg.method : null;

    if (hasId && !method) {
      const entry = this.pending.get(msg.id as number);
      if (!entry) return;
      this.pending.delete(msg.id as number);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === "object") {
        const err = msg.error as { message?: string };
        entry.reject(new Error(err.message || "Antigravity ACP error"));
      } else {
        entry.resolve((msg.result as RpcRecord) ?? {});
      }
      return;
    }

    if (hasId && method) {
      this.handlers.onServerRequest?.(msg.id as string | number, method, (msg.params as RpcRecord) ?? {});
      return;
    }

    if (method) {
      this.handlers.onNotification?.(method, (msg.params as RpcRecord) ?? {});
    }
  }

  private closeAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class AntigravitySDKProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = {
    fork: false,
    resume: true,
    streaming: true,
    tools: true,
  };
  models?: CatalogModel[];
  modelsSource?: "fallback" | "discovered";
  toolVersion?: string;

  private config: AntigravitySDKConfig;
  private sessions = new Map<string, AntigravityACPSession>();

  constructor(config: AntigravitySDKConfig) {
    this.config = config;
  }

  private agyPath(): string {
    return this.config.agyExecutablePath ?? "agy";
  }

  async createSession(options: CreateSessionOptions): Promise<AntigravityACPSession> {
    const session = new AntigravityACPSession({
      agyExecutablePath: this.agyPath(),
      cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
      systemPrompt: options.oneShot ? options.oneShot.systemPrompt : buildSystemPrompt(options.context),
      model: options.model ?? this.config.model,
      reasoningEffort: options.reasoningEffort,
      oneShot: !!options.oneShot,
      resume: false,
    });
    this.sessions.set(session.id, session);
    return session;
  }

  async forkSession(): Promise<never> {
    throw new Error(
      "Antigravity does not support session forking. " +
        "The endpoint layer should fall back to createSession().",
    );
  }

  async resumeSession(sessionId: string): Promise<AntigravityACPSession> {
    const session = new AntigravityACPSession(
      {
        agyExecutablePath: this.agyPath(),
        cwd: this.config.cwd ?? process.cwd(),
        systemPrompt: "",
        model: this.config.model,
        oneShot: false,
        resume: true,
      },
      sessionId,
    );
    this.sessions.set(session.id, session);
    return session;
  }

  async fetchModels(): Promise<void> {
    const proc = new AgyAcpProcess();
    const cwd = this.config.cwd ?? process.cwd();
    try {
      proc.start(this.agyPath(), cwd);
      const init = await proc.request("initialize", ACP_INIT_PARAMS, DISCOVERY_TIMEOUT_MS);
      const version = (init.agentInfo as { version?: string } | undefined)?.version;
      if (version) this.toolVersion = version;

      const session = await proc.request("session/new", { cwd, mcpServers: [] }, DISCOVERY_TIMEOUT_MS);
      const catalog = antigravityCatalogFromSession(session);
      if (catalog.length > 0) {
        this.models = catalog;
        this.modelsSource = "discovered";
      }
      if (typeof session.sessionId === "string") {
        proc.notify("session/close", { sessionId: session.sessionId });
      }
    } finally {
      proc.dispose();
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

interface SessionConfig {
  agyExecutablePath: string;
  cwd: string;
  systemPrompt: string;
  model?: string;
  reasoningEffort?: string;
  oneShot: boolean;
  resume: boolean;
}

interface PendingPermission {
  rpcId: string | number;
  options: readonly AcpPermissionOption[];
}

class AntigravityACPSession extends BaseSession {
  private config: SessionConfig;
  private proc: AgyAcpProcess | null = null;
  private acpSessionId: string | null = null;
  private replaying = false;
  private onMessage: ((msg: AIMessage) => void) | null = null;
  private pendingPermissions = new Map<string, PendingPermission>();
  private nextPermId = 1;

  constructor(config: SessionConfig, initialId?: string) {
    super({ parentSessionId: null, ...(initialId ? { initialId } : {}) });
    this.config = config;
    if (config.resume && initialId) {
      this.acpSessionId = initialId;
      this._firstQuerySent = true;
    }
  }

  private async ensureSession(): Promise<{ proc: AgyAcpProcess; sessionId: string }> {
    if (this.proc && !this.proc.isClosed && this.acpSessionId) {
      return { proc: this.proc, sessionId: this.acpSessionId };
    }

    const proc = new AgyAcpProcess();
    proc.start(this.config.agyExecutablePath, this.config.cwd, {
      onNotification: (method, params) => {
        if (method !== "session/update" || this.replaying || !this.onMessage) return;
        for (const msg of mapAcpSessionUpdate(params.update as RpcRecord | undefined)) {
          this.onMessage(msg);
        }
      },
      onServerRequest: (rpcId, method, params) => {
        if (method !== "session/request_permission") return;
        this.handlePermissionRequest(proc, rpcId, params);
      },
    });
    this.proc = proc;

    try {
      await proc.request("initialize", ACP_INIT_PARAMS, RPC_TIMEOUT_MS);

      let sessionId: string;
      if (this.config.resume && this.acpSessionId) {
        this.replaying = true;
        try {
          await proc.request(
            "session/load",
            { sessionId: this.acpSessionId, cwd: this.config.cwd, mcpServers: [] },
            RPC_TIMEOUT_MS,
          );
        } finally {
          this.replaying = false;
        }
        sessionId = this.acpSessionId;
      } else {
        const res = await proc.request(
          "session/new",
          { cwd: this.config.cwd, mcpServers: [] },
          RPC_TIMEOUT_MS,
        );
        sessionId = res.sessionId as string;
        this.acpSessionId = sessionId;
        this.resolveId(sessionId);
      }

      await this.applySessionConfig(proc, sessionId);
      return { proc, sessionId };
    } catch (err) {
      proc.dispose();
      this.proc = null;
      throw toChildError(err);
    }
  }

  private async applySessionConfig(proc: AgyAcpProcess, sessionId: string): Promise<void> {
    // Keep Ask AI read-only via ACP plan mode; ignore if an older agy lacks it.
    await proc.request("session/set_config_option", { sessionId, configId: "mode", value: "plan" }, RPC_TIMEOUT_MS).catch(() => {});
    if (this.config.model) {
      await proc.request("session/set_config_option", { sessionId, configId: "model", value: this.config.model }, RPC_TIMEOUT_MS).catch(() => {});
    }
    if (this.config.reasoningEffort) {
      await proc.request("session/set_config_option", { sessionId, configId: "thought_level", value: this.config.reasoningEffort }, RPC_TIMEOUT_MS).catch(() => {});
    }
  }

  private handlePermissionRequest(proc: AgyAcpProcess, rpcId: string | number, params: RpcRecord): void {
    const options = (params.options as AcpPermissionOption[] | undefined) ?? [];
    if (this.config.oneShot || !this.onMessage) {
      respondPermission(proc, rpcId, options, false);
      return;
    }

    const requestId = `agy-perm-${this.nextPermId++}`;
    this.pendingPermissions.set(requestId, { rpcId, options });
    const toolCall = (params.toolCall as RpcRecord | undefined) ?? {};
    const { toolName, toolInput } = extractToolInfo(toolCall);
    const msg: AIPermissionRequestMessage = {
      type: "permission_request",
      requestId,
      toolName,
      toolInput,
      title: typeof toolCall.title === "string" ? toolCall.title : undefined,
      toolUseId: typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : requestId,
    };
    this.onMessage(msg);
  }

  respondToPermission(requestId: string, allow: boolean): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending || !this.proc) return;
    this.pendingPermissions.delete(requestId);
    respondPermission(this.proc, pending.rpcId, pending.options, allow);
  }

  async *query(prompt: string): AsyncIterable<AIMessage> {
    const started = this.startQuery();
    if (!started) {
      yield BaseSession.BUSY_ERROR;
      return;
    }
    const { gen, signal } = started;

    const queue: AIMessage[] = [];
    let wake: (() => void) | null = null;
    let done = false;
    const push = (msg: AIMessage) => {
      queue.push(msg);
      wake?.();
    };
    const finish = () => {
      done = true;
      wake?.();
    };

    try {
      const { proc, sessionId } = await this.ensureSession();
      if (signal.aborted) return;

      const text = buildEffectivePrompt(prompt, this.config.systemPrompt, this._firstQuerySent);
      this.onMessage = (msg) => {
        push(msg);
        if (this.config.oneShot && msg.type === "tool_use") {
          proc.notify("session/cancel", { sessionId });
        }
      };

      const onAbort = () => {
        proc.notify("session/cancel", { sessionId });
        this.cancelPendingPermissions();
        finish();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      let turnDone = false;
      const turn = proc
        .request("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
        .then(() => {
          this._firstQuerySent = true;
          if (!signal.aborted) push({ type: "result", sessionId: this.id, success: true });
        })
        .catch((err) => {
          if (!signal.aborted) {
            push({ type: "error", error: toChildError(err).message, code: "antigravity_acp_error" });
          }
        })
        .finally(() => {
          turnDone = true;
          finish();
        });

      try {
        while (!done || queue.length > 0) {
          if (queue.length > 0) {
            yield queue.shift()!;
          } else {
            await new Promise<void>((r) => {
              wake = r;
            });
            wake = null;
          }
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        this.onMessage = null;
        if (!turnDone) {
          proc.notify("session/cancel", { sessionId });
          this.cancelPendingPermissions();
        }
        void turn;
      }
    } catch (err) {
      if (!signal.aborted) {
        yield { type: "error", error: toChildError(err).message, code: "provider_error" };
      }
    } finally {
      this.endQuery(gen);
    }
  }

  private cancelPendingPermissions(): void {
    for (const [id, pending] of this.pendingPermissions) {
      this.pendingPermissions.delete(id);
      this.proc?.respond(pending.rpcId, { outcome: { outcome: "cancelled" } });
    }
  }

  dispose(): void {
    this.abort();
    this.cancelPendingPermissions();
    if (this.proc && this.acpSessionId) {
      this.proc.notify("session/close", { sessionId: this.acpSessionId });
    }
    this.proc?.dispose();
    this.proc = null;
  }
}

registerProviderFactory(
  PROVIDER_NAME,
  async (config) => new AntigravitySDKProvider(config as AntigravitySDKConfig),
);

/**
 * Antigravity provider (registered as "antigravity-sdk"): Ask AI answered by
 * the user's installed `agy` CLI over Agent Client Protocol (ACP) stdio.
 *
 * Keeps one `agy acp --sandbox` process per Ask AI session via Plannotator's
 * shared ACP client (`@plannotator/acp-client/client`, also used by the
 * Antigravity review agent and already vendored into Pi). Sessions must enter
 * a read-only mode (`READ_ONLY_MODE_IDS`) before any prompt runs, permission
 * requests answer `allow_once` only (never `allow_always`), unhandled server
 * requests (`fs/write_text_file`, `terminal/*`, extensions) return JSON-RPC
 * errors, `ANTIGRAVITY_CHILD_ENV_VARS` are stripped, and disposing a session
 * stops its entire process group.
 */

import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse, SessionConfigOption, SessionModeState, SessionNotification } from "@agentclientprotocol/sdk";
import { ACP_AUTH_REQUIRED_CODE, AcpClient, readEffortSelect, readModeSelect, readModelSelect, type AcpClientInfo } from "@plannotator/acp-client/client";
import { effortList, type CatalogModel } from "@plannotator/core/model-catalog";
import { BaseSession } from "../base-session.ts";
import { buildEffectivePrompt, buildSystemPrompt } from "../context.ts";
import { registerProviderFactory } from "../provider.ts";
import type { AIMessage, AIPermissionRequestMessage, AIProvider, AIProviderCapabilities, AntigravitySDKConfig, CreateSessionOptions } from "../types.ts";
import { askAiChildEnv, withoutAntigravityEnv } from "./ask-ai-env.ts";
import { toChildError } from "./child-io.ts";

const PROVIDER_NAME = "antigravity-sdk";
const ANTIGRAVITY_ARGS = ["acp", "--sandbox"];
const CLIENT_INFO: AcpClientInfo = { name: "plannotator-ask-ai", title: "Plannotator", version: "1" };
const DISCOVERY_TIMEOUT_MS = 15_000;
const RPC_TIMEOUT_MS = 30_000;
const SIGNED_OUT_MESSAGE = "Antigravity isn't signed in. Run agy in Terminal, then try again.";

/** Session modes that keep Ask AI read-only (matching `packages/server/acp-review.ts`). */
export const READ_ONLY_MODE_IDS: readonly string[] = ["read-only", "plan"];

type RpcRecord = Record<string, unknown>;
type ToolCallSeen = { name?: string; title?: string; input?: Record<string, unknown> };

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** Build Plannotator's model catalog from an ACP `session/new` result. */
export function antigravityCatalogFromSession(result: RpcRecord | undefined): CatalogModel[] {
  if (!result) return [];
  const configOptions = Array.isArray(result.configOptions) ? (result.configOptions as SessionConfigOption[]) : [];
  const modelsObj = result.models as { availableModels?: Array<{ modelId?: string; name?: string }>; currentModelId?: string } | undefined;
  const availableIds = new Set((modelsObj?.availableModels ?? []).map((m) => m.modelId).filter((id): id is string => typeof id === "string" && !!id));

  const modelSelect = readModelSelect(configOptions);
  const effortSelect = readEffortSelect(configOptions);
  if (modelSelect?.options.length) {
    const currentEffort = effortSelect?.current ?? "";
    const allEfforts = (effortSelect?.options ?? []).map((o) => o.value).filter((v): v is string => typeof v === "string" && !!v);
    const catalog: CatalogModel[] = [];
    for (const opt of modelSelect.options) {
      if (!opt.value) continue;
      // Real `agy acp` returns one flat thought_level list; intersect with availableModels (`<model>-<effort>`).
      const efforts = availableIds.size > 0 ? allEfforts.filter((e) => availableIds.has(`${opt.value}-${e}`)) : allEfforts;
      catalog.push({
        id: opt.value,
        label: opt.name.trim() || opt.value,
        ...(opt.value === modelSelect.current ? { default: true } : {}),
        ...(efforts.length ? { reasoningEfforts: effortList(efforts), ...(efforts.includes(currentEffort) ? { defaultReasoningEffort: currentEffort } : {}) } : {}),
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
  if (Array.isArray(update.content)) {
    const parts = update.content
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const rec = item as RpcRecord;
        const inner = rec.content as RpcRecord | undefined;
        return typeof inner?.text === "string" ? inner.text : typeof rec.text === "string" ? rec.text : "";
      })
      .filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
  }
  if (typeof update.rawOutput === "string") return update.rawOutput;
  if (update.rawOutput && typeof update.rawOutput === "object") return JSON.stringify(update.rawOutput);
  return typeof update.status === "string" ? update.status : "";
}

function extractToolInfo(rec: RpcRecord, prior?: ToolCallSeen): { toolName: string; toolInput: Record<string, unknown> } {
  const toolName =
    (typeof rec.name === "string" && rec.name) ||
    (typeof rec.title === "string" && rec.title) ||
    prior?.name || prior?.title ||
    (typeof rec.kind === "string" && rec.kind) ||
    "tool";
  const raw = rec.args ?? rec.rawInput;
  const toolInput = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : (prior?.input ?? {});
  return { toolName, toolInput };
}

/** Map one ACP `session/update` payload to zero or more AIMessages. */
export function mapAcpSessionUpdate(update: RpcRecord | undefined): AIMessage[] {
  if (!update) return [];
  if (update.sessionUpdate === "agent_message_chunk") {
    const content = update.content as { type?: string; text?: string } | undefined;
    return content?.type === "text" && content.text ? [{ type: "text_delta", delta: content.text }] : [];
  }
  if (update.sessionUpdate === "tool_call") {
    const { toolName, toolInput } = extractToolInfo(update);
    return [{ type: "tool_use", toolName, toolInput, toolUseId: typeof update.toolCallId === "string" ? update.toolCallId : "" }];
  }
  if (update.sessionUpdate === "tool_call_update") {
    if (update.status !== "completed" && update.status !== "failed") return [];
    return [{ type: "tool_result", toolUseId: typeof update.toolCallId === "string" ? update.toolCallId : "", result: extractToolResultText(update) }];
  }
  return [];
}

/**
 * Pick an ACP permission optionId. Allow selects `allow_once` only — never
 * `allow_always`, which persists a lasting rule in the user's agy settings.
 * When `allow_once` is absent, falls back to a reject option (or null → `cancelled`).
 */
export function pickPermissionOption(options: readonly Pick<PermissionOption, "optionId" | "kind" | "name">[] | undefined, allow: boolean): string | null {
  if (!options?.length) return null;
  if (allow) {
    const allowOnce = options.find((o) => o.kind === "allow_once" && typeof o.optionId === "string");
    if (allowOnce?.optionId) return allowOnce.optionId;
  }
  const reject =
    options.find((o) => o.kind === "reject_once" && typeof o.optionId === "string") ??
    options.find((o) => typeof o.kind === "string" && o.kind.startsWith("reject_") && typeof o.optionId === "string") ??
    options.find((o) => !o.kind && /^(deny|reject)\b/i.test(String(o.name ?? o.optionId)) && typeof o.optionId === "string");
  return reject?.optionId ?? null;
}

const permissionResponse = (options: readonly PermissionOption[] | undefined, allow: boolean): RequestPermissionResponse => {
  const optionId = pickPermissionOption(options, allow);
  return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
};

function isSignedOutError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : typeof (err as { message?: unknown } | null)?.message === "string" ? String((err as { message: string }).message) : String(err);
  return code === ACP_AUTH_REQUIRED_CODE && /auth|credential|sign.?in|log.?in/i.test(message);
}

function stopReasonError(stopReason: string, allowCancelled: boolean): string | null {
  if (stopReason === "end_turn" || (stopReason === "cancelled" && allowCancelled)) return null;
  if (stopReason === "refusal") return "Antigravity refused to answer.";
  if (stopReason === "max_tokens") return "Antigravity reached its token limit before it finished.";
  if (stopReason === "max_turn_requests") return "Antigravity reached its turn limit before it finished.";
  if (stopReason === "cancelled") return "Antigravity's turn was cancelled.";
  return `Antigravity stopped (${stopReason}).`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      if (signal?.aborted) return reject(new Error("Antigravity ACP request aborted."));
      if (signal) {
        onAbort = () => reject(new Error("Antigravity ACP request aborted."));
        signal.addEventListener("abort", onAbort, { once: true });
      }
      timer = setTimeout(() => reject(new Error(message)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
    if (onAbort && signal) signal.removeEventListener("abort", onAbort);
  });
}

/** Put the session into an offered read-only mode; throws rather than falling back to normal mode. */
async function enterReadOnlyMode(
  client: AcpClient,
  sessionId: string,
  modes: SessionModeState | null | undefined,
  configOptions: readonly SessionConfigOption[] | null | undefined,
  signal?: AbortSignal,
): Promise<readonly SessionConfigOption[] | null | undefined> {
  const select = readModeSelect(configOptions);
  const current = select?.current ?? modes?.currentModeId;
  if (current && READ_ONLY_MODE_IDS.includes(current)) return configOptions;

  const viaConfig = select ? READ_ONLY_MODE_IDS.find((id) => select.options.some((o) => o.value === id)) : undefined;
  const viaModes = !viaConfig && modes ? READ_ONLY_MODE_IDS.find((id) => modes.availableModes.some((m) => m.id === id)) : undefined;

  if (select && viaConfig) {
    const after = await withTimeout(client.setConfigOption(sessionId, select.configId, viaConfig), RPC_TIMEOUT_MS, "Antigravity did not confirm read-only mode in time.", signal);
    const updated = readModeSelect(after);
    if (updated && !READ_ONLY_MODE_IDS.includes(updated.current)) {
      throw new Error(`Antigravity stayed in "${updated.current}" mode instead of read-only mode "${viaConfig}".`);
    }
    return after.length > 0 ? after : configOptions;
  }
  if (viaModes) {
    await withTimeout(client.setMode(sessionId, viaModes), RPC_TIMEOUT_MS, "Antigravity did not confirm read-only mode in time.", signal);
    return configOptions;
  }
  throw new Error("Antigravity did not offer a read-only mode; refusing to start Ask AI.");
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class AntigravitySDKProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = { fork: false, resume: true, streaming: true, tools: true };
  models?: CatalogModel[];
  modelsSource?: "fallback" | "discovered";
  toolVersion?: string;

  private sessions = new Map<string, AntigravityACPSession>();
  constructor(private config: AntigravitySDKConfig) {}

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
    throw new Error("Antigravity does not support session forking. The endpoint layer should fall back to createSession().");
  }

  async resumeSession(sessionId: string): Promise<AntigravityACPSession> {
    const session = new AntigravityACPSession(
      { agyExecutablePath: this.agyPath(), cwd: this.config.cwd ?? process.cwd(), systemPrompt: "", model: this.config.model, oneShot: false, resume: true },
      sessionId,
    );
    this.sessions.set(session.id, session);
    return session;
  }

  async fetchModels(): Promise<void> {
    const cwd = this.config.cwd ?? process.cwd();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
    timer.unref?.();
    let client: AcpClient | null = null;
    try {
      client = await AcpClient.start(
        { command: this.agyPath(), args: ANTIGRAVITY_ARGS, cwd },
        { onUpdate: () => {}, requestPermission: async (req) => permissionResponse(req.options, false) },
        CLIENT_INFO,
        { env: withoutAntigravityEnv(askAiChildEnv()), augmentPath: false, initializeTimeoutMs: DISCOVERY_TIMEOUT_MS, signal: controller.signal, readRoot: cwd },
      );
      if (client.initializeResult?.agentInfo?.version) this.toolVersion = client.initializeResult.agentInfo.version;
      const session = await withTimeout(client.newSession(cwd, []), DISCOVERY_TIMEOUT_MS, "Antigravity did not list its models in time.", controller.signal);
      const catalog = antigravityCatalogFromSession(session as unknown as RpcRecord);
      if (catalog.length > 0) {
        this.models = catalog;
        this.modelsSource = "discovered";
      }
    } finally {
      clearTimeout(timer);
      client?.dispose();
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

class AntigravityACPSession extends BaseSession {
  private client: AcpClient | null = null;
  private acpSessionId: string | null = null;
  private replaying = false;
  private onMessage: ((msg: AIMessage) => void) | null = null;
  private toolCalls = new Map<string, ToolCallSeen>();
  private pendingPermissions = new Map<string, { options: readonly PermissionOption[]; resolve: (res: RequestPermissionResponse) => void }>();
  private nextPermId = 1;

  constructor(private config: SessionConfig, initialId?: string) {
    super({ parentSessionId: null, ...(initialId ? { initialId } : {}) });
    if (config.resume && initialId) {
      this.acpSessionId = initialId;
      this._firstQuerySent = true;
    }
  }

  private handleUpdate(notification: SessionNotification): void {
    if (this.replaying) return;
    const update = notification.update as RpcRecord | undefined;
    if (update && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && typeof update.toolCallId === "string" && update.toolCallId) {
      const prior = this.toolCalls.get(update.toolCallId);
      const raw = update.args ?? update.rawInput;
      this.toolCalls.set(update.toolCallId, {
        name: (typeof update.name === "string" && update.name) || prior?.name,
        title: (typeof update.title === "string" && update.title) || prior?.title,
        input: raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : prior?.input,
      });
    }
    if (!this.onMessage) return;
    for (const msg of mapAcpSessionUpdate(update)) this.onMessage(msg);
  }

  private async ensureSession(signal: AbortSignal): Promise<{ client: AcpClient; sessionId: string }> {
    if (this.client && !this.client.hasExited && this.acpSessionId) return { client: this.client, sessionId: this.acpSessionId };
    this.client?.dispose();
    this.client = null;

    let client: AcpClient | null = null;
    try {
      client = await AcpClient.start(
        { command: this.config.agyExecutablePath, args: ANTIGRAVITY_ARGS, cwd: this.config.cwd },
        { onUpdate: (n) => this.handleUpdate(n), requestPermission: (req, s) => this.handlePermissionRequest(req, s) },
        CLIENT_INFO,
        { env: withoutAntigravityEnv(askAiChildEnv()), augmentPath: false, initializeTimeoutMs: RPC_TIMEOUT_MS, signal, readRoot: this.config.cwd },
      );
      this.client = client;

      let sessionId: string;
      let modes: SessionModeState | null | undefined;
      let configOptions: readonly SessionConfigOption[] | null | undefined;
      if (this.config.resume && this.acpSessionId) {
        this.replaying = true;
        try {
          const loaded = await withTimeout(client.loadSession(this.acpSessionId, this.config.cwd, []), RPC_TIMEOUT_MS, "Antigravity did not load the session in time.", signal);
          ({ modes, configOptions } = loaded);
        } finally {
          this.replaying = false;
        }
        sessionId = this.acpSessionId;
      } else {
        const created = await withTimeout(client.newSession(this.config.cwd, []), RPC_TIMEOUT_MS, "Antigravity did not start a session in time.", signal);
        ({ sessionId, modes, configOptions } = created);
      }

      const afterMode = await enterReadOnlyMode(client, sessionId, modes, configOptions, signal);
      await this.applyModelAndEffort(client, sessionId, afterMode, signal);

      if (!this.config.resume) {
        this.acpSessionId = sessionId;
        this.resolveId(sessionId);
      }
      return { client, sessionId };
    } catch (err) {
      const message = isSignedOutError(err) ? SIGNED_OUT_MESSAGE : client ? await client.describeFailure(err) : toChildError(err).message;
      client?.dispose();
      if (this.client === client) this.client = null;
      throw new Error(message);
    }
  }

  private async applyModelAndEffort(client: AcpClient, sessionId: string, configOptions: readonly SessionConfigOption[] | null | undefined, signal: AbortSignal): Promise<void> {
    let options = configOptions ?? [];
    const modelSelect = readModelSelect(options);
    if (this.config.model && modelSelect?.options.some((o) => o.value === this.config.model) && modelSelect.current !== this.config.model) {
      const updated = await withTimeout(client.setConfigOption(sessionId, modelSelect.configId, this.config.model), RPC_TIMEOUT_MS, "Antigravity did not apply the model selection in time.", signal);
      if (updated.length > 0) options = updated;
    }
    const effortSelect = readEffortSelect(options);
    if (this.config.reasoningEffort && effortSelect?.options.some((o) => o.value === this.config.reasoningEffort) && effortSelect.current !== this.config.reasoningEffort) {
      await withTimeout(client.setConfigOption(sessionId, effortSelect.configId, this.config.reasoningEffort), RPC_TIMEOUT_MS, "Antigravity did not apply the reasoning effort in time.", signal);
    }
  }

  private handlePermissionRequest(request: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const options = request.options ?? [];
    // Refuse one-shot runs, idle turns, and any request without `allow_once` so `allow_always` is never granted.
    if (this.config.oneShot || !this.onMessage || !options.some((o) => o.kind === "allow_once")) {
      return Promise.resolve(permissionResponse(options, false));
    }

    const requestId = `agy-perm-${this.nextPermId++}`;
    const toolCall = (request.toolCall as unknown as RpcRecord | undefined) ?? {};
    const toolUseId = typeof toolCall.toolCallId === "string" && toolCall.toolCallId ? toolCall.toolCallId : requestId;
    const { toolName, toolInput } = extractToolInfo(toolCall, this.toolCalls.get(toolUseId));

    return new Promise<RequestPermissionResponse>((resolve) => {
      const finish = (response: RequestPermissionResponse) => {
        if (!this.pendingPermissions.delete(requestId)) return;
        signal.removeEventListener("abort", onAbort);
        resolve(response);
      };
      const onAbort = () => finish({ outcome: { outcome: "cancelled" } });
      if (signal.aborted) return resolve({ outcome: { outcome: "cancelled" } });
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingPermissions.set(requestId, { options, resolve: finish });

      const msg: AIPermissionRequestMessage = {
        type: "permission_request",
        requestId,
        toolName,
        toolInput,
        title: typeof toolCall.title === "string" ? toolCall.title : undefined,
        toolUseId,
      };
      this.onMessage?.(msg);
    });
  }

  respondToPermission(requestId: string, allow: boolean): void {
    const pending = this.pendingPermissions.get(requestId);
    if (pending) pending.resolve(permissionResponse(pending.options, allow));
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
    const push = (msg: AIMessage) => { queue.push(msg); wake?.(); };
    const finish = () => { done = true; wake?.(); };

    try {
      const { client, sessionId } = await this.ensureSession(signal);
      if (signal.aborted) return;

      const text = buildEffectivePrompt(prompt, this.config.systemPrompt, this._firstQuerySent);
      let oneShotCancelled = false;
      this.onMessage = (msg) => {
        push(msg);
        if (this.config.oneShot && msg.type === "tool_use" && !oneShotCancelled) {
          oneShotCancelled = true;
          void client.cancel(sessionId);
        }
      };

      const onAbort = () => {
        void client.cancel(sessionId);
        this.cancelPendingPermissions();
        finish();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      let turnDone = false;
      const turn = client
        .prompt(sessionId, text)
        .then((res) => {
          this._firstQuerySent = true;
          if (signal.aborted) return;
          const stopErr = stopReasonError(String(res.stopReason), oneShotCancelled);
          push(stopErr ? { type: "error", error: stopErr, code: "antigravity_acp_error" } : { type: "result", sessionId: this.id, success: true });
        })
        .catch(async (err) => {
          if (!signal.aborted) {
            const message = isSignedOutError(err) ? SIGNED_OUT_MESSAGE : await client.describeFailure(err);
            push({ type: "error", error: message, code: "antigravity_acp_error" });
          }
        })
        .finally(() => { turnDone = true; finish(); });

      try {
        while (!done || queue.length > 0) {
          if (queue.length > 0) yield queue.shift()!;
          else {
            await new Promise<void>((r) => { wake = r; });
            wake = null;
          }
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
        this.onMessage = null;
        if (!turnDone) {
          void client.cancel(sessionId);
          this.cancelPendingPermissions();
        }
        void turn;
      }
    } catch (err) {
      if (!signal.aborted) yield { type: "error", error: toChildError(err).message, code: "provider_error" };
    } finally {
      this.endQuery(gen);
    }
  }

  private cancelPendingPermissions(): void {
    for (const pending of [...this.pendingPermissions.values()]) pending.resolve({ outcome: { outcome: "cancelled" } });
  }

  dispose(): void {
    this.abort();
    this.cancelPendingPermissions();
    const client = this.client;
    this.client = null;
    client?.dispose();
  }
}

registerProviderFactory(PROVIDER_NAME, async (config) => new AntigravitySDKProvider(config as AntigravitySDKConfig));

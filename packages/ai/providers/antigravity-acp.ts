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
import { AcpClient, READ_ONLY_MODE_IDS, acpSignedOut, enterReadOnlyMode, readEffortSelect, readModeSelect, readModelSelect, type AcpClientInfo } from "@plannotator/acp-client/client";
import { acpCommandOf, acpRequestedPaths, acpReviewAllows, type AcpToolCallSeen } from "@plannotator/acp-client/read-only-gate";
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
const SET_MODE_CONFIRM_MS = 250;
const SIGNED_OUT_MESSAGE = "Antigravity isn't signed in. Run agy in Terminal, then try again.";
const WRITE_TOOL_KINDS = new Set(["edit", "delete", "move"]);
const UNASKED_NOTICE_KINDS = new Set(["fetch", "other"]);

export { READ_ONLY_MODE_IDS };

type RpcRecord = Record<string, unknown>;
type ToolCallSeen = { kind?: string; name?: string; title?: string; input?: Record<string, unknown>; rawInput?: unknown };

const isReadOnlyMode = (mode: string | null | undefined): boolean =>
  typeof mode === "string" && READ_ONLY_MODE_IDS.includes(mode);

/**
 * Build a permission card title strictly from ACP `kind` and validated
 * `rawInput` (command or path), never trusting Antigravity's free-form title.
 */
function permissionCardTitle(call: AcpToolCallSeen): string {
  const kind = typeof call.kind === "string" && call.kind ? call.kind : "unknown";
  if (kind === "execute") {
    const cmd = acpCommandOf(call.rawInput);
    return cmd ? `execute: ${cmd}` : "execute";
  }
  if (kind === "read" || kind === "search") {
    const paths = acpRequestedPaths(call.rawInput);
    return paths.length ? `${kind}: ${paths.join(", ")}` : kind;
  }
  return kind;
}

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

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class AntigravitySDKProvider implements AIProvider {
  readonly name = PROVIDER_NAME;
  readonly capabilities: AIProviderCapabilities = { fork: false, resume: true, streaming: true, tools: true };
  models?: CatalogModel[];
  modelsSource?: "fallback" | "discovered";
  toolVersion?: string;

  private sessions = new Set<AntigravityACPSession>();
  constructor(private config: AntigravitySDKConfig) {}

  private agyPath(): string {
    return this.config.agyExecutablePath ?? "agy";
  }

  private trackSession(session: AntigravityACPSession): AntigravityACPSession {
    this.sessions.add(session);
    return session;
  }

  async createSession(options: CreateSessionOptions): Promise<AntigravityACPSession> {
    let session!: AntigravityACPSession;
    session = new AntigravityACPSession({
      agyExecutablePath: this.agyPath(),
      cwd: options.cwd ?? this.config.cwd ?? process.cwd(),
      systemPrompt: options.oneShot ? options.oneShot.systemPrompt : buildSystemPrompt(options.context),
      model: options.model ?? this.config.model,
      reasoningEffort: options.reasoningEffort,
      oneShot: !!options.oneShot,
      resume: false,
      onDispose: () => this.sessions.delete(session),
    });
    return this.trackSession(session);
  }

  async forkSession(): Promise<never> {
    throw new Error("Antigravity does not support session forking. The endpoint layer should fall back to createSession().");
  }

  async resumeSession(sessionId: string): Promise<AntigravityACPSession> {
    let session!: AntigravityACPSession;
    session = new AntigravityACPSession(
      {
        agyExecutablePath: this.agyPath(),
        cwd: this.config.cwd ?? process.cwd(),
        systemPrompt: "",
        model: this.config.model,
        oneShot: false,
        resume: true,
        onDispose: () => this.sessions.delete(session),
      },
      sessionId,
    );
    return this.trackSession(session);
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
    for (const session of [...this.sessions]) session.dispose();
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
  onDispose?: () => void;
}

class ModeDriftError extends Error {}

class AntigravityACPSession extends BaseSession {
  private client: AcpClient | null = null;
  private acpSessionId: string | null = null;
  private replaying = false;
  private currentMode: string | null = null;
  private hasModeSelect = false;
  private readOnlyLocked = false;
  private hadPriorTurn = false;
  private restartedAfterReset = false;
  private modeViolationError: string | null = null;
  private modeWaiter: (() => void) | null = null;
  private onMessage: ((msg: AIMessage) => void) | null = null;
  private onFatalError: ((message: string) => void) | null = null;
  private toolCalls = new Map<string, ToolCallSeen>();
  private allowedCalls = new Set<string>();
  private toldUnasked = new Set<"command" | "fetch" | "other">();
  private pendingChecks = new Set<Promise<void>>();
  private pendingPermissions = new Map<string, { toolUseId: string; options: readonly PermissionOption[]; resolve: (res: RequestPermissionResponse) => void }>();
  private nextPermId = 1;

  constructor(private config: SessionConfig, initialId?: string) {
    super({ parentSessionId: null, ...(initialId ? { initialId } : {}) });
    if (config.resume && initialId) {
      this.acpSessionId = initialId;
      this._firstQuerySent = true;
      this.hadPriorTurn = true;
    }
  }

  private recordMode(mode: string | null): void {
    this.currentMode = mode;
    this.modeWaiter?.();
    if (this.readOnlyLocked && !isReadOnlyMode(mode)) {
      this.triggerModeViolation(
        mode
          ? `Antigravity switched to its "${mode}" mode, so Plannotator stopped the session.`
          : "Antigravity stopped reporting its mode, so Plannotator stopped the session.",
      );
    }
  }

  private triggerModeViolation(message: string): void {
    if (this.modeViolationError) return;
    this.modeViolationError = message;
    this.readOnlyLocked = false;
    this.acpSessionId = null;
    this._firstQuerySent = false;
    this.restartedAfterReset = true;
    const client = this.client;
    this.client = null;
    this.cancelPendingPermissions();
    // Kill immediately (SIGKILL, no SIGTERM grace period) so another mode cannot keep writing.
    client?.kill();
    this.onFatalError?.(this.modeViolationError);
  }

  private trackCheck(promise: Promise<void>): void {
    this.pendingChecks.add(promise);
    void promise.finally(() => this.pendingChecks.delete(promise));
  }

  private async flushPendingChecks(): Promise<void> {
    while (this.pendingChecks.size > 0) {
      await Promise.all([...this.pendingChecks]);
    }
  }

  private checkUnaskedExecute(call: ToolCallSeen): void {
    const activeClient = this.client;
    const check = (async () => {
      let allowed = false;
      try {
        allowed = await acpReviewAllows(
          { kind: "execute", title: call.title ?? null, rawInput: call.rawInput },
          { root: this.config.cwd },
        );
      } catch {
        allowed = false;
      }
      if (this.client !== activeClient) return;
      if (!allowed) {
        this.triggerModeViolation("Antigravity ran a disallowed command without asking, so Plannotator stopped the session.");
        return;
      }
      if (!this.toldUnasked.has("command")) {
        this.toldUnasked.add("command");
        this.onMessage?.({
          type: "notice",
          notice: "Antigravity ran a command without asking; its own settings allowed it.",
        });
      }
    })();
    this.trackCheck(check);
  }

  private waitForModeConfirm(signal: AbortSignal): Promise<void> {
    if (isReadOnlyMode(this.currentMode)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        if (this.modeWaiter === check) this.modeWaiter = null;
        resolve();
      };
      const check = () => {
        if (this.currentMode !== null) finish();
      };
      this.modeWaiter = check;
      if (signal.aborted) return finish();
      signal.addEventListener("abort", finish, { once: true });
      const timer = setTimeout(finish, SET_MODE_CONFIRM_MS);
      timer.unref?.();
    });
  }

  private handleUpdate(notification: SessionNotification): void {
    if (this.replaying) return;
    const update = notification.update as RpcRecord | undefined;
    if (!update) return;

    if (update.sessionUpdate === "current_mode_update") {
      this.recordMode(typeof update.currentModeId === "string" ? update.currentModeId : null);
      return;
    }
    if (update.sessionUpdate === "config_option_update") {
      const modeSelect = readModeSelect(Array.isArray(update.configOptions) ? (update.configOptions as SessionConfigOption[]) : undefined);
      if (modeSelect) this.recordMode(modeSelect.current);
      else if (this.hasModeSelect && this.readOnlyLocked) {
        this.triggerModeViolation("Antigravity stopped reporting its mode, so Plannotator stopped the session.");
      }
      return;
    }

    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const prior = id ? this.toolCalls.get(id) : undefined;
      const raw = update.args ?? update.rawInput;
      const next: ToolCallSeen = {
        kind: (typeof update.kind === "string" && update.kind) || prior?.kind,
        name: (typeof update.name === "string" && update.name) || prior?.name,
        title: (typeof update.title === "string" && update.title) || prior?.title,
        input: raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : prior?.input,
        rawInput: raw !== undefined ? raw : prior?.rawInput,
      };
      if (id) this.toolCalls.set(id, next);
      if (next.kind === "switch_mode") {
        this.triggerModeViolation("Antigravity tried to switch modes, so Plannotator stopped the session.");
        return;
      }
      if (update.status === "completed" && next.kind && (!id || !this.allowedCalls.has(id))) {
        if (WRITE_TOOL_KINDS.has(next.kind)) {
          this.triggerModeViolation("Antigravity changed files without asking, so Plannotator stopped the session.");
          return;
        }
        if (next.kind === "execute") {
          this.checkUnaskedExecute(next);
        } else if (UNASKED_NOTICE_KINDS.has(next.kind)) {
          const bucket = next.kind as "fetch" | "other";
          if (!this.toldUnasked.has(bucket)) {
            this.toldUnasked.add(bucket);
            this.onMessage?.({
              type: "notice",
              notice:
                bucket === "fetch"
                  ? "Antigravity fetched a resource without asking; its own settings allowed it."
                  : "Antigravity ran a tool without asking; its own settings allowed it.",
            });
          }
        }
      }
    }
    if (!this.onMessage) return;
    for (const msg of mapAcpSessionUpdate(update)) this.onMessage(msg);
  }

  private async ensureSession(signal: AbortSignal): Promise<{ client: AcpClient; sessionId: string; resetNotice?: string }> {
    if (this.client && !this.client.hasExited && this.acpSessionId && this.readOnlyLocked && isReadOnlyMode(this.currentMode)) {
      return { client: this.client, sessionId: this.acpSessionId };
    }
    const crashedAfterTurn = !!(this.client?.hasExited && this.hadPriorTurn);
    if (crashedAfterTurn && !this.config.resume) {
      // Persist the reset flag across failed restart attempts so the next successful session still notifies the user.
      this.restartedAfterReset = true;
    }
    const shouldResetToFresh = this.restartedAfterReset;
    this.client?.dispose();
    this.client = null;
    this.readOnlyLocked = false;
    this.currentMode = null;
    this.hasModeSelect = false;

    let client: AcpClient | null = null;
    let modeDriftInSetup = false;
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
      const canResume = this.config.resume && !!this.acpSessionId && !this.restartedAfterReset;
      if (canResume) {
        this.replaying = true;
        try {
          const loaded = await withTimeout(client.loadSession(this.acpSessionId!, this.config.cwd, []), RPC_TIMEOUT_MS, "Antigravity did not load the session in time.", signal);
          ({ modes, configOptions } = loaded);
        } finally {
          this.replaying = false;
        }
        sessionId = this.acpSessionId!;
      } else {
        const created = await withTimeout(client.newSession(this.config.cwd, []), RPC_TIMEOUT_MS, "Antigravity did not start a session in time.", signal);
        ({ sessionId, modes, configOptions } = created);
        // Any newly created ACP session has no prior history, so send the review context again.
        this._firstQuerySent = false;
      }

      const initialSelect = readModeSelect(configOptions);
      this.hasModeSelect = !!initialSelect;
      this.currentMode = initialSelect?.current ?? modes?.currentModeId ?? null;

      const modeRes = await withTimeout(enterReadOnlyMode(client, sessionId, modes, configOptions), RPC_TIMEOUT_MS, "Antigravity did not confirm read-only mode in time.", signal);
      if (modeRes.status === "none") {
        throw new Error("Antigravity did not offer a read-only mode; refusing to start Ask AI.");
      }
      if (modeRes.status === "already") {
        this.currentMode = modeRes.mode;
      } else if (modeRes.method === "config") {
        if (!modeRes.confirmed) {
          modeDriftInSetup = true;
          const actual = readModeSelect(modeRes.configOptions)?.current;
          throw new Error(
            actual
              ? `Antigravity stayed in its "${actual}" mode instead of a read-only mode.`
              : "Antigravity did not confirm a read-only mode; refusing to start Ask AI.",
          );
        }
        this.currentMode = modeRes.mode;
      } else {
        // `session/set_mode` returns `{}`; require mode confirmation from `current_mode_update` / `config_option_update`.
        await this.waitForModeConfirm(signal);
        if (!isReadOnlyMode(this.currentMode)) {
          modeDriftInSetup = true;
          throw new Error(
            this.currentMode
              ? `Antigravity stayed in its "${this.currentMode}" mode instead of a read-only mode.`
              : "Antigravity did not confirm a read-only mode after switching; refusing to start Ask AI.",
          );
        }
      }

      try {
        await this.applyModelAndEffort(client, sessionId, modeRes.configOptions, signal);
      } catch (err) {
        if (err instanceof ModeDriftError) modeDriftInSetup = true;
        throw err;
      }
      if (this.modeViolationError || this.client !== client || !isReadOnlyMode(this.currentMode)) {
        modeDriftInSetup = true;
        throw new Error(
          this.modeViolationError
            ?? (this.currentMode
              ? `Antigravity switched to its "${this.currentMode}" mode, so Plannotator stopped the session.`
              : "Antigravity did not stay in a read-only mode, so Plannotator stopped the session."),
        );
      }
      this.readOnlyLocked = true;

      if (!canResume) {
        const firstId = !this.acpSessionId && !this.hadPriorTurn;
        this.acpSessionId = sessionId;
        if (firstId) this.resolveId(sessionId);
      }

      const resetNotice = shouldResetToFresh && this.hadPriorTurn
        ? (this.config.systemPrompt
            ? "Antigravity restarted, so the conversation started fresh with the review context."
            : "Antigravity restarted, so earlier conversation history was reset.")
        : undefined;
      this.restartedAfterReset = false;
      return { client, sessionId, ...(resetNotice ? { resetNotice } : {}) };
    } catch (err) {
      const killNow = modeDriftInSetup || !!this.modeViolationError;
      const message = this.modeViolationError
        ? this.modeViolationError
        : modeDriftInSetup && err instanceof Error
          ? err.message
          : acpSignedOut(err)
            ? SIGNED_OUT_MESSAGE
            : client
              ? await client.describeFailure(err)
              : toChildError(err).message;
      if (killNow) client?.kill();
      else client?.dispose();
      if (this.client === client) this.client = null;
      this.readOnlyLocked = false;
      throw new Error(message);
    }
  }

  private assertModeAfterConfigUpdate(updated: readonly SessionConfigOption[], label: string): void {
    const modeSelect = readModeSelect(updated);
    if (modeSelect) {
      this.currentMode = modeSelect.current;
      if (!isReadOnlyMode(modeSelect.current)) {
        throw new ModeDriftError(`Antigravity switched to its "${modeSelect.current}" mode after setting ${label}, so Plannotator stopped the session.`);
      }
    } else if (this.hasModeSelect) {
      throw new ModeDriftError(`Antigravity stopped reporting its mode after setting ${label}, so Plannotator stopped the session.`);
    }
  }

  private async applyModelAndEffort(client: AcpClient, sessionId: string, configOptions: readonly SessionConfigOption[] | null | undefined, signal: AbortSignal): Promise<void> {
    let options = configOptions ?? [];
    const modelSelect = readModelSelect(options);
    if (this.config.model && modelSelect?.options.some((o) => o.value === this.config.model) && modelSelect.current !== this.config.model) {
      const updated = await withTimeout(client.setConfigOption(sessionId, modelSelect.configId, this.config.model), RPC_TIMEOUT_MS, "Antigravity did not apply the model selection in time.", signal);
      this.assertModeAfterConfigUpdate(updated, "model");
      if (updated.length > 0) options = updated;
    }
    const effortSelect = readEffortSelect(options);
    if (this.config.reasoningEffort && effortSelect?.options.some((o) => o.value === this.config.reasoningEffort) && effortSelect.current !== this.config.reasoningEffort) {
      const updated = await withTimeout(client.setConfigOption(sessionId, effortSelect.configId, this.config.reasoningEffort), RPC_TIMEOUT_MS, "Antigravity did not apply the reasoning effort in time.", signal);
      this.assertModeAfterConfigUpdate(updated, "reasoning effort");
    }
  }

  private async handlePermissionRequest(request: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const options = request.options ?? [];
    const toolCall = (request.toolCall as unknown as RpcRecord | undefined) ?? {};
    const requestId = `agy-perm-${this.nextPermId++}`;
    const toolUseId = typeof toolCall.toolCallId === "string" && toolCall.toolCallId ? toolCall.toolCallId : requestId;
    const seen = this.toolCalls.get(toolUseId);
    const call: AcpToolCallSeen = {
      kind: (typeof toolCall.kind === "string" ? toolCall.kind : null) ?? seen?.kind ?? null,
      title: (typeof toolCall.title === "string" ? toolCall.title : null) ?? seen?.title ?? null,
      rawInput: toolCall.rawInput !== undefined ? toolCall.rawInput : (toolCall.args !== undefined ? toolCall.args : seen?.rawInput),
    };

    // Refuse one-shot runs, idle turns, opaque `think` requests, and requests lacking `allow_once` with no card.
    if (this.config.oneShot || !this.onMessage || call.kind === "think" || !options.some((o) => o.kind === "allow_once")) {
      return permissionResponse(options, false);
    }

    // Refuse writes (`edit`, `delete`, `move`), `switch_mode`, `fetch`, non-allowlisted
    // `execute` commands, and out-of-root reads/searches outright, with no Allow card.
    if (!(await acpReviewAllows(call, { root: this.config.cwd }))) {
      return permissionResponse(options, false);
    }
    if (signal.aborted || this.modeViolationError || !this.onMessage) {
      return { outcome: { outcome: "cancelled" } };
    }

    const { toolName, toolInput } = extractToolInfo(toolCall, seen);
    const title = permissionCardTitle(call);

    return new Promise<RequestPermissionResponse>((resolve) => {
      const finish = (response: RequestPermissionResponse) => {
        if (!this.pendingPermissions.delete(requestId)) return;
        signal.removeEventListener("abort", onAbort);
        resolve(response);
      };
      const onAbort = () => finish({ outcome: { outcome: "cancelled" } });
      if (signal.aborted) return resolve({ outcome: { outcome: "cancelled" } });
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingPermissions.set(requestId, { toolUseId, options, resolve: finish });

      const msg: AIPermissionRequestMessage = {
        type: "permission_request",
        requestId,
        toolName,
        toolInput,
        title,
        toolUseId,
      };
      this.onMessage?.(msg);
    });
  }

  respondToPermission(requestId: string, allow: boolean): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;
    const response = permissionResponse(pending.options, allow);
    if (allow && response.outcome.outcome === "selected" && pending.toolUseId) {
      this.allowedCalls.add(pending.toolUseId);
    }
    pending.resolve(response);
  }

  async *query(prompt: string): AsyncIterable<AIMessage> {
    const started = this.startQuery();
    if (!started) {
      yield BaseSession.BUSY_ERROR;
      return;
    }
    const { gen, signal } = started;

    // Surface a read-only violation that occurred while idle between turns instead
    // of silently clearing it and spawning a fresh process.
    if (this.modeViolationError) {
      const violation = this.modeViolationError;
      this.modeViolationError = null;
      try {
        yield { type: "error", error: violation, code: "antigravity_read_only_violation" };
      } finally {
        this.endQuery(gen);
      }
      return;
    }

    const queue: AIMessage[] = [];
    let wake: (() => void) | null = null;
    let done = false;
    let fatalSent = false;
    const push = (msg: AIMessage) => { queue.push(msg); wake?.(); };
    const finish = () => { done = true; wake?.(); };
    const reportFatal = (message: string) => {
      if (fatalSent) return;
      fatalSent = true;
      this.modeViolationError = null;
      push({ type: "error", error: message, code: "antigravity_read_only_violation" });
      finish();
    };
    this.toldUnasked.clear();
    // Register before ensureSession so a violation during setup or the gap before prompt still reports.
    this.onFatalError = reportFatal;

    try {
      const { client, sessionId, resetNotice } = await this.ensureSession(signal);
      if (signal.aborted) return;

      if (fatalSent || this.modeViolationError || this.client !== client || !this.readOnlyLocked || !isReadOnlyMode(this.currentMode)) {
        reportFatal(this.modeViolationError ?? "Antigravity switched out of its read-only mode, so Plannotator stopped the session.");
        while (queue.length > 0) yield queue.shift()!;
        return;
      }

      if (resetNotice) push({ type: "notice", notice: resetNotice });

      const text = buildEffectivePrompt(prompt, this.config.systemPrompt, this._firstQuerySent);
      this.hadPriorTurn = true;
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
        .then(async (res) => {
          await this.flushPendingChecks();
          if (signal.aborted || fatalSent || this.modeViolationError) return;
          this._firstQuerySent = true;
          const stopErr = stopReasonError(String(res.stopReason), oneShotCancelled);
          push(stopErr ? { type: "error", error: stopErr, code: "antigravity_acp_error" } : { type: "result", sessionId: this.id, success: true });
        })
        .catch(async (err) => {
          await this.flushPendingChecks();
          if (!signal.aborted && !fatalSent && !this.modeViolationError) {
            const message = acpSignedOut(err) ? SIGNED_OUT_MESSAGE : await client.describeFailure(err);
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
        this.onFatalError = null;
        if (!turnDone && !fatalSent && !this.modeViolationError) {
          void client.cancel(sessionId);
          this.cancelPendingPermissions();
        }
        void turn;
      }
    } catch (err) {
      if (fatalSent) {
        while (queue.length > 0) yield queue.shift()!;
      } else if (!signal.aborted) {
        const violation = this.modeViolationError;
        if (violation) {
          this.modeViolationError = null;
          yield { type: "error", error: violation, code: "antigravity_read_only_violation" };
        } else {
          yield { type: "error", error: toChildError(err).message, code: "provider_error" };
        }
      }
    } finally {
      this.onFatalError = null;
      this.endQuery(gen);
    }
  }

  private cancelPendingPermissions(): void {
    for (const pending of [...this.pendingPermissions.values()]) pending.resolve({ outcome: { outcome: "cancelled" } });
  }

  dispose(): void {
    this.abort();
    this.cancelPendingPermissions();
    this.readOnlyLocked = false;
    const client = this.client;
    this.client = null;
    client?.dispose();
    this.config.onDispose?.();
  }
}

registerProviderFactory(PROVIDER_NAME, async (config) => new AntigravitySDKProvider(config as AntigravitySDKConfig));

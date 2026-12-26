/**
 * "Ask this session" for Antigravity (`agy` CLI, App, and IDE): routes Ask AI
 * questions back to the originating Antigravity conversation through the local
 * language server (`ConversationService/GetConversation` when available, else
 * `agentapi get-conversation-metadata` + transcript tail; `agentapi
 * send-message` via `inbox-antigravity-wake.ts`) and reads the reply from
 * `brain/<id>/.system_generated/logs/transcript_full.jsonl` (or
 * `transcript.jsonl`).
 *
 * The CSRF token stays in memory and is passed only in the loopback
 * `x-antigravity-csrf-token` header and the child `agentapi` environment,
 * never logged or sent to the browser. `agentapi` has no cancel call, so
 * `interruptible` is `false`.
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  SessionBridge,
  SessionBridgeAskRequest,
  SessionBridgeSink,
  SessionBridgeStatus,
} from "@plannotator/ai/session-bridge";
import {
  antigravityLoopbackAddress,
  INBOX_ANTIGRAVITY_DATA_DIRS,
  isAntigravityConversationId,
  isAntigravityToken,
} from "@plannotator/core/inbox-types";
import { createAgentEnvironmentFor, type AgentEnvironment, type AgentRunResult } from "./inbox-agents";
import {
  ANTIGRAVITY_NOT_FOUND,
  ANTIGRAVITY_NOT_SENT,
  INBOX_ANTIGRAVITY_SEND_TIMEOUT_MS,
  antigravityAgentApiAnswer,
  findAntigravityAgentApiClient,
  readAntigravityFileTail,
  runAntigravityAgentApi,
} from "./inbox-antigravity-wake";

const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 128 * 1024;
const TRANSCRIPT_FILES = ["transcript_full.jsonl", "transcript.jsonl"] as const;

export interface AntigravitySessionBridgeConfig {
  readonly conversationId: string;
  readonly address: string;
  readonly token: string;
  readonly dataDir: string;
  readonly agentApiExe?: string;
}

export type AgentApiRunResult = AgentRunResult;

export type AgentApiRunner = (
  command: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  },
) => Promise<AgentRunResult>;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface AntigravitySessionBridgeOptions {
  readonly pollMs?: number;
  readonly deadlineMs?: number;
  readonly probeTimeoutMs?: number;
  readonly metadataTimeoutMs?: number;
  readonly sendTimeoutMs?: number;
  readonly refreshThrottleMs?: number;
  readonly idleGracePolls?: number;
  readonly maxUnknownProbes?: number;
  readonly maxConversationBytes?: number;
  readonly fallbackQuietMs?: number;
  readonly fetch?: FetchLike;
  readonly environment?: AgentEnvironment;
  readonly runAgentApi?: AgentApiRunner;
  readonly agentApiClient?: readonly string[] | null;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly which?: (cmd: string) => string | null;
  readonly appClients?: readonly string[];
  readonly now?: () => number;
}

interface TranscriptEntry {
  readonly source?: unknown;
  readonly type?: unknown;
  readonly status?: unknown;
  readonly content?: unknown;
  readonly tool_calls?: unknown;
}

interface TranscriptCursor {
  offset: number;
  decoder: StringDecoder;
  remainder: string;
  entries: TranscriptEntry[];
}

type ConversationProbe =
  | { readonly kind: "ok"; readonly status: "ready" | "busy" }
  | { readonly kind: "gone" }
  | { readonly kind: "unknown" };

/**
 * Extract Antigravity session bridge config from the environment variables
 * Antigravity sets on commands its agent runs.
 */
export function antigravitySessionBridgeConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly homeDir?: string } = {},
): AntigravitySessionBridgeConfig | undefined {
  const conversationId = env.ANTIGRAVITY_CONVERSATION_ID?.trim();
  const address = antigravityLoopbackAddress(env.ANTIGRAVITY_LS_ADDRESS);
  const token = env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!isAntigravityConversationId(conversationId) || !address || !isAntigravityToken(token)) {
    return undefined;
  }
  const home = options.homeDir ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const dataDir = env.ANTIGRAVITY_APP_DATA_DIR?.trim() || join(home, ".gemini", INBOX_ANTIGRAVITY_DATA_DIRS.cli);
  const agentApiExe = env.ANTIGRAVITY_AGENTAPI_EXE?.trim() || undefined;
  return {
    conversationId: conversationId.toLowerCase(),
    address,
    token,
    dataDir,
    ...(agentApiExe ? { agentApiExe } : {}),
  };
}

/**
 * Decide whether a CLI launch (`review`, `annotate`, `last`) should attach an
 * in-process Antigravity session bridge and build it when eligible.
 */
export function createAntigravityCliSessionBridge(options: {
  readonly origin: string;
  readonly hasOuterPullBridge: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isPrintRun: () => boolean;
  readonly homeDir?: string;
  readonly bridgeOptions?: AntigravitySessionBridgeOptions;
}): AntigravitySessionBridge | undefined {
  if (options.hasOuterPullBridge || options.origin !== "antigravity" || options.isPrintRun()) {
    return undefined;
  }
  const config = antigravitySessionBridgeConfigFromEnv(options.env, { homeDir: options.homeDir });
  if (!config) return undefined;
  const bridge = new AntigravitySessionBridge(config, options.bridgeOptions);
  void bridge.refresh();
  return bridge;
}

async function cappedText(response: Response, maxBytes: number): Promise<{ text: string | null; oversized: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: null, oversized: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => {});
      return { text: null, oversized: true };
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(combined), oversized: false };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const isSystemMessage = (e: TranscriptEntry) => e.source === "SYSTEM" || e.type === "SYSTEM_MESSAGE";
const isForeignPrompt = (e: TranscriptEntry) =>
  e.source === "USER" || e.source === "USER_EXPLICIT" || e.type === "USER_INPUT";
const isPlannerResponse = (e: TranscriptEntry) => e.source === "MODEL" && e.type === "PLANNER_RESPONSE";
/** What agy writes for the answer or the tool step a person stopped. */
const isStopped = (e: TranscriptEntry) => e.source === "MODEL" && e.status === "CANCELED";

function toolCallNames(entry: TranscriptEntry): string[] {
  if (!Array.isArray(entry.tool_calls)) return [];
  const names: string[] = [];
  for (const call of entry.tool_calls as Array<{ name?: unknown }>) {
    if (call && typeof call === "object" && typeof call.name === "string" && call.name.trim()) {
      names.push(call.name.trim());
    }
  }
  return names;
}

function matchesSentPrompt(content: unknown, sentText: string): boolean {
  if (typeof content !== "string" || !content) return false;
  if (content.includes(sentText)) return true;
  return sentText.length > 120 && content.includes(sentText.slice(-120));
}

function readIncrementalTranscript(filePath: string, cursor: TranscriptCursor): TranscriptEntry[] {
  if (!existsSync(filePath)) return cursor.entries;
  let size: number;
  try {
    size = statSync(filePath).size;
  } catch {
    return cursor.entries;
  }
  if (size < cursor.offset) {
    cursor.offset = 0;
    cursor.decoder = new StringDecoder("utf8");
    cursor.remainder = "";
    cursor.entries = [];
  }
  if (size === cursor.offset) return cursor.entries;
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(size - cursor.offset);
    const n = readSync(fd, buf, 0, buf.length, cursor.offset);
    if (n <= 0) return cursor.entries;
    cursor.offset += n;
    const lines = (cursor.remainder + cursor.decoder.write(buf.subarray(0, n))).split(/\r?\n/);
    cursor.remainder = lines.pop() ?? "";
    for (const line of lines) {
      const parsed = line.trim() ? parseJsonObject(line) : null;
      if (parsed) cursor.entries.push(parsed as TranscriptEntry);
    }
    const trailing = cursor.remainder.trim() ? parseJsonObject(cursor.remainder) : null;
    if (trailing) {
      cursor.entries.push(trailing as TranscriptEntry);
      cursor.remainder = "";
    }
  } catch {
    // Ignore transient reads while the file is being written.
  } finally {
    if (fd !== null) closeSync(fd);
  }
  return cursor.entries;
}

function inferStatusFromTranscriptTail(
  logsDirs: readonly string[],
  now: () => number,
  quietMs: number,
): "ready" | "busy" | "unknown" {
  for (const dir of logsDirs) {
    for (const name of TRANSCRIPT_FILES) {
      const filePath = join(dir, name);
      if (!existsSync(filePath)) continue;
      try {
        const stat = statSync(filePath);
        if (stat.size === 0) continue;
        const quiet = now() - stat.mtimeMs >= quietMs;
        const text = readAntigravityFileTail(filePath, TRANSCRIPT_TAIL_BYTES);
        if (text === null) return "busy";
        const lines = text.split(/\r?\n/);
        if (stat.size > TRANSCRIPT_TAIL_BYTES && lines.length > 0) lines.shift();
        const nonEmpty = lines.filter((line) => line.trim().length > 0);
        if (nonEmpty.length === 0) return stat.size > TRANSCRIPT_TAIL_BYTES ? (quiet ? "ready" : "busy") : "unknown";
        const last = parseJsonObject(nonEmpty[nonEmpty.length - 1]!) as TranscriptEntry | null;
        if (!last) return quiet ? "ready" : "busy";
        if (isPlannerResponse(last) && (last.status === "DONE" || last.status === undefined || isStopped(last)) && toolCallNames(last).length === 0) {
          return "ready";
        }
        return quiet ? "ready" : "busy";
      } catch {
        return "busy";
      }
    }
  }
  return "unknown";
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class AntigravitySessionBridge implements SessionBridge {
  readonly host = "antigravity" as const;
  readonly modes = { turn: true, transient: false };
  /** Antigravity's agentapi has no cancel endpoint: Stop only stops listening. */
  readonly interruptible = false;

  private readonly config: AntigravitySessionBridgeConfig;
  private readonly opts: {
    pollMs: number;
    deadlineMs: number;
    probeTimeoutMs: number;
    metadataTimeoutMs: number;
    sendTimeoutMs: number;
    refreshThrottleMs: number;
    idleGracePolls: number;
    maxUnknownProbes: number;
    maxConversationBytes: number;
    fallbackQuietMs: number;
    fetchImpl: FetchLike;
    appClients?: readonly string[];
    explicitClient?: readonly string[] | null;
    now: () => number;
  };
  private readonly environment: AgentEnvironment;
  private readonly logsDirs: readonly string[];

  private currentStatus: SessionBridgeStatus;
  private lastRefreshAt = 0;
  private lastTailCheckAt = 0;
  private consecutiveUnknowns = 0;
  private useMetadataFallback = false;
  private refreshPromise: Promise<SessionBridgeStatus> | null = null;
  private active: AbortController | undefined;
  private generation = 0;
  private disposed = false;

  constructor(config: AntigravitySessionBridgeConfig, options: AntigravitySessionBridgeOptions = {}) {
    this.config = config;
    const sendTimeoutMs = options.sendTimeoutMs ?? INBOX_ANTIGRAVITY_SEND_TIMEOUT_MS;
    this.opts = {
      pollMs: options.pollMs ?? 400,
      deadlineMs: options.deadlineMs ?? 30 * 60_000,
      probeTimeoutMs: options.probeTimeoutMs ?? 2_000,
      sendTimeoutMs,
      metadataTimeoutMs: options.metadataTimeoutMs ?? sendTimeoutMs,
      refreshThrottleMs: options.refreshThrottleMs ?? 1_000,
      idleGracePolls: options.idleGracePolls ?? 6,
      maxUnknownProbes: options.maxUnknownProbes ?? 5,
      maxConversationBytes: options.maxConversationBytes ?? MAX_CONVERSATION_BYTES,
      fallbackQuietMs: options.fallbackQuietMs ?? 15_000,
      fetchImpl: options.fetch ?? fetch,
      appClients: options.appClients,
      explicitClient: options.agentApiClient,
      now: options.now ?? Date.now,
    };

    const env = options.env ?? process.env;
    const home = options.homeDir ?? env.HOME ?? env.USERPROFILE ?? homedir();
    const baseEnv = options.environment ?? createAgentEnvironmentFor({
      platform: options.platform ?? process.platform,
      homeDir: home,
      env,
    });
    this.environment = {
      ...baseEnv,
      which: options.which ?? baseEnv.which,
      run: options.runAgentApi
        ? (argv, runOpts) => options.runAgentApi!(argv, { env: runOpts.env ?? {}, timeoutMs: runOpts.timeoutMs, signal: runOpts.signal })
        : baseEnv.run,
    };

    const dataDirs = [
      config.dataDir,
      ...(process.env.PLANNOTATOR_TEST_SANDBOX && !options.homeDir
        ? []
        : Object.values(INBOX_ANTIGRAVITY_DATA_DIRS)
            .map((dir) => join(home, ".gemini", dir))
            .filter((dir) => dir !== config.dataDir)),
    ];
    this.logsDirs = dataDirs.map((dir) => join(dir, "brain", config.conversationId, ".system_generated", "logs"));
    this.currentStatus = inferStatusFromTranscriptTail(this.logsDirs, this.opts.now, this.opts.fallbackQuietMs) === "busy"
      ? "busy"
      : "ready";
  }

  private resolveClient(): string[] | null {
    if (this.opts.explicitClient !== undefined) return this.opts.explicitClient ? [...this.opts.explicitClient] : null;
    return findAntigravityAgentApiClient(this.environment, {
      dataDir: this.config.dataDir,
      agentApiExe: this.config.agentApiExe,
      appClients: this.opts.appClients,
    });
  }

  private runApi(args: readonly string[], timeoutMs: number, signal?: AbortSignal, client?: readonly string[] | null): Promise<AgentRunResult> {
    return runAntigravityAgentApi(this.environment, this.config, args, {
      timeoutMs,
      signal,
      appClients: this.opts.appClients,
      client: client !== undefined ? client : this.opts.explicitClient,
      stripSessionEnv: true,
    });
  }

  status(): SessionBridgeStatus {
    if (this.disposed) return "gone";
    if (this.active) return "busy";
    const now = this.opts.now();
    if (this.useMetadataFallback && this.currentStatus !== "gone" && now - this.lastTailCheckAt >= this.opts.refreshThrottleMs) {
      this.lastTailCheckAt = now;
      const inferred = inferStatusFromTranscriptTail(this.logsDirs, this.opts.now, this.opts.fallbackQuietMs);
      if (inferred !== "unknown") this.currentStatus = inferred;
    }
    if (!this.refreshPromise && now - this.lastRefreshAt >= (this.useMetadataFallback ? Math.max(this.opts.refreshThrottleMs, this.opts.fallbackQuietMs) : this.opts.refreshThrottleMs)) {
      void this.refresh();
    }
    return this.currentStatus;
  }

  private applyProbe(probe: ConversationProbe): SessionBridgeStatus {
    if (this.disposed) return "gone";
    if (probe.kind === "ok") {
      this.consecutiveUnknowns = 0;
      this.currentStatus = probe.status;
    } else if (probe.kind === "gone") {
      this.consecutiveUnknowns = 0;
      this.currentStatus = "gone";
    } else if (++this.consecutiveUnknowns >= this.opts.maxUnknownProbes) {
      this.currentStatus = "gone";
    }
    this.lastRefreshAt = this.opts.now();
    return this.currentStatus;
  }

  async refresh(signal?: AbortSignal): Promise<SessionBridgeStatus> {
    if (this.disposed) return "gone";
    if (this.refreshPromise) return this.refreshPromise;
    const gen = this.generation;
    const promise = (async () => {
      try {
        const probe = await this.probeStatus(signal);
        // Ignore stale background refresh results if an ask started while it was in flight.
        if (this.active || gen !== this.generation) return this.status();
        return this.applyProbe(probe);
      } catch {
        return this.currentStatus;
      } finally {
        this.refreshPromise = null;
      }
    })();
    this.refreshPromise = promise;
    return promise;
  }

  private async probeStatus(signal?: AbortSignal, quietMs = this.opts.fallbackQuietMs): Promise<ConversationProbe> {
    if (this.useMetadataFallback) return this.probeViaMetadata(signal, quietMs);
    const host = this.config.address.replace(/^localhost:/, "127.0.0.1:");
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), this.opts.probeTimeoutMs);
    try {
      const response = await this.opts.fetchImpl(
        `http://${host}/product.v1.ConversationService/GetConversation`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": this.config.token,
          },
          body: JSON.stringify({ conversationId: this.config.conversationId }),
          redirect: "manual",
          signal: controller.signal,
        },
      );
      if ((response.status >= 300 && response.status < 400) || response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => {});
        return { kind: "gone" };
      }
      if (response.status === 200) {
        const { text, oversized } = await cappedText(response, this.opts.maxConversationBytes);
        if (oversized) {
          this.useMetadataFallback = true;
          return this.probeViaMetadata(signal, quietMs);
        }
        const parsed = text !== null ? parseJsonObject(text) : null;
        if (!parsed) return { kind: "unknown" };
        const state = parsed.state && typeof parsed.state === "object" && !Array.isArray(parsed.state)
          ? (parsed.state as Record<string, unknown>)
          : null;
        const runState = typeof state?.runState === "string" && state.runState.length > 0 ? state.runState : null;
        return { kind: "ok", status: runState && runState !== "RUN_STATE_IDLE" ? "busy" : "ready" };
      }
      if (response.status === 404) {
        const { text } = await cappedText(response, 8192);
        const parsed = text !== null ? parseJsonObject(text) : null;
        // Connect NotFound means the conversation is gone; agy CLI's plain 404 or
        // Connect unimplemented means GetConversation is not mounted on this server.
        if (parsed?.code === "not_found") return { kind: "gone" };
        this.useMetadataFallback = true;
        return this.probeViaMetadata(signal, quietMs);
      }
      void response.body?.cancel().catch(() => {});
      return { kind: "unknown" };
    } catch {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      return { kind: "unknown" };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async probeViaMetadata(signal: AbortSignal | undefined, quietMs: number): Promise<ConversationProbe> {
    const client = this.resolveClient();
    if (!client) return { kind: "unknown" };
    const result = await this.runApi(["get-conversation-metadata", this.config.conversationId], this.opts.metadataTimeoutMs, signal, client);
    if (result.timedOut) return { kind: "unknown" };
    const answer = antigravityAgentApiAnswer(result.stdout);
    const responseObj = answer?.response && typeof answer.response === "object" && !Array.isArray(answer.response)
      ? answer.response
      : null;
    if (result.exitCode === 0 && !answer?.error && responseObj && "conversationMetadata" in responseObj) {
      const inferred = inferStatusFromTranscriptTail(this.logsDirs, this.opts.now, quietMs);
      return inferred === "unknown" ? { kind: "unknown" } : { kind: "ok", status: inferred };
    }
    const words = `${typeof answer?.error === "string" ? answer.error : ""} ${result.stderr}`;
    return ANTIGRAVITY_NOT_FOUND.test(words) || ANTIGRAVITY_NOT_SENT.test(words)
      ? { kind: "gone" }
      : { kind: "unknown" };
  }

  ask(request: SessionBridgeAskRequest, sink: SessionBridgeSink, signal: AbortSignal): void {
    if (this.disposed) return sink.error("gone");
    if (this.active) return sink.error("busy");
    if (request.mode !== "turn") return sink.error("failed", "Antigravity does not expose transient answers.");
    const controller = new AbortController();
    this.active = controller;
    const generation = ++this.generation;
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    void this.answer(request, sink, controller.signal)
      .catch((error: unknown) => {
        sink.error(
          controller.signal.aborted ? "aborted" : "failed",
          controller.signal.aborted
            ? "Stopped listening. The submitted question can continue in Antigravity."
            : error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
        if (generation === this.generation) this.active = undefined;
        if (!this.disposed) void this.refresh();
      });
  }

  private async answer(request: SessionBridgeAskRequest, sink: SessionBridgeSink, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const before = await this.probeStatus(signal);
    const statusBefore = this.applyProbe(before);
    if (before.kind === "gone" || statusBefore === "gone") return sink.error("gone");
    if (before.kind === "ok" && before.status === "busy") return sink.error("busy");
    if (before.kind === "unknown") return sink.error("failed", "Could not confirm Antigravity conversation state before sending.");
    const client = this.resolveClient();
    if (!client) return sink.error("failed", "Antigravity agentapi client not found.");

    const cursors = new Map<string, TranscriptCursor>();
    const candidatePaths: string[] = [];
    for (const dir of this.logsDirs) {
      for (const name of TRANSCRIPT_FILES) {
        const filePath = join(dir, name);
        candidatePaths.push(filePath);
        let offset = 0;
        try { offset = existsSync(filePath) ? statSync(filePath).size : 0; } catch {}
        cursors.set(filePath, { offset, decoder: new StringDecoder("utf8"), remainder: "", entries: [] });
      }
    }

    const sent = await this.runApi(["send-message", this.config.conversationId, request.text], this.opts.sendTimeoutMs, signal, client);
    signal.throwIfAborted();
    const sentJson = antigravityAgentApiAnswer(sent.stdout);
    const errorWords = `${typeof sentJson?.error === "string" ? sentJson.error : ""} ${sent.stderr}`
      .split(this.config.token)
      .join("...");
    if (sent.exitCode !== 0 || sentJson?.error) {
      if (ANTIGRAVITY_NOT_FOUND.test(errorWords) || ANTIGRAVITY_NOT_SENT.test(errorWords)) {
        this.currentStatus = "gone";
        return sink.error("gone", "Antigravity conversation is no longer reachable.");
      }
      return sink.error("failed", errorWords.trim() || `agentapi send-message exited with code ${sent.exitCode}`);
    }

    const deadline = this.opts.now() + this.opts.deadlineMs;
    const emittedTools = new Set<string>();
    const streamedIndices = new Set<number>();
    const completedParts: string[] = [];
    let activePath: string | null = null;
    let sawRunning = false;
    let idleGrace = 0;
    let idleNoMsg = 0;
    let unknownInLoop = 0;
    let lastProbeAt = 0;
    let lastActivityAt = this.opts.now();
    let lastEntryCount = 0;

    const readEntries = (): TranscriptEntry[] => {
      if (activePath) return readIncrementalTranscript(activePath, cursors.get(activePath)!);
      for (const filePath of candidatePaths) {
        const entries = readIncrementalTranscript(filePath, cursors.get(filePath)!);
        if (entries.length > 0) {
          activePath = filePath;
          return entries;
        }
      }
      return [];
    };

    while (this.opts.now() < deadline) {
      signal.throwIfAborted();
      const entries = readEntries();
      if (entries.length !== lastEntryCount) {
        lastEntryCount = entries.length;
        lastActivityAt = this.opts.now();
      }
      const oursIdx = entries.findIndex((e) => isSystemMessage(e) && matchesSentPrompt(e.content, request.text));
      let latestHasTools = false;

      if (oursIdx >= 0) {
        sawRunning = true;
        idleNoMsg = 0;
        let completed = false;
        let foreign = false;
        let stopped = false;

        for (let i = oursIdx + 1; i < entries.length; i++) {
          const entry = entries[i]!;
          if (isForeignPrompt(entry)) { foreign = true; break; }
          if (isSystemMessage(entry) && completedParts.length > 0 && !latestHasTools) { completed = true; break; }
          if (!isPlannerResponse(entry)) continue;
          if (isStopped(entry)) { stopped = true; break; }
          const tools = toolCallNames(entry);
          latestHasTools = tools.length > 0;
          tools.forEach((name, t) => {
            const key = `${i}:${t}`;
            if (!emittedTools.has(key)) { emittedTools.add(key); sink.tool?.(name); }
          });
          const content = typeof entry.content === "string" ? entry.content.trim() : "";
          const done = entry.status === "DONE" || entry.status === undefined;
          if (done && content && !streamedIndices.has(i)) {
            streamedIndices.add(i);
            const prefix = completedParts.length > 0 ? "\n\n" : "";
            completedParts.push(content);
            sink.delta(`${prefix}${content}`);
          }
          if (done && content && !latestHasTools) { completed = true; break; }
        }

        if (foreign) {
          return completedParts.length > 0 && !latestHasTools
            ? sink.done(completedParts.join("\n\n"))
            : sink.error("taken_over");
        }
        if (completed) return sink.done(completedParts.join("\n\n"));
        // A stopped tool step ends the turn when nothing follows it.
        const quiet = this.opts.now() - lastActivityAt >= this.opts.fallbackQuietMs;
        if (stopped || (quiet && isStopped(entries[entries.length - 1]!))) return sink.error("failed", "The question was stopped in Antigravity.");
      }

      // On HTTP GetConversation, probe every pollMs. On metadata fallback (agy CLI),
      // avoid spawning agentapi every 400ms; re-check once the transcript goes quiet.
      const due = this.useMetadataFallback
        ? this.opts.now() - lastActivityAt >= this.opts.fallbackQuietMs && this.opts.now() - lastProbeAt >= this.opts.fallbackQuietMs
        : this.opts.now() - lastProbeAt >= this.opts.pollMs;
      if (due) {
        // A sent question ends on what the transcript says: a long answer is written in one piece, after a long quiet.
        const probe = await this.probeStatus(signal, Number.POSITIVE_INFINITY);
        lastProbeAt = this.opts.now();
        const graceNeeded = this.useMetadataFallback ? 1 : this.opts.idleGracePolls;
        if (probe.kind === "ok") {
          unknownInLoop = 0;
          if (probe.status === "busy") {
            sawRunning = true;
            idleGrace = 0;
            idleNoMsg = 0;
          } else if (oursIdx >= 0 && sawRunning && !(this.useMetadataFallback && latestHasTools) && ++idleGrace >= graceNeeded) {
            return completedParts.length > 0 && !latestHasTools
              ? sink.done(completedParts.join("\n\n"))
              : !this.useMetadataFallback && completedParts.length > 0
                ? sink.done(completedParts.join("\n\n"))
                : sink.error("failed", "Antigravity finished the turn without an assistant answer.");
          } else if (oursIdx < 0 && (sawRunning || this.useMetadataFallback) && ++idleNoMsg >= graceNeeded) {
            return sink.error("failed", "Antigravity finished the turn without recording the question in its transcript.");
          }
        } else if (probe.kind === "gone") {
          this.currentStatus = "gone";
          return completedParts.length > 0 && !latestHasTools
            ? sink.done(completedParts.join("\n\n"))
            : sink.error("gone");
        } else if (++unknownInLoop >= this.opts.maxUnknownProbes) {
          this.currentStatus = "gone";
          return sink.error("gone");
        }
      }

      await sleepAbortable(this.opts.pollMs, signal);
    }

    throw new Error("The Antigravity question did not settle in time. Check the Antigravity conversation.");
  }

  detach(): void {
    this.dispose();
  }

  dispose(): void {
    this.disposed = true;
    this.active?.abort();
    this.currentStatus = "gone";
  }
}

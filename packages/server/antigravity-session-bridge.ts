/**
 * "Ask this session" for Antigravity (`agy` CLI, App, and IDE): routes Ask AI
 * questions back to the originating Antigravity conversation through its local
 * language server (`ConversationService/GetConversation`, `agentapi
 * send-message`) and reads the reply incrementally from the conversation's
 * transcript (`brain/<id>/.system_generated/logs/transcript_full.jsonl`,
 * falling back to `transcript.jsonl`).
 *
 * Antigravity exports `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_LS_ADDRESS`,
 * and `ANTIGRAVITY_CSRF_TOKEN` into every shell command its agent runs. This
 * bridge keeps the CSRF token strictly in memory, passes it only in the
 * loopback `x-antigravity-csrf-token` header and the env of its own `agentapi`
 * calls, and never logs or forwards it to the browser.
 *
 * Like T3 Code, Antigravity's `agentapi` has no cancel/interrupt call, so
 * `interruptible` is `false`: Stop stops listening locally and "Interrupt and
 * ask now" is not offered.
 */

import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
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
import { childEnv, childPath } from "@plannotator/shared/child-env";
import { INBOX_ANTIGRAVITY_APP_CLIENT, unwrapWindowsAgentApiShim } from "./inbox-antigravity-wake";

const MAX_CONVERSATION_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 128 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_SEND_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_MS = 400;
const DEFAULT_DEADLINE_MS = 30 * 60_000;
const DEFAULT_REFRESH_THROTTLE_MS = 1_000;
const DEFAULT_IDLE_GRACE_POLLS = 6;
const DEFAULT_MAX_UNKNOWN_PROBES = 5;
const DEFAULT_FALLBACK_QUIET_MS = 15_000;

const NOT_SENT = /connection refused|ANTIGRAVITY_LS_ADDRESS is not set|Unauthenticated|missing CSRF|invalid CSRF|no such host/i;
const NOT_FOUND = /NotFound|not_found|trajectory not found/i;

export interface AntigravitySessionBridgeConfig {
  readonly conversationId: string;
  readonly address: string;
  readonly token: string;
  readonly dataDir: string;
  readonly agentApiExe?: string;
}

export interface AgentApiRunResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type AgentApiRunner = (
  command: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  },
) => Promise<AgentApiRunResult>;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface AntigravitySessionBridgeOptions {
  readonly pollMs?: number;
  readonly deadlineMs?: number;
  readonly probeTimeoutMs?: number;
  readonly sendTimeoutMs?: number;
  readonly refreshThrottleMs?: number;
  readonly idleGracePolls?: number;
  readonly maxUnknownProbes?: number;
  readonly maxConversationBytes?: number;
  readonly fallbackQuietMs?: number;
  readonly fetch?: FetchLike;
  readonly runAgentApi?: AgentApiRunner;
  readonly agentApiClient?: readonly string[] | null;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly which?: (cmd: string) => string | null;
  readonly appClients?: readonly string[];
  readonly now?: () => number;
}

interface TranscriptToolCall {
  readonly name?: unknown;
}

interface TranscriptEntry {
  readonly source?: unknown;
  readonly type?: unknown;
  readonly status?: unknown;
  readonly content?: unknown;
  readonly tool_calls?: unknown;
}

type ConversationProbe =
  | { readonly kind: "ok"; readonly status: "ready" | "busy"; readonly runState: string | null }
  | { readonly kind: "gone" }
  | { readonly kind: "unknown" };

/**
 * Extract Antigravity session bridge config from the environment variables
 * Antigravity sets on commands its agent runs. Returns undefined when any
 * required variable is missing or malformed.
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
  const rawDataDir = env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  const dataDir = rawDataDir && rawDataDir.length > 0
    ? rawDataDir
    : join(home, ".gemini", INBOX_ANTIGRAVITY_DATA_DIRS.cli);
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
  if (options.hasOuterPullBridge) return undefined;
  if (options.origin !== "antigravity") return undefined;
  const config = antigravitySessionBridgeConfigFromEnv(options.env, { homeDir: options.homeDir });
  if (!config) return undefined;
  if (options.isPrintRun()) return undefined;
  const bridge = new AntigravitySessionBridge(config, options.bridgeOptions);
  void bridge.refresh();
  return bridge;
}

/**
 * Locate the `agentapi` command for an Antigravity installation, matching the
 * search order used by `inbox-antigravity-wake.ts` plus `ANTIGRAVITY_AGENTAPI_EXE`.
 */
export function resolveAntigravityAgentApiClient(options: {
  readonly dataDir: string;
  readonly agentApiExe?: string;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly which?: (cmd: string) => string | null;
  readonly appClients?: readonly string[];
  readonly exists?: (path: string) => boolean;
}): string[] | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const exists = options.exists ?? existsSync;
  const which = options.which ?? ((cmd: string) => Bun.which(cmd, { PATH: childPath() }));

  if (options.agentApiExe && exists(options.agentApiExe)) {
    if (platform === "win32" && /\.(?:bat|cmd)$/i.test(options.agentApiExe)) {
      const unwrapped = unwrapWindowsAgentApiShim(options.agentApiExe, exists);
      if (unwrapped) return unwrapped;
      // Never spawn raw .bat/.cmd shims directly with multi-line message text.
    } else {
      const base = basename(options.agentApiExe).toLowerCase();
      if (base === "language_server" || base === "language_server.exe") {
        return [options.agentApiExe, "agentapi"];
      }
      return [options.agentApiExe];
    }
  }

  const shims = platform === "win32" ? ["agentapi.exe", "agentapi.cmd", "agentapi.bat"] : ["agentapi"];
  const dataDirs = [
    options.dataDir,
    ...Object.values(INBOX_ANTIGRAVITY_DATA_DIRS)
      .map((dir) => join(home, ".gemini", dir))
      .filter((dir) => dir !== options.dataDir),
  ];
  for (const dir of dataDirs) {
    for (const name of shims) {
      const candidate = join(dir, "bin", name);
      if (!exists(candidate)) continue;
      if (platform === "win32") {
        if (/\.(?:bat|cmd)$/i.test(candidate)) {
          const unwrapped = unwrapWindowsAgentApiShim(candidate, exists);
          if (unwrapped) return unwrapped;
          continue;
        }
        return [candidate];
      }
      return ["/bin/sh", candidate];
    }
  }

  const agy = which("agy") ?? (!process.env.PLANNOTATOR_TEST_SANDBOX && exists(join(home, ".local", "bin", "agy"))
    ? join(home, ".local", "bin", "agy")
    : null);
  if (agy) {
    if (platform === "win32" && /\.(?:bat|cmd)$/i.test(agy)) {
      const unwrapped = unwrapWindowsAgentApiShim(agy, exists);
      if (unwrapped) return [...unwrapped, "agentapi"];
    } else {
      return [agy, "agentapi"];
    }
  }

  const defaultApps = (): string[] => {
    if (process.env.PLANNOTATOR_TEST_SANDBOX) return [];
    if (platform === "darwin") return [INBOX_ANTIGRAVITY_APP_CLIENT];
    if (platform === "win32") {
      const localAppData =
        Object.entries(env).find(([key, value]) => key.toLowerCase() === "localappdata" && value?.trim())?.[1]?.trim() ||
        join(home, "AppData", "Local");
      return [join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe")];
    }
    return [];
  };
  const apps = options.appClients ?? defaultApps();
  const app = apps.find((path) => exists(path));
  return app ? [app, "agentapi"] : null;
}

function defaultRunAgentApi(
  command: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string>>;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  },
): Promise<AgentApiRunResult> {
  return new Promise((resolve) => {
    const [exe, ...args] = command;
    if (!exe) {
      resolve({ exitCode: 127, timedOut: false, stdout: "", stderr: "no agentapi client" });
      return;
    }
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode, timedOut, stdout, stderr });
    };
    try {
      child = spawn(exe, args, {
        env: childEnv(options.env),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      finish(127);
      return;
    }
    const killChild = () => {
      try { child.kill("SIGTERM"); } catch {}
    };
    const onAbort = () => {
      killChild();
      finish(1);
    };
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
      finish(124);
    }, options.timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", (error) => {
      stderr += error.message;
      finish(127);
    });
    child.once("close", (code) => {
      finish(code ?? 1);
    });
  });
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

const TRANSCRIPT_FILES = ["transcript_full.jsonl", "transcript.jsonl"] as const;

interface TranscriptCursor {
  offset: number;
  decoder: StringDecoder;
  remainder: string;
  entries: TranscriptEntry[];
}

/**
 * Incrementally read appended JSONL entries from a single transcript file
 * starting from `cursor.offset`, using a stateful UTF-8 StringDecoder so
 * multi-byte characters split across read boundaries are never corrupted.
 */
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
  const toRead = size - cursor.offset;
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, cursor.offset);
    if (bytesRead <= 0) return cursor.entries;
    cursor.offset += bytesRead;
    const chunk = cursor.remainder + cursor.decoder.write(buf.subarray(0, bytesRead));
    const lines = chunk.split(/\r?\n/);
    cursor.remainder = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const parsed = parseJsonObject(line);
      if (parsed) cursor.entries.push(parsed as TranscriptEntry);
    }
    if (cursor.remainder.trim()) {
      const trailing = parseJsonObject(cursor.remainder);
      if (trailing) {
        cursor.entries.push(trailing as TranscriptEntry);
        cursor.remainder = "";
      }
    }
  } catch {
    // Ignore transient read errors while the file is being written.
  } finally {
    if (fd !== null) closeSync(fd);
  }
  return cursor.entries;
}

function initialFileSize(filePath: string): number {
  try {
    return existsSync(filePath) ? statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

/**
 * Infer whether a conversation currently has an open/running turn from the tail
 * of its transcript, used when `GetConversation` is unavailable or oversized
 * and only `get-conversation-metadata` confirms liveness.
 *
 * Fails closed: if no transcript file is found, returns `"unknown"` (never
 * blindly assumes `"ready"`); if the last entry exceeds `TRANSCRIPT_TAIL_BYTES`
 * so no complete line could be parsed from a mid-file tail read, returns `"busy"`.
 */
function inferStatusFromTranscriptTail(
  logsDirs: readonly string[],
  options: { readonly now: () => number; readonly quietMs: number },
): "ready" | "busy" | "unknown" {
  for (const logsDir of logsDirs) {
    for (const name of TRANSCRIPT_FILES) {
      const filePath = join(logsDir, name);
      if (!existsSync(filePath)) continue;
      let fd: number | null = null;
      try {
        const stat = statSync(filePath);
        const size = stat.size;
        if (size === 0) continue;
        const quiet = options.now() - stat.mtimeMs >= options.quietMs;
        const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
        const length = size - start;
        fd = openSync(filePath, "r");
        const buf = Buffer.alloc(length);
        const bytesRead = readSync(fd, buf, 0, length, start);
        const text = buf.subarray(0, bytesRead).toString("utf8");
        const lines = text.split(/\r?\n/);
        // If we started mid-file, drop the potentially partial first line.
        if (start > 0 && lines.length > 0) lines.shift();
        const nonEmptyLines = lines.filter((line) => line.trim().length > 0);
        if (nonEmptyLines.length === 0) return start > 0 && !quiet ? "busy" : start > 0 ? "ready" : "unknown";
        // If the final line is still being written (incomplete JSON), treat as busy while active.
        const lastRaw = nonEmptyLines[nonEmptyLines.length - 1]!;
        const lastParsed = parseJsonObject(lastRaw);
        if (!lastParsed) return quiet ? "ready" : "busy";
        const last = lastParsed as TranscriptEntry;
        if (isPlannerResponse(last) && (last.status === "DONE" || last.status === undefined) && toolCallNames(last).length === 0) {
          return "ready";
        }
        // Any open/running/tool-calling/unanswered tail is busy while recent,
        // and settles to ready once the transcript stops changing for quietMs.
        return quiet ? "ready" : "busy";
      } catch {
        return "busy";
      } finally {
        if (fd !== null) closeSync(fd);
      }
    }
  }
  return "unknown";
}

function matchesSentPrompt(content: unknown, sentText: string): boolean {
  if (typeof content !== "string" || !content) return false;
  if (content.includes(sentText)) return true;
  // Match the tail (the actual question) rather than the shared SESSION_ASK_HEADER prefix.
  if (sentText.length > 120) {
    const tail = sentText.slice(-120);
    return content.includes(tail);
  }
  return false;
}

function isSystemMessage(entry: TranscriptEntry): boolean {
  return entry.source === "SYSTEM" || entry.type === "SYSTEM_MESSAGE";
}

function isForeignPrompt(entry: TranscriptEntry): boolean {
  return entry.source === "USER" || entry.type === "USER_INPUT";
}

function isPlannerResponse(entry: TranscriptEntry): boolean {
  return entry.source === "MODEL" && entry.type === "PLANNER_RESPONSE";
}

function toolCallNames(entry: TranscriptEntry): string[] {
  if (!Array.isArray(entry.tool_calls)) return [];
  const names: string[] = [];
  for (const call of entry.tool_calls as TranscriptToolCall[]) {
    if (call && typeof call === "object" && typeof call.name === "string" && call.name.trim()) {
      names.push(call.name.trim());
    }
  }
  return names;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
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
  /** Antigravity's agentapi has no interrupt/cancel endpoint: Stop only stops listening. */
  readonly interruptible = false;

  private readonly config: AntigravitySessionBridgeConfig;
  private readonly pollMs: number;
  private readonly deadlineMs: number;
  private readonly probeTimeoutMs: number;
  private readonly sendTimeoutMs: number;
  private readonly refreshThrottleMs: number;
  private readonly idleGracePolls: number;
  private readonly maxUnknownProbes: number;
  private readonly maxConversationBytes: number;
  private readonly fallbackQuietMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly runAgentApi: AgentApiRunner;
  private readonly resolveClient: () => string[] | null;
  private readonly now: () => number;
  private readonly logsDirs: readonly string[];

  private currentStatus: SessionBridgeStatus = "ready";
  private lastRefreshAt = 0;
  private consecutiveUnknowns = 0;
  private useMetadataFallback = false;
  private refreshing = false;
  private active: AbortController | undefined;
  private generation = 0;
  private disposed = false;

  constructor(config: AntigravitySessionBridgeConfig, options: AntigravitySessionBridgeOptions = {}) {
    this.config = config;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.sendTimeoutMs = options.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
    this.refreshThrottleMs = options.refreshThrottleMs ?? DEFAULT_REFRESH_THROTTLE_MS;
    this.idleGracePolls = options.idleGracePolls ?? DEFAULT_IDLE_GRACE_POLLS;
    this.maxUnknownProbes = options.maxUnknownProbes ?? DEFAULT_MAX_UNKNOWN_PROBES;
    this.maxConversationBytes = options.maxConversationBytes ?? MAX_CONVERSATION_BYTES;
    this.fallbackQuietMs = options.fallbackQuietMs ?? DEFAULT_FALLBACK_QUIET_MS;
    this.fetchImpl = options.fetch ?? fetch;
    this.runAgentApi = options.runAgentApi ?? defaultRunAgentApi;
    this.now = options.now ?? Date.now;
    const home = options.homeDir ?? options.env?.HOME ?? options.env?.USERPROFILE ?? homedir();
    const candidateDataDirs = [
      config.dataDir,
      ...(process.env.PLANNOTATOR_TEST_SANDBOX && !options.homeDir
        ? []
        : Object.values(INBOX_ANTIGRAVITY_DATA_DIRS)
            .map((dir) => join(home, ".gemini", dir))
            .filter((dir) => dir !== config.dataDir)),
    ];
    this.logsDirs = candidateDataDirs.map((dir) =>
      join(dir, "brain", config.conversationId, ".system_generated", "logs"),
    );
    this.resolveClient = () => {
      if (options.agentApiClient !== undefined) {
        return options.agentApiClient ? [...options.agentApiClient] : null;
      }
      return resolveAntigravityAgentApiClient({
        dataDir: config.dataDir,
        agentApiExe: config.agentApiExe,
        homeDir: options.homeDir,
        platform: options.platform,
        env: options.env,
        which: options.which,
        appClients: options.appClients,
      });
    };
  }

  status(): SessionBridgeStatus {
    if (this.disposed) return "gone";
    if (this.active) return "busy";
    if (!this.refreshing && this.now() - this.lastRefreshAt >= this.refreshThrottleMs) {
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
    } else {
      this.consecutiveUnknowns += 1;
      if (this.consecutiveUnknowns >= this.maxUnknownProbes) {
        this.currentStatus = "gone";
      }
    }
    this.lastRefreshAt = this.now();
    return this.currentStatus;
  }

  async refresh(signal?: AbortSignal): Promise<SessionBridgeStatus> {
    if (this.disposed) return "gone";
    if (this.refreshing) return this.currentStatus;
    this.refreshing = true;
    try {
      const probe = await this.probeStatus(signal);
      return this.applyProbe(probe);
    } catch {
      return this.currentStatus;
    } finally {
      this.refreshing = false;
    }
  }

  private async probeStatus(signal?: AbortSignal): Promise<ConversationProbe> {
    if (this.useMetadataFallback) {
      return await this.probeViaMetadata(signal);
    }
    const host = this.config.address.replace(/^localhost:/, "127.0.0.1:");
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), this.probeTimeoutMs);
    try {
      const response = await this.fetchImpl(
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
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        return { kind: "gone" };
      }
      if (response.status === 200) {
        const { text, oversized } = await cappedText(response, this.maxConversationBytes);
        if (oversized) {
          // Remember that this conversation exceeds the GetConversation cap so
          // later polls do not re-download 2 MiB every cycle.
          this.useMetadataFallback = true;
          return await this.probeViaMetadata(signal);
        }
        const parsed = text !== null ? parseJsonObject(text) : null;
        if (!parsed) return { kind: "unknown" };
        const state = parsed.state && typeof parsed.state === "object" && !Array.isArray(parsed.state)
          ? (parsed.state as Record<string, unknown>)
          : null;
        const runState = typeof state?.runState === "string" && state.runState.length > 0
          ? state.runState
          : null;
        const status: "ready" | "busy" =
          runState && runState !== "RUN_STATE_IDLE" ? "busy" : "ready";
        return { kind: "ok", status, runState };
      }
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel().catch(() => {});
        return { kind: "gone" };
      }
      const { text } = await cappedText(response, 8192);
      const parsed = text !== null ? parseJsonObject(text) : null;
      if (response.status === 404) {
        if (parsed?.code === "unimplemented") {
          this.useMetadataFallback = true;
          return await this.probeViaMetadata(signal);
        }
        return { kind: "gone" };
      }
      return { kind: "unknown" };
    } catch {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      return { kind: "unknown" };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  private async probeViaMetadata(signal?: AbortSignal): Promise<ConversationProbe> {
    const client = this.resolveClient();
    if (!client) return { kind: "unknown" };
    const result = await this.runAgentApi(
      [...client, "get-conversation-metadata", this.config.conversationId],
      {
        env: {
          ANTIGRAVITY_LS_ADDRESS: this.config.address,
          ANTIGRAVITY_CSRF_TOKEN: this.config.token,
        },
        timeoutMs: this.probeTimeoutMs,
        signal,
      },
    );
    if (result.timedOut) return { kind: "unknown" };
    const answer = parseJsonObject(result.stdout);
    const responseObj =
      answer?.response && typeof answer.response === "object" && !Array.isArray(answer.response)
        ? (answer.response as Record<string, unknown>)
        : null;
    if (result.exitCode === 0 && !answer?.error && responseObj && "conversationMetadata" in responseObj) {
      // Metadata confirms liveness only; derive ready vs busy from the transcript
      // tail so a running turn is never silently interrupted.
      const inferred = inferStatusFromTranscriptTail(this.logsDirs, {
        now: this.now,
        quietMs: this.fallbackQuietMs,
      });
      if (inferred === "unknown") return { kind: "unknown" };
      return { kind: "ok", status: inferred, runState: null };
    }
    const words = `${typeof answer?.error === "string" ? answer.error : ""} ${result.stderr}`;
    if (NOT_FOUND.test(words) || NOT_SENT.test(words)) {
      return { kind: "gone" };
    }
    return { kind: "unknown" };
  }

  ask(request: SessionBridgeAskRequest, sink: SessionBridgeSink, signal: AbortSignal): void {
    if (this.disposed) {
      sink.error("gone");
      return;
    }
    if (this.active) {
      sink.error("busy");
      return;
    }
    if (request.mode !== "turn") {
      sink.error("failed", "Antigravity does not expose transient answers.");
      return;
    }
    const controller = new AbortController();
    this.active = controller;
    const generation = ++this.generation;
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    void this.answer(request, sink, controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          sink.error("aborted", "Stopped listening. The submitted question can continue in Antigravity.");
        } else {
          sink.error("failed", error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
        if (generation === this.generation) this.active = undefined;
        if (!this.disposed) void this.refresh();
      });
  }

  private async answer(
    request: SessionBridgeAskRequest,
    sink: SessionBridgeSink,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const before = await this.probeStatus(signal);
    const statusBefore = this.applyProbe(before);
    if (before.kind === "gone" || statusBefore === "gone") {
      sink.error("gone");
      return;
    }
    if (before.kind === "ok" && before.status === "busy") {
      sink.error("busy");
      return;
    }
    if (before.kind === "unknown") {
      sink.error("failed", "Could not confirm Antigravity conversation state before sending.");
      return;
    }

    const client = this.resolveClient();
    if (!client) {
      sink.error("failed", "Antigravity agentapi client not found.");
      return;
    }

    // Snapshot byte offsets for candidate transcript files across product data
    // dirs BEFORE sending so we only scan newly appended bytes.
    const cursors = new Map<string, TranscriptCursor>();
    const candidateTranscriptPaths: string[] = [];
    for (const dir of this.logsDirs) {
      for (const name of TRANSCRIPT_FILES) {
        const filePath = join(dir, name);
        candidateTranscriptPaths.push(filePath);
        cursors.set(filePath, {
          offset: initialFileSize(filePath),
          decoder: new StringDecoder("utf8"),
          remainder: "",
          entries: [],
        });
      }
    }

    const sent = await this.runAgentApi(
      [...client, "send-message", this.config.conversationId, request.text],
      {
        env: {
          ANTIGRAVITY_LS_ADDRESS: this.config.address,
          ANTIGRAVITY_CSRF_TOKEN: this.config.token,
        },
        timeoutMs: this.sendTimeoutMs,
        signal,
      },
    );
    signal.throwIfAborted();
    const sentJson = parseJsonObject(sent.stdout);
    const errorWords = `${typeof sentJson?.error === "string" ? sentJson.error : ""} ${sent.stderr}`;
    if (sent.exitCode !== 0 || sentJson?.error) {
      if (NOT_FOUND.test(errorWords) || NOT_SENT.test(errorWords)) {
        this.currentStatus = "gone";
        sink.error("gone", "Antigravity conversation is no longer reachable.");
        return;
      }
      sink.error("failed", errorWords.trim() || `agentapi send-message exited with code ${sent.exitCode}`);
      return;
    }

    const deadline = this.now() + this.deadlineMs;
    const emittedTools = new Set<string>();
    const streamedIndices = new Set<number>();
    const completedParts: string[] = [];
    let activeTranscriptPath: string | null = null;
    let sawRunning = false;
    let idleGraceCount = 0;
    let idleWithoutMessagePolls = 0;
    let unknownInLoop = 0;
    let lastProbeAt = 0;

    const readActiveEntries = (): TranscriptEntry[] => {
      if (activeTranscriptPath) {
        return readIncrementalTranscript(activeTranscriptPath, cursors.get(activeTranscriptPath)!);
      }
      for (const filePath of candidateTranscriptPaths) {
        const entries = readIncrementalTranscript(filePath, cursors.get(filePath)!);
        if (entries.length > 0) {
          activeTranscriptPath = filePath;
          return entries;
        }
      }
      return [];
    };

    while (this.now() < deadline) {
      signal.throwIfAborted();
      const entries = readActiveEntries();
      let oursIdx = -1;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        if (isSystemMessage(entry) && matchesSentPrompt(entry.content, request.text)) {
          oursIdx = i;
          break;
        }
      }

      if (oursIdx >= 0) {
        // Seeing our message in the transcript proves the turn started, even if
        // a fast turn finishes before any poll observes RUN_STATE_RUNNING.
        sawRunning = true;
        idleWithoutMessagePolls = 0;
        let latestPlannerHasTools = false;
        let turnCompletedInTranscript = false;
        let foreignFound = false;

        for (let i = oursIdx + 1; i < entries.length; i++) {
          const entry = entries[i]!;
          if (isForeignPrompt(entry)) {
            foreignFound = true;
            break;
          }
          if (isSystemMessage(entry) && completedParts.length > 0 && !latestPlannerHasTools) {
            turnCompletedInTranscript = true;
            break;
          }
          if (!isPlannerResponse(entry)) continue;
          const tools = toolCallNames(entry);
          latestPlannerHasTools = tools.length > 0;
          for (let t = 0; t < tools.length; t++) {
            const key = `${i}:${t}`;
            if (!emittedTools.has(key)) {
              emittedTools.add(key);
              sink.tool?.(tools[t]!);
            }
          }
          const content = typeof entry.content === "string" ? entry.content.trim() : "";
          const done = entry.status === "DONE" || entry.status === undefined;
          if (done && content && !streamedIndices.has(i)) {
            const prefix = completedParts.length > 0 ? "\n\n" : "";
            streamedIndices.add(i);
            completedParts.push(content);
            sink.delta(`${prefix}${content}`);
          }
          if (done && content && !latestPlannerHasTools) {
            turnCompletedInTranscript = true;
            break;
          }
        }

        if (foreignFound) {
          if (completedParts.length > 0 && !latestPlannerHasTools) {
            sink.done(completedParts.join("\n\n"));
          } else {
            sink.error("taken_over");
          }
          return;
        }

        if (turnCompletedInTranscript) {
          sink.done(completedParts.join("\n\n"));
          return;
        }

        const shouldProbe = this.now() - lastProbeAt >= this.pollMs;
        const probe = shouldProbe ? await this.probeStatus(signal) : { kind: "unknown" as const };
        if (shouldProbe) lastProbeAt = this.now();

        if (probe.kind === "ok") {
          unknownInLoop = 0;
          if (probe.status === "busy") {
            sawRunning = true;
            idleGraceCount = 0;
          } else if (sawRunning) {
            // Turn returned to idle without a final non-tool PLANNER_RESPONSE
            // (e.g. ended on a tool call, error, or empty reply): settle after grace.
            idleGraceCount += 1;
            if (idleGraceCount >= this.idleGracePolls) {
              if (completedParts.length > 0) {
                sink.done(completedParts.join("\n\n"));
              } else {
                sink.error("failed", "Antigravity finished the turn without an assistant answer.");
              }
              return;
            }
          }
        } else if (probe.kind === "gone") {
          this.currentStatus = "gone";
          if (completedParts.length > 0 && !latestPlannerHasTools) {
            sink.done(completedParts.join("\n\n"));
          } else {
            sink.error("gone");
          }
          return;
        } else if (shouldProbe) {
          unknownInLoop += 1;
          if (unknownInLoop >= this.maxUnknownProbes) {
            this.currentStatus = "gone";
            sink.error("gone");
            return;
          }
        }
      } else {
        const probe = await this.probeStatus(signal);
        lastProbeAt = this.now();
        if (probe.kind === "ok") {
          unknownInLoop = 0;
          if (probe.status === "busy") {
            sawRunning = true;
            idleWithoutMessagePolls = 0;
          } else if (sawRunning) {
            idleWithoutMessagePolls += 1;
            if (idleWithoutMessagePolls >= this.idleGracePolls) {
              sink.error("failed", "Antigravity finished the turn without recording the question in its transcript.");
              return;
            }
          }
        } else if (probe.kind === "gone") {
          this.currentStatus = "gone";
          sink.error("gone");
          return;
        } else {
          unknownInLoop += 1;
          if (unknownInLoop >= this.maxUnknownProbes) {
            this.currentStatus = "gone";
            sink.error("gone");
            return;
          }
        }
      }

      await sleepAbortable(this.pollMs, signal);
    }

    sink.error("failed", "The Antigravity question did not settle in time. Check the Antigravity conversation.");
  }

  detach(): void {
    this.dispose();
  }

  dispose(): void {
    this.disposed = true;
    this.currentStatus = "gone";
    this.active?.abort();
  }
}

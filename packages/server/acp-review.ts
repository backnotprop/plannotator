/**
 * A code review run over the Agent Client Protocol: Antigravity's `agy acp`
 * (the engine in marker-review.ts with `acp: true`).
 *
 * One process per review job, through Plannotator's ACP client
 * (packages/acp-client/client.ts, the one Guided Reviews in VS Code use):
 * `initialize`, `session/new { cwd, mcpServers: [] }`, the requested model and
 * effort through `session/set_config_option` when the session offers them, ONE
 * `session/prompt` with the same review prompt every marker engine gets, then
 * the process group is stopped. The turn is written to stdout as NDJSON
 * (`AcpReviewEvent`), so the job's shared marker reducer, parser and live-log
 * formatter take it as they take Cursor's or Pi's stream.
 *
 * The run looks like a child process to the job handlers of both runtimes
 * (Bun's `exited`/async-iterable streams, Node's `close` event and `data`
 * streams): `AcpReviewProcess`.
 *
 * Permissions (`acpReviewPermission`), the nearest ACP equivalent of the other
 * review agents' read-only modes: reads, searches and thinking are allowed
 * once; a shell command only when it is one plain command Claude's review job
 * allowlist admits (claudeJobAdmitsPlainCommand); every other request (edits,
 * deletes, moves, fetches, mode switches, anything unknown) is refused. The
 * client offers no file writing and no terminal (CLIENT_CAPABILITIES), so an
 * agent asking the client for either is refused too. A tool the agent runs
 * WITHOUT asking is outside this: what agy runs unasked is its own settings'.
 *
 * Node APIs only: vendored into the Pi build (vendor.sh).
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { RequestPermissionRequest, RequestPermissionResponse, SessionConfigOption, SessionNotification } from "@agentclientprotocol/sdk";
import { ACP_AUTH_REQUIRED_CODE, AcpClient, readEffortSelect, readModelSelect, type AcpClientInfo } from "@plannotator/acp-client/client";
import { claudeJobAdmitsPlainCommand } from "./claude-review";
import type { AcpReviewEvent } from "./marker-review";

const CLIENT_INFO: AcpClientInfo = { name: "plannotator-review", title: "Plannotator", version: "1" };

/** How long `agy acp` gets to answer `initialize` before the job fails. */
export const ACP_REVIEW_INITIALIZE_MS = 60_000;
/** How long `session/new` (and the model/effort choice) gets. */
export const ACP_REVIEW_SESSION_MS = 60_000;

/** The run line's error when agy has no sign-in (the review job's words). */
export const ACP_REVIEW_SIGNED_OUT = "Antigravity isn't signed in. Run agy in Terminal, then try again.";

/** agy's answer for no credentials: ACP's "authentication required" code with words about sign-in (inbox-launch-antigravity.ts antigravitySignedOut). */
export function acpReviewSignedOut(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : typeof (err as { message?: unknown } | null)?.message === "string" ? String((err as { message: string }).message) : String(err);
  return code === ACP_AUTH_REQUIRED_CODE && /auth|credential|sign.?in|log.?in/i.test(message);
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

interface ToolCallSeen {
  kind?: string | null;
  title?: string | null;
  rawInput?: unknown;
}

const ALLOWED_KINDS: ReadonlySet<string> = new Set(["read", "search", "think"]);

/** The shell command an `execute` tool call names, from its raw input. */
export function acpCommandOf(rawInput: unknown): string | null {
  if (typeof rawInput === "string") return rawInput;
  if (!rawInput || typeof rawInput !== "object") return null;
  const input = rawInput as Record<string, unknown>;
  for (const key of ["command", "commandLine", "CommandLine", "cmd"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value.join(" ");
  }
  return null;
}

/**
 * Whether the review lets this tool call run: reads, searches and thinking;
 * a shell command only when Claude's review allowlist admits it. Everything
 * else is refused.
 */
export function acpReviewAllows(call: ToolCallSeen): boolean {
  const kind = typeof call.kind === "string" ? call.kind : "";
  if (ALLOWED_KINDS.has(kind)) return true;
  if (kind === "execute") return claudeJobAdmitsPlainCommand(acpCommandOf(call.rawInput));
  return false;
}

/**
 * The answer to a permission request. Allow picks only an option of ACP's
 * `allow_once` kind (never "always"); refuse picks `reject_once`, else another
 * reject kind, else an option named Deny or Reject; with none that fits, the
 * request is answered cancelled. `seen` is what earlier `tool_call` updates
 * said about the same call (a request may carry only its id).
 */
export function acpReviewPermission(request: RequestPermissionRequest, seen?: ToolCallSeen): { response: RequestPermissionResponse; allowed: boolean; call: ToolCallSeen } {
  const call: ToolCallSeen = {
    kind: request.toolCall.kind ?? seen?.kind ?? null,
    title: request.toolCall.title ?? seen?.title ?? null,
    rawInput: request.toolCall.rawInput ?? seen?.rawInput,
  };
  const allowed = acpReviewAllows(call);
  const options = request.options;
  const option = allowed
    ? options.find((o) => o.kind === "allow_once")
    : (options.find((o) => o.kind === "reject_once")
      ?? options.find((o) => typeof o.kind === "string" && o.kind.startsWith("reject_"))
      ?? options.find((o) => !o.kind && /^(deny|reject)\b/i.test(String(o.name ?? o.optionId))));
  const response: RequestPermissionResponse = option
    ? { outcome: { outcome: "selected", optionId: option.optionId } }
    : { outcome: { outcome: "cancelled" } };
  return { response, allowed: allowed && !!option, call };
}

// ---------------------------------------------------------------------------
// The run, as a child process
// ---------------------------------------------------------------------------

export interface AcpReviewOptions {
  /** The program (`agy`, by name or path) and its arguments (`["acp"]`). */
  command: string[];
  cwd: string;
  /** The job's whole environment (its PATH included, used as it is). */
  env: Record<string, string | undefined>;
  /** The review prompt: the turn's only text. */
  prompt: string;
  /** A model id from the session's model select; absent or not offered: the agent's default. */
  model?: string;
  /** An effort id from the session's effort select; absent or not offered: the agent's default. */
  effort?: string;
  initializeTimeoutMs?: number;
  sessionTimeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * One ACP review turn that reads as a child process: `stdout` carries the
 * NDJSON events, `stderr` the agent's own stderr and the failure's words,
 * `exited` (Bun) and the `close` event (Node) give the exit code: 0 when the
 * turn ended (the reducer judges a refusal or a limit), 1 when it failed or
 * was stopped. `kill` cancels the turn and stops the process group.
 */
export class AcpReviewProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = null;
  pid: number | undefined = undefined;
  exitCode: number | null = null;
  readonly exited: Promise<number>;
  private resolveExit!: (code: number) => void;
  private client: AcpClient | null = null;
  private sessionId: string | null = null;
  private killed = false;
  private readonly controller = new AbortController();
  private readonly toolCalls = new Map<string, ToolCallSeen>();
  private textCarry = "";

  constructor(private readonly options: AcpReviewOptions) {
    super();
    this.exited = new Promise<number>((resolve) => {
      this.resolveExit = resolve;
    });
    // Node's ChildProcess emits "error" only for a failed spawn; this run reports failures as exit 1.
    this.on("error", () => {});
  }

  private emitEvent(event: AcpReviewEvent): void {
    if (event.type !== "text") this.flushText(true);
    this.stdout.write(JSON.stringify(event) + "\n");
  }

  /** Message chunks are joined and written a line at a time (whole text on the turn's end). */
  private flushText(all: boolean): void {
    if (!this.textCarry) return;
    const cut = all ? this.textCarry.length : this.textCarry.lastIndexOf("\n") + 1;
    if (cut <= 0) return;
    const text = this.textCarry.slice(0, cut);
    this.textCarry = this.textCarry.slice(cut);
    this.stdout.write(JSON.stringify({ type: "text", text } satisfies AcpReviewEvent) + "\n");
  }

  private onUpdate(notification: SessionNotification): void {
    const update = notification.update as Record<string, unknown> & { sessionUpdate: string };
    if (update.sessionUpdate === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text" && typeof content.text === "string") {
        this.textCarry += content.text;
        this.flushText(false);
      }
      return;
    }
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const prior = this.toolCalls.get(id) ?? {};
      const next: ToolCallSeen = {
        kind: typeof update.kind === "string" ? update.kind : prior.kind,
        title: typeof update.title === "string" ? update.title : prior.title,
        rawInput: update.rawInput !== undefined ? update.rawInput : prior.rawInput,
      };
      if (id) this.toolCalls.set(id, next);
      this.emitEvent({
        type: "tool",
        title: next.title ?? "",
        ...(next.kind ? { kind: next.kind } : {}),
        ...(typeof update.status === "string" ? { status: update.status } : {}),
      });
    }
  }

  private async requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const decision = acpReviewPermission(request, this.toolCalls.get(request.toolCall.toolCallId));
    this.emitEvent({
      type: "permission",
      title: decision.call.title ?? acpCommandOf(decision.call.rawInput) ?? "",
      ...(decision.call.kind ? { kind: decision.call.kind } : {}),
      answer: decision.allowed ? "allowed" : "refused",
    });
    return decision.response;
  }

  /** Choose the requested model and effort when the session offers them; say so when it does not. */
  private async applyChoices(client: AcpClient, sessionId: string, configOptions: readonly SessionConfigOption[] | null | undefined): Promise<void> {
    let options = configOptions ?? [];
    const { model, effort } = this.options;
    const modelSelect = readModelSelect(options);
    if (model) {
      if (modelSelect?.options.some((o) => o.value === model)) {
        if (modelSelect.current !== model) options = await client.setConfigOption(sessionId, modelSelect.configId, model);
      } else {
        this.emitEvent({ type: "session", note: `${model} is not offered; using Antigravity's default model` });
      }
    }
    const effortSelect = readEffortSelect(options);
    if (effort) {
      if (effortSelect?.options.some((o) => o.value === effort)) {
        if (effortSelect.current !== effort) options = await client.setConfigOption(sessionId, effortSelect.configId, effort);
      } else {
        this.emitEvent({ type: "session", note: `Effort ${effort} is not offered; using Antigravity's default` });
      }
    }
    const m = readModelSelect(options);
    const e = readEffortSelect(options);
    if (m || e) this.emitEvent({ type: "session", ...(m ? { model: m.current } : {}), ...(e ? { effort: e.current } : {}) });
  }

  /** Run the turn; called once, by `startAcpReview`. */
  async run(): Promise<void> {
    const { command, cwd, env, prompt } = this.options;
    let exitCode = 1;
    try {
      const client = await AcpClient.start(
        { command: command[0]!, args: command.slice(1), cwd },
        {
          onUpdate: (n) => this.onUpdate(n),
          requestPermission: (r) => this.requestPermission(r),
          onStderr: (text) => this.stderr.write(text),
        },
        CLIENT_INFO,
        { env, augmentPath: false, initializeTimeoutMs: this.options.initializeTimeoutMs ?? ACP_REVIEW_INITIALIZE_MS, signal: this.controller.signal },
      );
      this.client = client;
      this.pid = client.pid;
      if (this.killed) throw new Error("stopped");
      const sessionMs = this.options.sessionTimeoutMs ?? ACP_REVIEW_SESSION_MS;
      const session = await withTimeout(client.newSession(cwd, []), sessionMs, `Antigravity did not start a session within ${Math.round(sessionMs / 1000)} s.`);
      this.sessionId = session.sessionId;
      if (this.killed) throw new Error("stopped");
      await withTimeout(this.applyChoices(client, session.sessionId, session.configOptions), sessionMs, `Antigravity did not take the model choice within ${Math.round(sessionMs / 1000)} s.`);
      const result = await client.prompt(session.sessionId, prompt);
      this.emitEvent({ type: "end", stopReason: String(result.stopReason) });
      exitCode = this.killed || result.stopReason === "cancelled" ? 1 : 0;
    } catch (err) {
      if (!this.killed) {
        const words = acpReviewSignedOut(err)
          ? ACP_REVIEW_SIGNED_OUT
          : this.client
            ? await this.client.describeFailure(err)
            : err instanceof Error ? err.message : String(err);
        this.stderr.write(`\n${words}\n`);
      }
      exitCode = 1;
    } finally {
      this.flushText(true);
      this.client?.dispose();
      this.finish(exitCode);
    }
  }

  private finish(code: number): void {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, null);
    // Node emits "close" once the streams are done; the job handler reads both before it.
    setImmediate(() => this.emit("close", code, null));
    this.resolveExit(code);
  }

  /** Stop: cancel the turn (open approvals answer cancelled), then stop the process group. */
  kill(): boolean {
    if (this.exitCode !== null) return false;
    this.killed = true;
    this.controller.abort();
    const client = this.client;
    if (client && this.sessionId) void client.cancel(this.sessionId).finally(() => client.dispose());
    else client?.dispose();
    return true;
  }
}

/** Start an ACP review turn; it runs in the background and reads as a child process. */
export function startAcpReview(options: AcpReviewOptions): AcpReviewProcess {
  const proc = new AcpReviewProcess(options);
  void proc.run();
  return proc;
}

// ---------------------------------------------------------------------------
// Model and effort lists, from the agent itself
// ---------------------------------------------------------------------------

export interface AcpReviewChoices {
  models: { id: string; label: string }[];
  efforts: { id: string; label: string }[];
}

/**
 * The models and efforts the agent offers, read the way Guided Reviews in VS
 * Code reads them (controller.ts probeAgentOptions): start it, open a session
 * (`session/new`, nothing prompted), read its `model` and effort selects, stop
 * it. Empty lists when it fails or takes longer than `timeoutMs`: the picker
 * then offers only "Default".
 */
export async function probeAcpReviewChoices(command: string[], cwd: string, env: Record<string, string | undefined>, timeoutMs = 15_000): Promise<AcpReviewChoices> {
  const none: AcpReviewChoices = { models: [], efforts: [] };
  const controller = new AbortController();
  let client: AcpClient | null = null;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const started = AcpClient.start(
      { command: command[0]!, args: command.slice(1), cwd },
      { onUpdate: () => {}, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) },
      CLIENT_INFO,
      { env, augmentPath: false, signal: controller.signal },
    );
    client = await started;
    const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    const session = await Promise.race([client.newSession(cwd, []), aborted]);
    const model = readModelSelect(session.configOptions);
    const effort = readEffortSelect(session.configOptions);
    await client.closeSession(session.sessionId);
    return {
      models: (model?.options ?? []).map((o) => ({ id: o.value, label: o.name })),
      efforts: (effort?.options ?? []).map((o) => ({ id: o.value, label: o.name })),
    };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
    client?.dispose();
  }
}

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
 * review agents' read-only modes: thinking is allowed once; a read or search
 * once when every path it names lies inside the reviewed folder; a shell
 * command only when it is one plain command Claude's review job allowlist
 * admits (claudeJobAdmitsPlainCommand), run in the folder or a plain folder
 * inside it, with no field the review does not read (acpReviewAllows); every other request (edits,
 * deletes, moves, fetches, mode switches, anything unknown) is refused. The
 * client offers no file writing and no terminal (CLIENT_CAPABILITIES), so an
 * agent asking the client for either is refused too, and the files it serves
 * (`fs/read_text_file`) are the review folder's only (`readRoot`). A session
 * that offers a mode that asks first (READ_ONLY_MODE_IDS) is put in it. A tool
 * the agent runs WITHOUT asking is outside this: what agy runs unasked is its
 * own settings'.
 *
 * Node APIs only: vendored into the Pi build (vendor.sh).
 */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { RequestPermissionRequest, RequestPermissionResponse, SessionConfigOption, SessionModeState, SessionNotification } from "@agentclientprotocol/sdk";
import { AcpClient, READ_ONLY_MODE_IDS, acpSignedOut, enterReadOnlyMode, readEffortSelect, readModelSelect, type AcpClientInfo } from "@plannotator/acp-client/client";
import {
  ACP_IGNORED_REQUEST_FIELDS,
  acpCommandOf,
  acpReviewAllows,
  acpReviewPermission,
  acpRunRequestOf,
  type AcpReviewGate,
  type AcpToolCallSeen,
} from "@plannotator/acp-client/read-only-gate";
import type { AcpReviewEvent } from "./marker-review";

const CLIENT_INFO: AcpClientInfo = { name: "plannotator-review", title: "Plannotator", version: "1" };

/** How long `agy acp` gets to answer `initialize` before the job fails. */
export const ACP_REVIEW_INITIALIZE_MS = 60_000;
/** How long `session/new` (and the model/effort choice) gets. */
export const ACP_REVIEW_SESSION_MS = 60_000;
/** How long Stop waits for the cancel to be written before it stops the process group anyway. */
export const ACP_REVIEW_CANCEL_GRACE_MS = 1_000;

/** The run line's error when agy has no sign-in (the review job's words). */
export const ACP_REVIEW_SIGNED_OUT = "Antigravity isn't signed in. Run agy in Terminal, then try again.";

/** agy's answer for no credentials: ACP's "authentication required" code with words about sign-in (shared with Ask AI in @plannotator/acp-client/client). */
export const acpReviewSignedOut = acpSignedOut;

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export {
  ACP_IGNORED_REQUEST_FIELDS,
  READ_ONLY_MODE_IDS,
  acpCommandOf,
  acpReviewAllows,
  acpReviewPermission,
  acpRunRequestOf,
  type AcpReviewGate,
};
type ToolCallSeen = AcpToolCallSeen;

// ---------------------------------------------------------------------------
// The run, as a child process
// ---------------------------------------------------------------------------

export interface AcpReviewOptions {
  /** The program (`agy`, by name or path) and its arguments (marker-review.ts ANTIGRAVITY_REVIEW_ARGS). */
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
  /** Tool call ids this gate allowed through a permission request. */
  private readonly allowedCalls = new Set<string>();
  private toldRanUnasked = false;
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
      // A command that finished without a request this gate allowed was run
      // on Antigravity's own say-so: tell the log once per job.
      if (update.status === "completed" && next.kind === "execute" && id && !this.allowedCalls.has(id) && !this.toldRanUnasked) {
        this.toldRanUnasked = true;
        this.emitEvent({ type: "session", note: "Antigravity ran a command without asking; its own settings allowed it." });
      }
    }
  }

  private async requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const decision = await acpReviewPermission(request, this.toolCalls.get(request.toolCall.toolCallId), {
      root: this.options.cwd,
      log: (note) => this.emitEvent({ type: "session", note }),
    });
    if (decision.allowed && request.toolCall.toolCallId) this.allowedCalls.add(request.toolCall.toolCallId);
    this.emitEvent({
      type: "permission",
      title: decision.call.title ?? acpCommandOf(decision.call.rawInput) ?? "",
      ...(decision.call.kind ? { kind: decision.call.kind } : {}),
      answer: decision.allowed ? "allowed" : "refused",
    });
    return decision.response;
  }

  /**
   * Put the session in a mode that asks before it changes anything, when it
   * offers one (READ_ONLY_MODE_IDS, as a `session/set_mode` mode or a `mode`
   * config option); a session already in one is left as it is. None offered,
   * or the switch failed: one line on the job's log, and the review goes on in
   * the agent's own mode. Returns the config options after any change.
   */
  private async enterReadOnlyMode(client: AcpClient, sessionId: string, modes: SessionModeState | null | undefined, configOptions: readonly SessionConfigOption[] | null | undefined): Promise<readonly SessionConfigOption[] | null | undefined> {
    try {
      const result = await enterReadOnlyMode(client, sessionId, modes, configOptions);
      if (result.status === "none") {
        this.emitEvent({ type: "session", note: "Antigravity offers no read-only mode; it runs in its own mode and asks before it writes" });
        return configOptions;
      }
      this.emitEvent({ type: "session", note: `Antigravity is in its ${result.mode} mode` });
      return result.configOptions;
    } catch (err) {
      this.emitEvent({ type: "session", note: `Antigravity stayed in its own mode: ${err instanceof Error ? err.message : String(err)}` });
      return configOptions;
    }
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
        // Files it asks this client for are served from the review's folder only.
        { env, augmentPath: false, initializeTimeoutMs: this.options.initializeTimeoutMs ?? ACP_REVIEW_INITIALIZE_MS, signal: this.controller.signal, readRoot: cwd },
      );
      this.client = client;
      this.pid = client.pid;
      if (this.killed) throw new Error("stopped");
      const sessionMs = this.options.sessionTimeoutMs ?? ACP_REVIEW_SESSION_MS;
      const session = await withTimeout(client.newSession(cwd, []), sessionMs, `Antigravity did not start a session within ${Math.round(sessionMs / 1000)} s.`);
      this.sessionId = session.sessionId;
      if (this.killed) throw new Error("stopped");
      const configOptions = await withTimeout(this.enterReadOnlyMode(client, session.sessionId, session.modes, session.configOptions), sessionMs, `Antigravity did not take the mode choice within ${Math.round(sessionMs / 1000)} s.`);
      if (this.killed) throw new Error("stopped");
      await withTimeout(this.applyChoices(client, session.sessionId, configOptions), sessionMs, `Antigravity did not take the model choice within ${Math.round(sessionMs / 1000)} s.`);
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

  /**
   * Stop: cancel the turn (open approvals answer cancelled), then stop the
   * process group, once the cancel is written or after ACP_REVIEW_CANCEL_GRACE_MS
   * at the latest (a write to an agent that stopped reading never finishes).
   */
  kill(): boolean {
    if (this.exitCode !== null) return false;
    this.killed = true;
    this.controller.abort();
    const client = this.client;
    if (client && this.sessionId) {
      const stop = setTimeout(() => client.dispose(), ACP_REVIEW_CANCEL_GRACE_MS);
      void client.cancel(this.sessionId).finally(() => {
        clearTimeout(stop);
        client.dispose();
      });
    } else client?.dispose();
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
 * it (dispose stops the process group; no `session/close`, which could wait
 * past the time limit). Null when it fails or takes longer than `timeoutMs`;
 * empty lists when its session offers no select (the picker offers only
 * "Default" either way).
 */
export async function probeAcpReviewChoices(command: string[], cwd: string, env: Record<string, string | undefined>, timeoutMs = 15_000): Promise<AcpReviewChoices | null> {
  const controller = new AbortController();
  let client: AcpClient | null = null;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const started = AcpClient.start(
      { command: command[0]!, args: command.slice(1), cwd },
      { onUpdate: () => {}, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) },
      CLIENT_INFO,
      { env, augmentPath: false, signal: controller.signal, readRoot: cwd },
    );
    client = await started;
    const aborted = new Promise<never>((_, reject) => {
      if (controller.signal.aborted) reject(new Error("timeout"));
      controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
    });
    const session = await Promise.race([client.newSession(cwd, []), aborted]);
    const model = readModelSelect(session.configOptions);
    const effort = readEffortSelect(session.configOptions);
    return {
      models: (model?.options ?? []).map((o) => ({ id: o.value, label: o.name })),
      efforts: (effort?.options ?? []).map((o) => ({ id: o.value, label: o.name })),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    client?.dispose();
  }
}

/**
 * The model and effort lists of each ACP review engine, read only when a
 * person picks that engine (POST /api/agents/engine-choices), never for a
 * page load or the capabilities response. One probe at a time per engine; a
 * successful one is kept for the server's life, a failed one is forgotten so
 * the next pick tries again.
 */
export function createAcpChoicesLoader(probe: typeof probeAcpReviewChoices = probeAcpReviewChoices) {
  const known = new Map<string, AcpReviewChoices>();
  const running = new Map<string, Promise<AcpReviewChoices | null>>();
  return {
    /** The lists a finished probe read, else undefined (not read yet, or the last try failed). */
    known: (engineId: string): AcpReviewChoices | undefined => known.get(engineId),
    load(engineId: string, command: string[], cwd: string, env: Record<string, string | undefined>): Promise<AcpReviewChoices | null> {
      const done = known.get(engineId);
      if (done) return Promise.resolve(done);
      let run = running.get(engineId);
      if (!run) {
        run = probe(command, cwd, env).then((choices) => {
          if (choices) known.set(engineId, choices);
          return choices;
        }).finally(() => running.delete(engineId));
        running.set(engineId, run);
      }
      return run;
    },
  };
}

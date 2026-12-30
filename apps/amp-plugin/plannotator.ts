import type { PluginAPI, PluginCommandContext, ThreadMessage } from "@ampcode/plugin";
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath as nodeFileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const CATEGORY = "Plannotator";
const INSTALL_URL = "https://plannotator.ai/docs/getting-started/installation/";
const READY_TIMEOUT_MS = 30_000;
const MIN_READY_FILE_VERSION = "0.19.24";
const MIN_STDIN_LAST_VERSION = "0.19.24";
const RUNTIME = "amp";

const DEFAULT_ANNOTATE_FILE_FEEDBACK_PROMPT =
  "# Markdown Annotations\n\n{{fileHeader}}: {{filePath}}\n\n{{feedback}}\n\nPlease address the annotation feedback above.";
const DEFAULT_ANNOTATE_MESSAGE_FEEDBACK_PROMPT =
  "# Message Annotations\n\n{{feedback}}\n\nPlease address the annotation feedback above.";
// Mirrors DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT in packages/shared/prompts.ts,
// which this self-contained plugin cannot import. Keep the two in sync.
const DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT =
  "# Approved with Notes\n\nThe artifact is approved. The notes below are non-blocking guidance, not a request for another revision.\n\n{{contextBlock}}{{feedback}}\n\nDo not revise or reopen the artifact solely because of these notes unless the user explicitly requests it. Carry the notes into subsequent work where applicable.";

type CommandContext = PluginCommandContext;
type ReadyResult = "ready" | "exited" | "timeout";

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
  error?: string;
}

interface ReviewDecision {
  decision: "approved" | "dismissed" | "annotated";
  message: string;
}

interface AnnotateDecision {
  decision: "approved" | "dismissed" | "annotated";
  feedback?: string;
  /** A Done with nothing to send (#1701): `feedback` is the zero-state
   *  sentence and nothing is delivered. Absent from an older CLI. */
  nothingToSend?: boolean;
}

interface ExitState {
  done: boolean;
}

interface PlannotatorRuntime {
  command: string[];
  source: "cli" | "source";
  version: string | null;
  features: {
    readyFile: boolean;
    stdinLast: boolean;
  };
}

let runtimePromise: Promise<PlannotatorRuntime> | null = null;

export default function plannotatorAmpPlugin(amp: PluginAPI) {
  amp.logger.log("[plannotator] Amp plugin initialized");

  amp.registerCommand(
    "plannotator-review",
    {
      title: "Review changes",
      category: CATEGORY,
      description: "Open Plannotator code review for the current workspace changes.",
    },
    async (ctx) => {
      const result = await runPlannotator(amp, ctx, ["review", "--json"]);
      await handleReviewResult(ctx, result);
    },
  );

  amp.registerCommand(
    "plannotator-review-target",
    {
      title: "Review changes or PR",
      category: CATEGORY,
      description: "Open Plannotator code review for local changes, another directory, or a PR/MR URL.",
    },
    async (ctx) => {
      const target = await ctx.ui.input({
        title: "Review changes or PR",
        helpText: "Leave blank for local git changes, or enter one directory (quote paths with spaces), a PR/MR URL, or review arguments such as --git or --base <ref> (open against a specific base, session-only).",
        submitButtonText: "Review",
      });

      const reviewArgs = parseReviewTargetInput(target);
      if (!reviewArgs) return;

      const result = await runPlannotator(amp, ctx, ["review", ...reviewArgs, "--json"]);
      await handleReviewResult(ctx, result);
    },
  );

  amp.registerCommand(
    "plannotator-annotate",
    {
      title: "Annotate file",
      category: CATEGORY,
      description: "Open Plannotator annotation UI for a markdown/html file, folder, or URL.",
    },
    async (ctx) => {
      const target = await ctx.ui.input({
        title: "Annotate",
        helpText: "Enter a markdown/html file, folder, or URL.",
        submitButtonText: "Annotate",
      });
      if (!target?.trim()) return;

      const args = splitCommandArgs(target);
      if (args.length === 0) return;
      const filePath = findFirstPositionalArg(args) ?? args[0];

      const result = await runPlannotator(amp, ctx, ["annotate", ...args, "--json"]);
      await handleAnnotateResult(ctx, result, { kind: "file", filePath });
    },
  );

  amp.registerCommand(
    "plannotator-last",
    {
      title: "Annotate last answer",
      category: CATEGORY,
      description: "Open Plannotator annotation UI for Amp's latest assistant message.",
    },
    async (ctx) => {
      if (!ctx.thread) {
        await ctx.ui.notify("No active Amp thread.");
        return;
      }

      const message = await getLatestAssistantText(ctx);
      if (!message) {
        await ctx.ui.notify("No assistant message found in this thread.");
        return;
      }

      const runtime = await getPlannotatorRuntime();
      let tempFile: string | null = null;
      let result: RunResult;

      try {
        if (runtime.features.stdinLast) {
          result = await runPlannotator(
            amp,
            ctx,
            ["annotate-last", "--stdin", "--json"],
            { stdin: message, runtime },
          );
        } else {
          tempFile = join(tmpdir(), `plannotator-amp-last-${process.pid}-${Date.now()}-${randomUUID()}.md`);
          writeFileSync(tempFile, message, "utf8");
          result = await runPlannotator(amp, ctx, ["annotate", tempFile, "--json"], { runtime });
        }
      } finally {
        if (tempFile) {
          try {
            unlinkSync(tempFile);
          } catch {
            // Best-effort cleanup for the fallback message file.
          }
        }
      }

      await handleAnnotateResult(ctx, result, { kind: "message" });
    },
  );

  amp.registerCommand(
    "plannotator-inbox",
    {
      title: "Open Inbox",
      category: CATEGORY,
      description: "Open the Plannotator Inbox in the browser and show its address.",
    },
    async (ctx) => {
      // Starts a stopped Inbox in the background, opens it and prints its URL; returns at once.
      const result = await runPlannotator(amp, ctx, ["inbox", "--open"]);
      await ctx.ui.notify(inboxOpenedMessage(result));
    },
  );

  for (const word of ["off", "on"] as const) {
    amp.registerCommand(
      `plannotator-inbox-${word}`,
      { title: word === "off" ? "Inbox off" : "Inbox on", category: CATEGORY },
      async (ctx) => {
        const result = await runPlannotator(amp, ctx, ["inbox", word]);
        const [notice, ...rest] = result.stdout.trim().split("\n");
        if (result.error || result.status !== 0 || !notice || rest.length === 0) {
          await ctx.ui.notify(inboxOpenedMessage(result));
          return;
        }
        await ctx.ui.notify(notice);
        if (ctx.thread) await ctx.thread.append([{ type: "user-message", content: rest.join("\n") }]);
      },
    );
  }

  try {
    const inbox = new AmpInbox(amp);
    amp.onDispose?.(() => inbox.dispose());
    inbox.start();
  } catch (error) {
    amp.logger.log(`[plannotator] the Inbox connection did not start (${errorText(error)})`);
  }
}

/**
 * The Plannotator Inbox in Amp threads, as the Hermes Agent plugin does it: one `plannotator inbox connection`
 * process beside this plugin process (which serves every thread of this Amp), speaking JSON lines. Each Amp thread is
 * an Inbox session under its own thread id: the `plannotator_inbox` tool signs as the thread that called it
 * (`ctx.thread.id`), and a reply to that thread comes back into it alone, with `appendUserMessage`, once its turn is
 * over. The connection process keeps every reply going in once (claims, lease, acknowledgement); this side answers
 * each `deliver` with `delivered` or `failed`, and never appends one reply id twice.
 */
// The Inbox finds this plugin by this exact line (AMP_PLUGIN_INBOX_MARK in packages/server/inbox-agents.ts).
const INBOX_CONNECTION_ARGS = ["inbox", "connection", "--host", "amp"];
export const INBOX_RETRY_MS = 30_000;
const INBOX_READY_TIMEOUT_MS = 10_000;
const INBOX_CALL_TIMEOUT_MS = 180_000;
/** Threads this process remembers to open again after the connection restarts; the oldest is closed first. */
export const INBOX_THREADS_KEPT = 50;
const INBOX_DELIVERED_KEPT = 500;
/** `plannotator inbox connection` refused its arguments: a CLI older than Amp's connection; no retry until reload. */
const INBOX_USAGE_EXIT = 2;

export interface InboxLinkProcess {
  write(line: string): boolean;
  lines: AsyncIterable<string>;
  close(): void;
  exited: Promise<number | null>;
}

export interface AmpInboxDeps {
  open?: () => Promise<InboxLinkProcess | null>;
  retryMs?: number;
  readyTimeoutMs?: number;
  cwd?: () => string;
}

type InboxEvent = Record<string, unknown>;
type InboxToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
type AmpEventContext = { system?: { workspaceRoot?: unknown } };

export class AmpInbox {
  private link: InboxLinkProcess | null = null;
  private on = false;
  private spec: InboxToolSpec | null = null;
  private tool: { unsubscribe(): void } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private ids = 0;
  private readonly calls = new Map<number, (event: InboxEvent | null) => void>();
  private readonly threads = new Map<string, string>();
  /** Threads in a turn, so a session opened again mid-turn (a restart, the switch) is never taken for idle. */
  private readonly busy = new Set<string>();
  /** Each reply id's append, by `<thread>\n<id>`: null once it went in, else why not. */
  private readonly delivered = new Map<string, Promise<string | null>>();

  constructor(
    private readonly amp: PluginAPI,
    private readonly deps: AmpInboxDeps = {},
  ) {
    amp.on("agent.start", (event, ctx) => {
      this.turn(event.thread.id, true, this.cwdOf(ctx as AmpEventContext));
    });
    amp.on("agent.end", (event) => {
      const thread = event.thread.id;
      if (!this.threads.has(thread)) return;
      const words = event.status === "done" ? lastAssistantText(event.messages) : "";
      if (words && this.on) this.send({ type: "words", session: thread, text: words });
      this.turn(thread, false);
    });
  }

  start(): void {
    if (this.disposed || this.link) return;
    void this.connect().catch((error) => this.amp.logger.log(`[plannotator] Inbox connection: ${errorText(error)}`));
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.tool?.unsubscribe();
    this.tool = null;
    this.link?.close();
    this.link = null;
  }

  private async connect(): Promise<void> {
    // Mirrors inboxRegistryFileOf (packages/shared/inbox/agent-link.ts): no Inbox ever ran here, so nothing to start yet.
    if (!this.deps.open && !existsSync(join(getPlannotatorDataDir(), "inbox", "inbox.json"))) return this.retry(false);
    const link = await (this.deps.open ?? (() => spawnInboxConnection()))();
    if (!link) return this.retry(false);
    if (this.disposed) return link.close();
    this.link = link;
    let ready = false;
    const readyTimer = setTimeout(() => {
      if (!ready) link.close();
    }, this.deps.readyTimeoutMs ?? INBOX_READY_TIMEOUT_MS);
    try {
      for await (const line of link.lines) {
        let event: InboxEvent;
        try {
          event = JSON.parse(line) as InboxEvent;
        } catch {
          continue;
        }
        if (!event || typeof event !== "object") continue;
        if (event.type === "ready") {
          ready = true;
          clearTimeout(readyTimer);
          const tool = event.tool as InboxToolSpec | null;
          if (!tool) {
            this.amp.logger.log(`[plannotator] no Inbox tool: ${String(event.why ?? "")}`);
            link.close();
            continue;
          }
          this.spec = tool;
          this.switchTo(event.on === true);
        } else if (event.type === "switch") this.switchTo(event.on === true);
        else if (event.type === "result") {
          const id = Number(event.id);
          this.calls.get(id)?.(event);
          this.calls.delete(id);
        } else if (event.type === "deliver") void this.deliver(event);
        else if (event.type === "notify") this.amp.logger.log(`[plannotator] ${String(event.text ?? "")}`);
      }
    } finally {
      clearTimeout(readyTimer);
      if (this.link === link) this.link = null;
      for (const answer of this.calls.values()) answer(null);
      this.calls.clear();
    }
    const code = await link.exited.catch(() => null);
    if (!ready && code === INBOX_USAGE_EXIT) this.amp.logger.log("[plannotator] this plannotator has no Inbox connection for Amp: run plannotator update, then reload plugins");
    this.retry(!ready && code === INBOX_USAGE_EXIT);
  }

  private retry(never: boolean): void {
    if (this.disposed || never) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start();
    }, this.deps.retryMs ?? INBOX_RETRY_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private switchTo(on: boolean): void {
    this.on = on;
    if (on && this.spec && !this.tool) this.tool = this.register(this.spec);
    if (!on && this.tool) {
      this.tool.unsubscribe();
      this.tool = null;
    }
    if (on) for (const [thread, cwd] of this.threads) this.open(thread, cwd);
  }

  private open(thread: string, cwd: string | undefined): void {
    this.send({ type: "open", session: thread, cwd });
    if (this.busy.has(thread)) this.send({ type: "state", session: thread, busy: true });
  }

  private register(spec: InboxToolSpec): { unsubscribe(): void } {
    return this.amp.registerTool({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.parameters as { type: "object" },
      execute: async (input, ctx) => {
        const thread = ctx.thread?.id;
        if (!thread) throw new Error("No Amp thread.");
        const cwd = this.threads.get(thread) ?? this.fallbackCwd();
        this.remember(thread, cwd);
        // A tool call runs inside a turn, even one that began before this plugin loaded; its agent.end clears it.
        this.busy.add(thread);
        this.open(thread, cwd);
        const answer = await this.call({ type: "call", session: thread, cwd, input, wakes: true });
        if (!answer) throw new Error("The Plannotator Inbox connection is not running.");
        if (answer.is_error === true) throw new Error(String(answer.text ?? ""));
        return String(answer.text ?? "");
      },
    });
  }

  private call(request: InboxEvent): Promise<InboxEvent | null> {
    const id = ++this.ids;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        resolve(null);
      }, INBOX_CALL_TIMEOUT_MS);
      this.calls.set(id, (event) => {
        clearTimeout(timer);
        resolve(event);
      });
      if (!this.send({ ...request, id })) this.calls.get(id)?.(null);
    });
  }

  private turn(thread: string, busy: boolean, cwd?: string): void {
    if (busy) this.remember(thread, cwd ?? this.threads.get(thread) ?? this.fallbackCwd());
    if (busy) this.busy.add(thread);
    else this.busy.delete(thread);
    if (!this.on || !this.threads.has(thread)) return;
    if (busy) this.open(thread, this.threads.get(thread));
    else this.send({ type: "state", session: thread, busy });
  }

  /** Only a thread this process saw gets a reply, and only into that thread: the session id is its thread id. */
  private async deliver(event: InboxEvent): Promise<void> {
    const thread = String(event.session ?? "");
    const id = String(event.id ?? "");
    const key = `${thread}\n${id}`;
    if (!this.delivered.has(key) && !this.threads.has(thread)) {
      this.send({ type: "failed", session: thread, id, why: "this Amp has no such thread" });
      return;
    }
    // One append per reply id: a second hand-out, even while the first append runs, gets the first one's answer.
    let entered = this.delivered.get(key);
    if (!entered) {
      entered = Promise.resolve()
        .then(() => this.amp.threads.get(thread as `T-${string}`).appendUserMessage({ type: "user-message", content: String(event.text ?? "") }))
        .then(() => null, (error: unknown) => `Amp did not take it (${errorText(error)})`);
      this.delivered.set(key, entered);
      if (this.delivered.size > INBOX_DELIVERED_KEPT) this.delivered.delete(this.delivered.keys().next().value as string);
    }
    const why = await entered;
    if (why !== null) {
      if (this.delivered.get(key) === entered) this.delivered.delete(key);
      this.send({ type: "failed", session: thread, id, why });
      return;
    }
    this.send({ type: "delivered", session: thread, id });
  }

  private remember(thread: string, cwd: string): void {
    this.threads.delete(thread);
    this.threads.set(thread, cwd);
    if (this.threads.size <= INBOX_THREADS_KEPT) return;
    const oldest = this.threads.keys().next().value as string;
    this.threads.delete(oldest);
    this.busy.delete(oldest);
    this.send({ type: "close", session: oldest });
  }

  private send(message: InboxEvent): boolean {
    try {
      return this.link?.write(`${JSON.stringify(message)}\n`) ?? false;
    } catch {
      return false;
    }
  }

  private cwdOf(ctx: AmpEventContext | undefined): string | undefined {
    const root = ctx?.system?.workspaceRoot;
    if (!root) return undefined;
    try {
      return normalizeWorkspaceRoot(String(root)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private fallbackCwd(): string {
    return this.deps.cwd?.() ?? normalizeDirectory(process.env.PLANNOTATOR_CWD) ?? process.cwd();
  }
}

function lastAssistantText(messages: readonly ThreadMessage[] | undefined): string {
  for (const message of [...(messages ?? [])].reverse()) {
    const text = message.role === "assistant" ? extractTextFromThreadMessage(message) : "";
    if (text) return text;
  }
  return "";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function spawnInboxConnection(command?: string[]): Promise<InboxLinkProcess | null> {
  const plannotator = command ?? (await getPlannotatorRuntime()).command;
  let proc: Bun.Subprocess<"pipe", "pipe", "ignore">;
  try {
    proc = Bun.spawn([...plannotator, ...INBOX_CONNECTION_ARGS], {
      env: buildEnv({ PLANNOTATOR_ORIGIN: RUNTIME }),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
  } catch {
    return null;
  }
  return {
    write: (line) => {
      proc.stdin.write(line);
      proc.stdin.flush();
      return true;
    },
    lines: streamLines(proc.stdout),
    close: () => {
      try {
        proc.stdin.end();
      } catch {
        // Already closed.
      }
      // Closing its stdin ends it; one that does not end is stopped.
      const stop = setTimeout(() => proc.kill(), 2_000);
      (stop as { unref?: () => void }).unref?.();
      void proc.exited.then(() => clearTimeout(stop));
    },
    exited: proc.exited,
  };
}

export async function* streamLines(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    let at = buffered.indexOf("\n");
    while (at >= 0) {
      yield buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      at = buffered.indexOf("\n");
    }
  }
  if (buffered.trim()) yield buffered;
}

/** What /plannotator-inbox shows for the CLI's answer. */
export function inboxOpenedMessage(result: RunResult): string {
  const url = /https?:\/\/\S+/.exec(result.stdout)?.[0];
  if (!result.error && result.status === 0 && url) {
    // The CLI's stderr says why no browser opened (a remote session, a "none" browser).
    return `Plannotator Inbox: ${url}${result.stderr.trim() ? `\n${result.stderr.trim()}` : ""}`;
  }
  const details = [result.error, result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n").trim();
  if (/unknown inbox option: --open|unknown command/i.test(details)) {
    return "The plannotator CLI is older than /plannotator-inbox. Update it with `plannotator update`, or run `plannotator inbox` in a terminal.";
  }
  const missing = /\bENOENT\b|executable not found|command not found/i.test(details);
  return `Could not open the Plannotator Inbox.${details ? `\n\n${details}` : ""}${missing ? `\n\nInstall the CLI first: ${INSTALL_URL}` : ""}`;
}

export function extractTextFromThreadMessage(message: ThreadMessage): string {
  if (message.role !== "assistant") return "";
  return message.content
    .filter((block) => block.type === "text" && block.text.trim())
    .map((block) => block.text.trim())
    .join("\n\n")
    .trim();
}

function parseReviewDecision(raw: string): ReviewDecision | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ReviewDecision> | null;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed.decision === "approved" ||
        parsed.decision === "dismissed" ||
        parsed.decision === "annotated") &&
      typeof parsed.message === "string"
    ) {
      return { decision: parsed.decision, message: parsed.message };
    }
  } catch {
    return null;
  }

  return null;
}

function parseAnnotateDecision(raw: string): AnnotateDecision | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AnnotateDecision> | null;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed.decision === "approved" ||
        parsed.decision === "dismissed" ||
        parsed.decision === "annotated") &&
      (parsed.feedback === undefined || typeof parsed.feedback === "string")
    ) {
      return {
        decision: parsed.decision,
        feedback: parsed.feedback,
        ...(parsed.nothingToSend === true && { nothingToSend: true }),
      };
    }
  } catch {
    return null;
  }

  return null;
}

export function formatAnnotationFeedback(
  decision: AnnotateDecision,
  options: { kind: "file"; filePath: string } | { kind: "message" },
): string | null {
  // Approved-with-notes carries reviewer guidance in `feedback` (#1092); only
  // dismissed decisions and note-less approvals have nothing to surface.
  if (decision.decision !== "annotated" && decision.decision !== "approved") return null;
  // A Done with nothing to send carries the zero-state sentence as feedback;
  // there is nothing for the agent (#1701).
  if (decision.decision === "annotated" && decision.nothingToSend === true) return null;

  const feedback = decision.feedback?.trim();
  if (!feedback) return null;

  const config = loadPlannotatorConfig();

  if (decision.decision === "approved") {
    const template = getConfiguredPrompt(
      config,
      "approvedWithNotes",
      DEFAULT_ANNOTATE_APPROVED_WITH_NOTES_PROMPT,
    );
    const context = options.kind === "file" ? `File: ${options.filePath}` : "";
    return resolveTemplate(template, {
      context,
      contextBlock: context ? `${context}\n\n` : "",
      feedback,
    });
  }

  if (options.kind === "file") {
    const template = getConfiguredPrompt(config, "fileFeedback", DEFAULT_ANNOTATE_FILE_FEEDBACK_PROMPT);
    return resolveTemplate(template, {
      fileHeader: "File",
      filePath: options.filePath,
      feedback,
    });
  }

  const template = getConfiguredPrompt(config, "messageFeedback", DEFAULT_ANNOTATE_MESSAGE_FEEDBACK_PROMPT);
  return resolveTemplate(template, { feedback });
}


export function splitCommandArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  const text = input.trim();
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (char === "\\" && quote !== "'") {
      const next = text[i + 1];
      const escapesNext =
        next !== undefined &&
        (next === "\\" ||
          /\s/.test(next) ||
          next === quote ||
          (!quote && (next === "'" || next === '"')));

      if (escapesNext) {
        current += next;
        i += 1;
      } else {
        current += char;
      }
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (current) args.push(current);
  return args;
}

export function findFirstPositionalArg(args: string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") return args[i + 1] ?? null;
    if (arg === "--browser") {
      i += 1;
      continue;
    }
    if (!arg.startsWith("-")) return arg;
  }

  return null;
}

export function parseReviewTargetInput(target: string | undefined): string[] | null {
  if (target === undefined) return null;
  return target.trim() ? splitCommandArgs(target) : [];
}

async function getLatestAssistantText(ctx: CommandContext): Promise<string | null> {
  if (!ctx.thread) return null;

  const latest = await ctx.thread.messages({ from: "end", limit: 1, roles: ["assistant"] });
  const latestText = latest.map(extractTextFromThreadMessage).find(Boolean);
  if (latestText) return latestText;

  const recent = await ctx.thread.messages({ from: "end", limit: 20, roles: ["assistant"] });
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const text = extractTextFromThreadMessage(recent[i]);
    if (text) return text;
  }

  return null;
}

async function handleReviewResult(ctx: CommandContext, result: RunResult): Promise<void> {
  if (await notifyFailure(ctx, result, "review")) return;

  const decision = parseReviewDecision(result.stdout);
  if (!decision) {
    await notifyInvalidStructuredOutput(ctx, result, "review");
    return;
  }
  if (decision.decision === "dismissed") {
    await ctx.ui.notify(decision.message);
    return;
  }

  await appendFeedback(ctx, decision.message);
}

async function handleAnnotateResult(
  ctx: CommandContext,
  result: RunResult,
  options: { kind: "file"; filePath: string } | { kind: "message" },
): Promise<void> {
  if (await notifyFailure(ctx, result, "annotate")) return;

  const decision = parseAnnotateDecision(result.stdout);
  if (!decision) {
    await notifyInvalidStructuredOutput(ctx, result, "annotate");
    return;
  }
  if (decision.decision === "approved") {
    // Approve-with-Notes (#1092): surface the reviewer's notes instead of
    // silently dropping them. A note-less approval keeps the old behavior.
    const feedback = formatAnnotationFeedback(decision, options);
    if (feedback) {
      await appendFeedback(ctx, feedback);
    } else {
      await ctx.ui.notify("Approved.");
    }
    return;
  }
  if (decision.decision === "dismissed") {
    await ctx.ui.notify("Annotation session closed.");
    return;
  }

  const feedback = formatAnnotationFeedback(decision, options);

  if (!feedback) {
    await ctx.ui.notify("Annotation session closed without feedback.");
    return;
  }

  await appendFeedback(ctx, feedback);
}

async function appendFeedback(ctx: CommandContext, content: string): Promise<void> {
  if (!ctx.thread) {
    await ctx.ui.notify("Plannotator produced feedback, but there is no active Amp thread.");
    return;
  }

  await ctx.thread.append([{ type: "user-message", content }]);
}

async function notifyFailure(
  ctx: CommandContext,
  result: RunResult,
  mode: "review" | "annotate",
): Promise<boolean> {
  if (!result.error && result.status === 0) return false;

  const details = [result.error, result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join("\n")
    .trim();
  const missingExecutable = /\bENOENT\b/i.test(details) ||
    /executable not found/i.test(details) ||
    /command not found/i.test(details);
  const installHint = missingExecutable
    ? `\n\nInstall the CLI first: ${INSTALL_URL}`
    : "";

  await ctx.ui.notify(`Plannotator ${mode} failed.${details ? `\n\n${details}` : ""}${installHint}`);
  return true;
}

async function notifyInvalidStructuredOutput(
  ctx: CommandContext,
  result: RunResult,
  mode: "review" | "annotate",
): Promise<void> {
  const stderr = result.stderr ? `\n\nCLI stderr:\n${result.stderr}` : "";
  await ctx.ui.notify(
    `Plannotator ${mode} returned invalid structured output. Update the Plannotator CLI and reload the Amp plugin: ${INSTALL_URL}\n\nNo decision was delivered to the thread. Captured output is included below so you can recover any feedback manually.\n\nCLI stdout:\n${result.stdout || "(empty stdout)"}${stderr}`,
  );
}

/**
 * Hand the CLI its input on stdin and close it. A CLI that exits before reading it closes the pipe, and Bun reports
 * the EPIPE by a throw or by a rejected promise from write() or end(); an unhandled one would end Amp's plugin
 * process. Every step is caught: the CLI's exit code and stderr decide the result. Inline, not shared code: this
 * file is installed on its own (README).
 */
export function writeInputAndCloseQuietly(sink: { write(chunk: string): unknown; end(): unknown }, input: string): void {
  for (const step of [() => sink.write(input), () => sink.end()]) {
    try {
      const result = step();
      if (result instanceof Promise) result.catch(() => {});
    } catch {
      // The CLI already closed its input.
    }
  }
}

async function runPlannotator(
  amp: PluginAPI,
  ctx: CommandContext,
  args: string[],
  options: { stdin?: string; runtime?: PlannotatorRuntime } = {},
): Promise<RunResult> {
  const cwd = await resolveCwd(ctx);
  const runtime = options.runtime ?? await getPlannotatorRuntime();
  const readyFile = runtime.features.readyFile
    ? join(tmpdir(), `plannotator-amp-${process.pid}-${Date.now()}-${randomUUID()}.jsonl`)
    : null;
  const command = [...runtime.command, ...args];
  const env = buildEnv(buildPlannotatorEnv(cwd, readyFile));

  let proc: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn(command, {
      cwd,
      env,
      stdin: options.stdin ? "pipe" : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
  } catch (error) {
    return {
      status: 1,
      stdout: "",
      stderr: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (options.stdin && proc.stdin) writeInputAndCloseQuietly(proc.stdin, options.stdin);

  const exitState: ExitState = { done: false };
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = collectStderr(amp, ctx, proc.stderr);
  const exitedPromise = proc.exited.finally(() => {
    exitState.done = true;
  });

  let readyPromise: Promise<ReadyResult> | null = null;
  if (readyFile) {
    readyPromise = waitForReadyFile(readyFile, exitState);
    const readyResult = await readyPromise;
    if (readyResult === "timeout") {
      try {
        proc.kill();
      } catch {
        // Process may already have exited.
      }
    }
  }

  const status = await exitedPromise;
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);

  try {
    if (readyFile) unlinkSync(readyFile);
  } catch {
    // Temporary ready file may not exist if the command failed early.
  }

  const readyTimedOut = readyPromise ? (await readyPromise) === "timeout" : false;
  return {
    status,
    stdout,
    stderr,
    ...(readyTimedOut ? { error: "Timed out waiting for Plannotator to publish its browser URL." } : {}),
  };
}

export async function resolveCwd(ctx: CommandContext): Promise<string> {
  const explicitCwd = normalizeDirectory(process.env.PLANNOTATOR_CWD);
  if (explicitCwd) return explicitCwd;

  const ampWorkspaceRoot = resolveAmpWorkspaceRoot();
  if (ampWorkspaceRoot) return ampWorkspaceRoot;

  try {
    const result = await ctx.$`pwd`;
    const cwd = normalizeDirectory(result.stdout);
    if (cwd) return cwd;
  } catch {
    // Fall through to process-level cwd fallbacks.
  }

  const shellPwd = normalizeDirectory(process.env.PWD);
  if (shellPwd) return shellPwd;

  return normalizeDirectory(process.cwd()) ?? process.cwd();
}

export function resolveAmpWorkspaceRoot(
  options: { logPath?: string; parentPid?: number } = {},
): string | null {
  const logPath = options.logPath ?? process.env.AMP_LOG_FILE ?? join(getAmpCacheDir(), "logs", "cli.log");
  if (!existsSync(logPath)) return null;

  const parentPid = options.parentPid ?? process.ppid;
  const lines = readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
  let latestWorkspace: string | null = null;

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let entry: { pid?: unknown; workspaceRoot?: unknown };
    try {
      entry = JSON.parse(lines[i]) as { pid?: unknown; workspaceRoot?: unknown };
    } catch {
      continue;
    }

    const workspace = normalizeWorkspaceRoot(entry.workspaceRoot);
    if (!workspace) continue;

    latestWorkspace ??= workspace;
    if (entry.pid === parentPid) return workspace;
  }

  return latestWorkspace;
}

function normalizeWorkspaceRoot(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const path = value.startsWith("file://") ? fileUrlToPath(value) : value;
    return normalizeDirectory(path);
  } catch {
    return null;
  }
}

function fileUrlToPath(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "file:") throw new Error(`Unsupported URL protocol: ${url.protocol}`);
  return nodeFileURLToPath(url);
}

export function buildPlannotatorEnv(cwd: string, readyFile: string | null): Record<string, string> {
  return {
    PLANNOTATOR_ORIGIN: RUNTIME,
    PLANNOTATOR_CWD: cwd,
    ...(readyFile ? { PLANNOTATOR_READY_FILE: readyFile } : {}),
  };
}

function normalizeDirectory(value: string | undefined): string | null {
  const candidate = value?.trim();
  if (!candidate || candidate === "undefined" || candidate === "null") return null;

  try {
    return statSync(candidate).isDirectory() ? resolve(candidate) : null;
  } catch {
    return null;
  }
}

export function buildEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  delete env.BUN_BE_BUN;
  return { ...env, ...extra };
}

async function collectStderr(
  amp: PluginAPI,
  ctx: CommandContext,
  stream: ReadableStream<Uint8Array>,
): Promise<string> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  const seenUrls = new Set<string>();
  let output = "";
  let lineBuffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    const text = decoder.decode(value, { stream: true });
    output += text;
    lineBuffer += text;

    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() ?? "";
    for (const line of lines) {
      await notifyUrls(ctx, line, seenUrls);
    }
  }

  const tail = decoder.decode();
  output += tail;
  if (tail) lineBuffer += tail;
  if (lineBuffer) await notifyUrls(ctx, lineBuffer, seenUrls);

  if (output.trim()) amp.logger.log(output.trim());
  return output;
}

async function notifyUrls(
  ctx: CommandContext,
  text: string,
  seenUrls: Set<string>,
): Promise<void> {
  const matches = text.match(/https?:\/\/[^\s)]+/g) ?? [];
  for (const rawUrl of matches) {
    const url = rawUrl.replace(/[.,;]+$/, "");
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    await ctx.ui.notify(`Plannotator link:\n${url}`);
  }
}

async function waitForReadyFile(
  readyFile: string,
  exitState: ExitState,
): Promise<ReadyResult> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  const seen = new Set<string>();

  while (Date.now() < deadline) {
    if (existsSync(readyFile)) {
      const lines = readFileSync(readyFile, "utf8").split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        let payload: { url?: unknown };
        try {
          payload = JSON.parse(line) as { url?: unknown };
        } catch {
          // Keep polling; the writer may still be appending the line.
          continue;
        }

        if (typeof payload.url !== "string" || seen.has(payload.url)) continue;
        seen.add(payload.url);
        return "ready";
      }
    }

    if (exitState.done) return "exited";
    await sleep(100);
  }

  return "timeout";
}

async function getPlannotatorRuntime(): Promise<PlannotatorRuntime> {
  runtimePromise ??= resolvePlannotatorRuntime();
  return runtimePromise;
}

async function resolvePlannotatorRuntime(): Promise<PlannotatorRuntime> {
  const explicitSource = process.env.PLANNOTATOR_AMP_SOURCE_ENTRY;
  const sourceEntry = explicitSource
    ? resolve(explicitSource)
    : process.env.PLANNOTATOR_AMP_USE_SOURCE === "1"
      ? findSourceEntry(import.meta.dir)
      : null;

  if (sourceEntry && existsSync(sourceEntry)) {
    return {
      command: [getBunExecutable(), sourceEntry],
      source: "source",
      version: "source",
      features: { readyFile: true, stdinLast: true },
    };
  }

  const { command, version } = resolvePlannotatorCommand();
  return {
    command,
    source: "cli",
    version,
    features: {
      readyFile: semverGte(version, MIN_READY_FILE_VERSION),
      stdinLast: semverGte(version, MIN_STDIN_LAST_VERSION),
    },
  };
}

function resolvePlannotatorCommand(): { command: string[]; version: string | null } {
  const candidates = getPlannotatorCommandCandidates();
  let fallback = candidates[candidates.length - 1] ?? ["plannotator"];

  for (const command of candidates) {
    const executable = command[0];
    if (!executable) continue;

    if (isPathLike(executable)) {
      if (!existsSync(executable)) continue;
      const version = detectPlannotatorVersion(command);
      return { command, version };
    }

    fallback = command;
    const version = detectPlannotatorVersion(command);
    if (version) return { command, version };
  }

  return { command: fallback, version: detectPlannotatorVersion(fallback) };
}

export function getPlannotatorCommandCandidates(
  options: {
    env?: Record<string, string | undefined>;
    home?: string;
    pluginDir?: string;
    platform?: string;
  } = {},
): string[][] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homes = getHomeDirectoryCandidates(env, options.home, options.pluginDir ?? import.meta.dir, platform);
  const pathJoin = joinForPlatform(platform);
  const candidates: string[][] = [];

  const explicitBin = normalizeExecutablePath(env.PLANNOTATOR_BIN);
  if (explicitBin) candidates.push([explicitBin]);

  if (platform === "win32") {
    const localAppData = normalizeExecutablePath(env.LOCALAPPDATA);
    if (localAppData) candidates.push([pathJoin(localAppData, "plannotator", "plannotator.exe")]);

    for (const home of homes) {
      candidates.push([pathJoin(home, ".local", "bin", "plannotator.exe")]);
    }
  } else {
    for (const home of homes) {
      candidates.push([pathJoin(home, ".local", "bin", "plannotator")]);
    }
  }

  candidates.push(["plannotator"]);
  return dedupeCommands(candidates);
}

function normalizeExecutablePath(value: string | undefined): string | null {
  const candidate = value?.trim();
  if (!candidate || candidate === "undefined" || candidate === "null") return null;
  return candidate;
}

function getHomeDirectoryCandidates(
  env: Record<string, string | undefined>,
  explicitHome: string | undefined,
  pluginDir: string,
  platform: string,
): string[] {
  return dedupeStrings([
    normalizeExecutablePath(explicitHome),
    normalizeExecutablePath(env.HOME),
    normalizeExecutablePath(env.USERPROFILE),
    deriveHomeFromAmpPluginDir(pluginDir, platform),
    explicitHome === undefined ? normalizeExecutablePath(homedir()) : null,
  ]);
}

function deriveHomeFromAmpPluginDir(pluginDir: string, platform: string): string | null {
  const pathApi = pathApiForPlatform(platform);
  const pluginsDir = pathApi.resolve(pluginDir);
  const ampDir = pathApi.dirname(pluginsDir);
  const configDir = pathApi.dirname(ampDir);

  if (
    pathApi.basename(pluginsDir) === "plugins" &&
    pathApi.basename(ampDir) === "amp" &&
    pathApi.basename(configDir) === ".config"
  ) {
    return pathApi.dirname(configDir);
  }

  return null;
}

function pathApiForPlatform(platform: string): typeof posix | typeof win32 {
  return platform === "win32" ? win32 : posix;
}

function joinForPlatform(platform: string): typeof posix.join {
  return pathApiForPlatform(platform).join;
}

function getAmpCacheDir(): string {
  const cacheHome = normalizeExecutablePath(process.env.XDG_CACHE_HOME);
  return cacheHome ? join(cacheHome, "amp") : join(homedir(), ".cache", "amp");
}

function dedupeCommands(commands: string[][]): string[][] {
  const seen = new Set<string>();
  const deduped: string[][] = [];
  for (const command of commands) {
    const key = command.join("\0");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(command);
  }
  return deduped;
}

function dedupeStrings(values: Array<string | null>): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
}

function isPathLike(command: string): boolean {
  return command.includes("/") || command.includes("\\");
}

function findSourceEntry(startDir: string): string | null {
  const root = findRepoRoot(startDir);
  if (!root) return null;

  const sourceEntry = join(root, "apps", "hook", "server", "index.ts");
  return existsSync(sourceEntry) ? sourceEntry : null;
}

function findRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir);

  while (true) {
    const packageJsonPath = join(dir, "package.json");
    if (existsSync(packageJsonPath)) {
      try {
        const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { name?: unknown };
        if (pkg.name === "plannotator") return dir;
      } catch {
        // Ignore malformed package.json while walking upward.
      }
    }

    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function getBunExecutable(): string {
  const candidates = [process.execPath, Bun.argv[0], Bun.which?.("bun"), "bun"];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const value = candidate.trim();
    if (!value || value === "undefined" || value === "null") continue;
    return value;
  }

  return "bun";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function detectPlannotatorVersion(command: string[]): string | null {
  try {
    const result = Bun.spawnSync([...command, "--version"], {
      env: { ...process.env },
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) return null;

    const output = new TextDecoder().decode(result.stdout).trim();
    const match = output.match(/\b(\d+\.\d+\.\d+)\b/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function semverGte(actual: string | null, minimum: string): boolean {
  if (!actual) return false;
  const actualParts = actual.split(".").map((part) => Number(part));
  const minimumParts = minimum.split(".").map((part) => Number(part));

  for (let i = 0; i < 3; i += 1) {
    const actualPart = actualParts[i] ?? 0;
    const minimumPart = minimumParts[i] ?? 0;
    if (actualPart > minimumPart) return true;
    if (actualPart < minimumPart) return false;
  }

  return true;
}

type PromptConfig = {
  prompts?: {
    annotate?: {
      fileFeedback?: unknown;
      messageFeedback?: unknown;
      approvedWithNotes?: unknown;
      runtimes?: Partial<Record<typeof RUNTIME, {
        fileFeedback?: unknown;
        messageFeedback?: unknown;
        approvedWithNotes?: unknown;
      }>>;
    };
  };
};

function loadPlannotatorConfig(): PromptConfig {
  try {
    const configPath = join(getPlannotatorDataDir(), "config.json");
    if (!existsSync(configPath)) return {};

    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? parsed as PromptConfig : {};
  } catch {
    return {};
  }
}

/** What only Plannotator writes into its data directory (DATA_DIR_MARKERS in packages/shared/data-dir.ts). */
export const DATA_DIR_MARKERS = ["history", "sessions", "drafts", "inbox", "claude-code-mod", "install-flags.json"] as const;

export function getPlannotatorDataDir(): string {
  const home = homedir();

  const value = process.env.PLANNOTATOR_DATA_DIR?.trim();
  if (value) {
    if (value === "~") return home;
    if (value.startsWith("~/") || value.startsWith("~\\")) {
      return join(home, value.slice(2));
    }
    return resolve(value);
  }

  // Legacy-first: an existing ~/.plannotator wins so current installs never
  // move, unless it is a stray folder (none of Plannotator's data) while the
  // XDG folder holds the data (#2305). Only when it is absent AND
  // XDG_DATA_HOME is explicitly set to an absolute path does the XDG
  // location apply otherwise. A copy of packages/shared/data-dir.ts (this
  // plugin is one file); tests/data-dir-mirrors.test.ts keeps them equal.
  const legacyDir = join(home, ".plannotator");
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim();
  const xdgDir = xdgDataHome && isAbsolute(xdgDataHome) ? join(xdgDataHome, "plannotator") : null;

  if (existsSync(legacyDir)) {
    if (xdgDir && existsSync(xdgDir) && holdsPlannotatorData(xdgDir) && !holdsPlannotatorData(legacyDir)) return xdgDir;
    return legacyDir;
  }

  return xdgDir ?? legacyDir;
}

function holdsPlannotatorData(dir: string): boolean {
  return DATA_DIR_MARKERS.some((entry) => existsSync(join(dir, entry)));
}

function getConfiguredPrompt(
  config: PromptConfig,
  key: "fileFeedback" | "messageFeedback" | "approvedWithNotes",
  fallback: string,
): string {
  const annotate = config.prompts?.annotate;
  const runtimePrompt = normalizePrompt(annotate?.runtimes?.[RUNTIME]?.[key]);
  const genericPrompt = normalizePrompt(annotate?.[key]);
  return runtimePrompt ?? genericPrompt ?? fallback;
}

function normalizePrompt(prompt: unknown): string | undefined {
  if (typeof prompt !== "string") return undefined;
  return prompt.trim() ? prompt : undefined;
}

function resolveTemplate(
  template: string,
  vars: Record<string, string | undefined>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    const value = vars[key];
    return value !== undefined ? value : match;
  });
}

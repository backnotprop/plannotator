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
import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { NewSessionResponse, RequestPermissionRequest, RequestPermissionResponse, SessionConfigOption, SessionModeState, SessionNotification } from "@agentclientprotocol/sdk";
import { ACP_AUTH_REQUIRED_CODE, AcpClient, readEffortSelect, readModeSelect, readModelSelect, realPathInside, type AcpClientInfo } from "@plannotator/acp-client/client";
import { CLAUDE_JOB_SHELL_GUIDANCE, claudeJobAdmitsPlainCommand } from "./claude-review";
import type { AcpReviewEvent } from "./marker-review";

const CLIENT_INFO: AcpClientInfo = { name: "plannotator-review", title: "Plannotator", version: "1" };

/** How long `agy acp` gets to answer `initialize` before the job fails. */
export const ACP_REVIEW_INITIALIZE_MS = 60_000;
/** How long `session/new` (and the model/effort choice) gets. */
export const ACP_REVIEW_SESSION_MS = 60_000;
/** How long Stop waits for the cancel to be written before it stops the process group anyway. */
export const ACP_REVIEW_CANCEL_GRACE_MS = 1_000;

/** How many times one run is told to go on after a refusal ended its turn: only a guard against an agent that never stops asking. */
export const ACP_REVIEW_CONTINUES_MAX = 20;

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

/** Kinds allowed only for a path inside the review's folder. */
const PATH_KINDS: ReadonlySet<string> = new Set(["read", "search"]);

/**
 * Session modes that ask before changing anything, the ids this codebase
 * already knows (packages/acp-client/agents.ts): codex-acp's `read-only` and
 * claude-agent-acp's `plan`. Antigravity's own mode ids are not documented; a
 * review selects one of these only when its session offers it.
 */
export const READ_ONLY_MODE_IDS: readonly string[] = ["read-only", "plan"];

const COMMAND_FIELDS = ["command", "commandLine", "CommandLine", "cmd"] as const;
const ARGS_FIELDS = ["args", "argv", "arguments"] as const;
/** Where a command runs. `path` is one only in a run request. */
const CWD_FIELDS = ["cwd", "Cwd", "workingDirectory", "WorkingDirectory", "working_directory", "workdir", "dir", "directory", "path"] as const;
/** The path a read or search names. */
const PATH_FIELDS = ["path", "Path", "file", "filePath", "file_path", "AbsolutePath", "TargetFile", "DirectoryPath", "SearchPath", "SearchDirectory", "uri"] as const;

/**
 * Fields of a run request that cannot change what runs or where: words for
 * the person, how long to wait, the agent's own opinion of the command. Any
 * other field the review does not read refuses the request.
 */
export const ACP_IGNORED_REQUEST_FIELDS: readonly string[] = [
  "description", "Description", "explanation", "Explanation", "reason", "title", "Title", "toolSummary",
  "timeout", "timeoutMs", "timeout_ms", "Timeout", "Blocking", "WaitMsBeforeAsync", "NotificationTimeoutSeconds", "SafeToAutoRun",
];

const has = (list: readonly string[], key: string) => list.includes(key);
/** Whether a request's input carries a command or argument field (the names acpRunRequestOf reads). */
const carriesCommand = (input: Record<string, unknown> | null) => !!input && Object.keys(input).some((k) => has(COMMAND_FIELDS, k) || has(ARGS_FIELDS, k));
const isWord = (v: unknown): v is string => typeof v === "string" && v !== "" && !/\s/.test(v);

/** A run request as the review judges it: the one command, where it runs, and the fields it does not take. */
interface RunRequest {
  command: string | null;
  cwd?: string;
  unknownKeys: string[];
}

/**
 * Read an `execute` tool call's raw input. The command is null (so refused)
 * when it names none, more than one different command across its command
 * fields, an argument list that does not agree with the command, working
 * directories that differ, or a field of a type it cannot take. A command or
 * argument list counts only when no word holds whitespace (joined, it reads as
 * the same words). Arguments agree when they are the command's own words, or
 * the words after a command that names only the program.
 */
export function acpRunRequestOf(rawInput: unknown): RunRequest {
  if (typeof rawInput === "string") return { command: rawInput.trim() || null, unknownKeys: [] };
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return { command: null, unknownKeys: [] };
  const input = rawInput as Record<string, unknown>;
  const refuse = (unknownKeys: string[] = []): RunRequest => ({ command: null, unknownKeys });
  if ("IsDaemon" in input && input.IsDaemon !== false && input.IsDaemon !== undefined) return refuse();
  const unknownKeys = Object.keys(input).filter((k) => k !== "IsDaemon" && !has(COMMAND_FIELDS, k) && !has(ARGS_FIELDS, k) && !has(CWD_FIELDS, k) && !has(ACP_IGNORED_REQUEST_FIELDS, k));
  if (unknownKeys.length) return refuse(unknownKeys);
  const commands = new Set<string>();
  for (const key of COMMAND_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string" && value.trim()) commands.add(value.trim());
    else if (Array.isArray(value) && value.length > 0 && value.every(isWord)) commands.add(value.join(" "));
    else return refuse();
  }
  const argLists = new Set<string>();
  for (const key of ARGS_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.every(isWord)) argLists.add(value.join(" "));
    else if (typeof value === "string") argLists.add(value.trim().split(/ +/).filter(Boolean).join(" "));
    else return refuse();
  }
  const cwds = new Set<string>();
  for (const key of CWD_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string") cwds.add(value);
    else return refuse();
  }
  if (commands.size > 1 || argLists.size > 1 || cwds.size > 1) return refuse();
  const [text] = [...commands];
  const [args] = [...argLists];
  let command: string | null;
  if (args === undefined) command = text ?? null;
  else if (text === undefined) command = args || null;
  else {
    const words = text.split(/ +/);
    if (args === "" || args === words.join(" ")) command = text;
    else if (words.length === 1) command = `${text} ${args}`;
    else command = null;
  }
  const [cwd] = [...cwds];
  return { command, ...(cwd !== undefined ? { cwd } : {}), unknownKeys: [] };
}

/** The shell command an `execute` tool call names (acpRunRequestOf), or null. */
export function acpCommandOf(rawInput: unknown): string | null {
  return acpRunRequestOf(rawInput).command;
}

/** Key names for the job's log: never values, and nothing that could read as more than a name. */
function keyNames(keys: readonly string[]): string {
  const names = keys.slice(0, 20).map((k) => k.replace(/[^\w.-]/g, "?").slice(0, 40));
  return names.join(", ") + (keys.length > 20 ? ", …" : "");
}

/** A folder between the review's folder (excluded) and `dir` (included) that is a git or jj repository of its own. */
function holdsOtherRepository(realRoot: string, dir: string): boolean {
  for (let at = dir; at !== realRoot && at.startsWith(realRoot + sep); at = dirname(at)) {
    if (existsSync(join(at, ".git")) || existsSync(join(at, ".jj"))) return true;
    if (existsSync(join(at, "HEAD")) && existsSync(join(at, "objects")) && existsSync(join(at, "refs"))) return true;
  }
  return false;
}

/** The path a read or search request names, as a local path; null when it names none or something that is not a local file. */
function requestedPath(input: Record<string, unknown>): { paths: string[]; refused: boolean } {
  const paths: string[] = [];
  for (const key of PATH_FIELDS) {
    const value = input[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string") return { paths, refused: true };
    if (/^file:\/\//i.test(value)) {
      try {
        paths.push(fileURLToPath(value));
      } catch {
        return { paths, refused: true };
      }
    } else if (value.includes("://")) return { paths, refused: true };
    else paths.push(value);
  }
  for (const [key, value] of Object.entries(input)) {
    if (has(PATH_FIELDS, key)) continue;
    // A path under a name the review does not read, a web address, or anything nested is not judged: refused.
    if (/path|file|dir|folder|uri|url|root|cwd|location|target/i.test(key)) return { paths, refused: true };
    const values = Array.isArray(value) ? value : [value];
    if (values.some((v) => (v !== null && typeof v === "object") || (typeof v === "string" && v.includes("://")))) return { paths, refused: true };
  }
  return { paths, refused: false };
}

const LS_OPTIONS = /^-[laA1htrFdR]+$/;
/** A word the shell passes on as it is, with no `~` and no `=` (zsh expands both at a word's start). */
const LS_PATH = /^[\p{L}\p{M}\p{N}_./@+:,-]+$/u;

/**
 * The paths an `ls` names (none: the folder it runs in), or null when it is not an `ls` this review takes: options
 * that only change what is printed (never `-L` or `-H`, which follow links), and paths as plain words. A `..` step is
 * refused: after a link, the disk goes up from the link's target, not from its name.
 */
function lsPathsOf(command: string | null): string[] | null {
  const [program, ...rest] = (command ?? "").split(/ +/);
  if (program !== "ls") return null;
  const paths = rest.filter((w) => !w.startsWith("-"));
  if (rest.some((w) => w.startsWith("-") && !LS_OPTIONS.test(w))) return null;
  return paths.every((p) => LS_PATH.test(p) && !p.split("/").includes("..")) ? paths : null;
}

export interface AcpReviewGate {
  /** The reviewed folder: everything a request names must lie inside it. */
  root: string;
  /** One line on the job's log (key names only, never values). */
  log?: (line: string) => void;
}

/**
 * Whether the review lets this tool call run. Thinking, a read and a search
 * are refused when their input carries a command or argument field. Thinking:
 * yes otherwise. A read or a search: only when it names a local path
 * (PATH_FIELDS) and every path it names lies inside the reviewed folder,
 * symlinks resolved. A shell command:
 * only one Claude's review allowlist admits (claudeJobAdmitsPlainCommand),
 * named in exactly one way (acpRunRequestOf), run in the folder or a folder
 * inside it that is not a git repository of its own, `wc` only on files
 * inside the folder; or an `ls` of paths inside the folder (lsPathsOf).
 * Everything else is refused. A request refused for fields
 * the review does not read, and a declined read or search, writes one line
 * naming its fields to the job's log.
 */
export async function acpReviewAllows(call: ToolCallSeen, gate: AcpReviewGate): Promise<boolean> {
  const kind = typeof call.kind === "string" ? call.kind : "";
  const input = call.rawInput && typeof call.rawInput === "object" && !Array.isArray(call.rawInput) ? (call.rawInput as Record<string, unknown>) : null;
  if (kind === "think") return !carriesCommand(input);
  if (PATH_KINDS.has(kind)) {
    const { paths, refused } = input && !carriesCommand(input) ? requestedPath(input) : { paths: [], refused: true };
    let inside = !refused && paths.length > 0;
    for (const p of inside ? paths : []) {
      if (p.startsWith("~") || (await realPathInside(gate.root, resolve(gate.root, p), true)) === null) inside = false;
    }
    if (!inside) gate.log?.(`Declined a ${kind} that names no path inside the review's folder (fields: ${input ? keyNames(Object.keys(input)) || "none" : "none"})`);
    return inside;
  }
  if (kind !== "execute") return false;
  const run = acpRunRequestOf(call.rawInput);
  if (run.unknownKeys.length) {
    gate.log?.(`Refused a command request with fields the review does not read: ${keyNames(run.unknownKeys)}`);
    return false;
  }
  const listed = lsPathsOf(run.command);
  if (!listed && !claudeJobAdmitsPlainCommand(run.command)) return false;
  let where = gate.root;
  if (run.cwd !== undefined) {
    if (run.cwd.startsWith("~")) return false;
    const realRoot = await realPathInside(gate.root, gate.root, true);
    const real = await realPathInside(gate.root, resolve(gate.root, run.cwd), true);
    if (realRoot === null || real === null || holdsOtherRepository(realRoot, real)) return false;
    where = real;
  }
  for (const p of listed ?? []) if ((await realPathInside(gate.root, resolve(where, p), true)) === null) return false;
  const words = run.command!.split(/ +/);
  if (words[0] === "wc") {
    for (const w of words.slice(1)) {
      if (!w.startsWith("-") && (await realPathInside(gate.root, resolve(where, w))) === null) return false;
    }
  }
  return true;
}

/**
 * The answer to a permission request. Allow picks only an option of ACP's
 * `allow_once` kind (never "always"); a request this review refuses, or one it
 * would allow that offers no `allow_once`, picks `reject_once`, else another
 * reject kind, else an option named Deny or Reject. With none of those the
 * request is answered `cancelled`: ACP's RequestPermissionOutcome has only
 * `selected` (one of the offered options) and `cancelled`, so there is no
 * other way to decline. `seen` is what earlier `tool_call` updates said about
 * the same call (a request may carry only its id).
 */
export async function acpReviewPermission(request: RequestPermissionRequest, seen: ToolCallSeen | undefined, gate: AcpReviewGate): Promise<{ response: RequestPermissionResponse; allowed: boolean; call: ToolCallSeen }> {
  const call: ToolCallSeen = {
    kind: request.toolCall.kind ?? seen?.kind ?? null,
    title: request.toolCall.title ?? seen?.title ?? null,
    rawInput: request.toolCall.rawInput ?? seen?.rawInput,
  };
  const options = request.options;
  const allowOnce = (await acpReviewAllows(call, gate)) ? options.find((o) => o.kind === "allow_once") : undefined;
  const option = allowOnce
    ?? options.find((o) => o.kind === "reject_once")
    ?? options.find((o) => typeof o.kind === "string" && o.kind.startsWith("reject_"))
    ?? options.find((o) => !o.kind && /^(deny|reject)\b/i.test(String(o.name ?? o.optionId)));
  const response: RequestPermissionResponse = option
    ? { outcome: { outcome: "selected", optionId: option.optionId } }
    : { outcome: { outcome: "cancelled" } };
  return { response, allowed: !!allowOnce, call };
}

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
  /** A model id from the session's model select, or a pick from the ids it offers; absent or not offered: the agent's default. */
  model?: string | ((offered: readonly string[]) => string | undefined);
  /** An effort id from the session's effort select; absent or not offered: the agent's default. */
  effort?: string;
  initializeTimeoutMs?: number;
  sessionTimeoutMs?: number;
  /** The session the prompt goes to (default: a new one). */
  session?: (client: AcpClient) => Promise<Pick<NewSessionResponse, "sessionId" | "modes" | "configOptions">>;
  /** What it is told when a refusal ended its turn (default: the review's words). */
  goOn?: (refused: readonly string[]) => string;
  /** Text goes out as it comes, not a line at a time. */
  stream?: boolean;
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

/** Real Apple git directories (bypass the `/usr/bin/git` xcrun shim blocked by macOS Seatbelt `--sandbox`). */
const MACOS_CLT_GIT_BINS = [
  "/Library/Developer/CommandLineTools/usr/bin",
  "/Applications/Xcode.app/Contents/Developer/usr/bin",
] as const;

/**
 * On macOS, `/usr/bin/git` is an `xcrun` shim that reads `/var/db/xcode_select_link`
 * and writes a temp cache under `/var/folders/.../xcrun_db-*`. Under `agy acp --sandbox`
 * (macOS Seatbelt), both are blocked and every `git` command fails with exit 1.
 * When `git` would resolve to `/usr/bin/git` (not a Homebrew/custom `git` earlier on PATH),
 * insert the real Xcode/CommandLineTools `usr/bin` directory immediately before `/usr/bin`
 * so `git` runs directly while preserving all earlier PATH entries.
 */
export function withMacosSandboxGitPath(
  env: Record<string, string | undefined>,
  opts: { platform?: NodeJS.Platform; exists?: (p: string) => boolean } = {},
): Record<string, string | undefined> {
  if ((opts.platform ?? process.platform) !== "darwin") return env;
  const pathVal = env.PATH;
  if (!pathVal) return env;
  const exists = opts.exists ?? existsSync;
  const parts = pathVal.split(":");
  const usrBin = parts.indexOf("/usr/bin");
  if (usrBin === -1) return env;
  for (let i = 0; i < usrBin; i++) {
    if (parts[i] && exists(join(parts[i]!, "git"))) return env;
  }
  const candidates = [
    ...(env.DEVELOPER_DIR ? [join(env.DEVELOPER_DIR, "usr", "bin")] : []),
    ...MACOS_CLT_GIT_BINS,
  ];
  const realBin = candidates.find((dir) => exists(join(dir, "git")));
  if (!realBin || parts.includes(realBin)) return env;
  const next = [...parts];
  next.splice(usrBin, 0, realBin);
  return { ...env, PATH: next.join(":") };
}

function continueAfterRefusal(refused: readonly string[]): string {
  return `Refused, not run: ${refused.join("; ")}. Do not ask for that again. ${CLAUDE_JOB_SHELL_GUIDANCE} Read files with your file reading tool. Go on without the refused calls and finish with your whole answer in the output format you were given.`;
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
  /** When the agent last sent anything (`Date.now()`), thinking included. */
  heardAt = Date.now();
  /** Why the run failed, in the words `stderr` ends with; null when it was stopped or did not fail. */
  failure: string | null = null;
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
  /** What this gate refused since the agent last wrote anything. */
  private refusedSinceText: string[] = [];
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
    this.heardAt = Date.now();
    const update = notification.update as Record<string, unknown> & { sessionUpdate: string };
    if (update.sessionUpdate === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text" && typeof content.text === "string") {
        if (content.text.trim()) this.refusedSinceText = [];
        this.textCarry += content.text;
        this.flushText(this.options.stream === true);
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
    const title = decision.call.title ?? acpCommandOf(decision.call.rawInput) ?? "";
    if (!decision.allowed) this.refusedSinceText.push(title || decision.call.kind || "a tool call");
    this.emitEvent({
      type: "permission",
      title,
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
    const select = readModeSelect(configOptions);
    const current = select?.current ?? modes?.currentModeId;
    if (current && READ_ONLY_MODE_IDS.includes(current)) {
      this.emitEvent({ type: "session", note: `Antigravity is in its ${current} mode` });
      return configOptions;
    }
    const viaConfig = select ? READ_ONLY_MODE_IDS.find((id) => select.options.some((o) => o.value === id)) : undefined;
    const viaModes = !viaConfig && modes ? READ_ONLY_MODE_IDS.find((id) => modes.availableModes.some((m) => m.id === id)) : undefined;
    try {
      if (select && viaConfig) {
        const after = await client.setConfigOption(sessionId, select.configId, viaConfig);
        this.emitEvent({ type: "session", note: `Antigravity is in its ${viaConfig} mode` });
        return after;
      }
      if (viaModes) {
        await client.setMode(sessionId, viaModes);
        this.emitEvent({ type: "session", note: `Antigravity is in its ${viaModes} mode` });
        return configOptions;
      }
      this.emitEvent({ type: "session", note: "Antigravity offers no read-only mode; it runs in its own mode and asks before it writes" });
    } catch (err) {
      this.emitEvent({ type: "session", note: `Antigravity stayed in its own mode: ${err instanceof Error ? err.message : String(err)}` });
    }
    return configOptions;
  }

  /** Choose the requested model and effort when the session offers them; say so when it does not. */
  private async applyChoices(client: AcpClient, sessionId: string, configOptions: readonly SessionConfigOption[] | null | undefined): Promise<void> {
    let options = configOptions ?? [];
    const { effort } = this.options;
    const modelSelect = readModelSelect(options);
    const model = typeof this.options.model === "function" ? this.options.model(modelSelect?.options.map((o) => o.value) ?? []) : this.options.model;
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
    const spawnEnv = withMacosSandboxGitPath(env);
    let exitCode = 1;
    try {
      const client = await AcpClient.start(
        { command: command[0]!, args: command.slice(1), cwd },
        {
          onUpdate: (n) => this.onUpdate(n),
          requestPermission: (r) => this.requestPermission(r),
          onStderr: (text) => {
            this.heardAt = Date.now();
            this.stderr.write(text);
          },
        },
        CLIENT_INFO,
        // Files it asks this client for are served from the review's folder only.
        { env: spawnEnv, augmentPath: false, initializeTimeoutMs: this.options.initializeTimeoutMs ?? ACP_REVIEW_INITIALIZE_MS, signal: this.controller.signal, readRoot: cwd, onSpawn: (pid) => (this.pid = pid) },
      );
      this.client = client;
      if (this.killed) throw new Error("stopped");
      const sessionMs = this.options.sessionTimeoutMs ?? ACP_REVIEW_SESSION_MS;
      const session = await withTimeout(this.options.session?.(client) ?? client.newSession(cwd, []), sessionMs, `Antigravity did not start a session within ${Math.round(sessionMs / 1000)} s.`);
      this.sessionId = session.sessionId;
      if (this.killed) throw new Error("stopped");
      const configOptions = await withTimeout(this.enterReadOnlyMode(client, session.sessionId, session.modes, session.configOptions), sessionMs, `Antigravity did not take the mode choice within ${Math.round(sessionMs / 1000)} s.`);
      if (this.killed) throw new Error("stopped");
      await withTimeout(this.applyChoices(client, session.sessionId, configOptions), sessionMs, `Antigravity did not take the model choice within ${Math.round(sessionMs / 1000)} s.`);
      let result = await client.prompt(session.sessionId, prompt);
      // agy ends its turn with no answer when a request is refused, so it is told to go on without it.
      for (let n = 0; n < ACP_REVIEW_CONTINUES_MAX && result.stopReason === "end_turn" && this.refusedSinceText.length > 0 && !this.killed; n++) {
        const refused = this.refusedSinceText;
        this.refusedSinceText = [];
        this.emitEvent({ type: "session", note: "Antigravity stopped at a refusal; asked it to go on without that call" });
        result = await client.prompt(session.sessionId, (this.options.goOn ?? continueAfterRefusal)(refused));
      }
      this.emitEvent({ type: "end", stopReason: String(result.stopReason) });
      exitCode = this.killed || result.stopReason === "cancelled" ? 1 : 0;
    } catch (err) {
      if (!this.killed) {
        const words = acpReviewSignedOut(err)
          ? ACP_REVIEW_SIGNED_OUT
          : this.client
            ? await this.client.describeFailure(err)
            : err instanceof Error ? err.message : String(err);
        this.failure = words;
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

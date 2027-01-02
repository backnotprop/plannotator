import {
  profileHasCustomSection,
  type ResolvedReviewProfile,
} from "@plannotator/shared/review-profiles";
import {
  CURSOR_CLI_SIGNATURE,
  OMP_CLI_SIGNATURE,
  isSameProgram,
  resolveProgram,
  type ProgramSignature,
  type ResolvedProgram,
  type SameProgramCheck,
} from "@plannotator/shared/agent-program";
import {
  transformSeverityFindings,
  type ReviewSeverity,
  type ReviewFinding,
  type ReviewAnnotationInput,
} from "./review-findings";

/**
 * Marker Review Engines — the shared machinery for review CLIs that expose NO
 * schema-validation flag, so their final review output is prose. Cursor (the
 * `cursor-agent` binary, or `agent` when that is Cursor's), OpenCode (`opencode run`), and Pi (`pi --mode json`) are the
 * three. Because they can't be told to emit validated structured output, they
 * are instead told to emit a marker-delimited JSON block, and we extract the
 * LAST complete block from the reconstructed canonical text.
 *
 * Everything else — the finding model (nullable file/line/end_line, classified
 * into line/whole-file/general by classifyFindingPlacement), custom review
 * profiles, and the transform into external annotations — is IDENTICAL to
 * Claude/Codex. The ONLY per-engine differences are captured in the
 * `MarkerEngine` descriptor: the binary, how to build argv, how to pull text
 * out of one stream event, how to discover models, and how to format a live log
 * line. There is exactly ONE copy of every shared piece below.
 *
 * PI-SAFETY: This file is vendored into the Pi (Node) build via vendor.sh, so it
 * MUST contain ZERO Bun.* / Bun-only APIs. The model-discovery SPAWN lives in
 * each runtime's agent-jobs adapter; this module only provides parseModels +
 * buildArgv + modelsArgv (pure data/functions).
 */

// ---------------------------------------------------------------------------
// Per-job marker — the JSON payload is delimited by tags carrying a random,
// per-job nonce: <plannotator-review-json:NONCE> … </plannotator-review-json:NONCE>.
//
// Why the nonce: in review mode the diff (and the model's own prose) is
// untrusted text that routinely contains the bare string "plannotator-review-json"
// — e.g. when reviewing this very module, or when the model echoes the contract
// example. A static tag let those echoed mentions be mistaken for the real
// delimiter, so extraction grabbed prose instead of the payload and valid
// reviews failed. The nonce is generated at prompt-build time, embedded in the
// output contract the model copies, and recovered from the stored prompt at
// parse time, so only the model's genuine payload can match.
// ---------------------------------------------------------------------------

const MARKER_TAG = "plannotator-review-json";

/** Open delimiter for a job's nonce. */
export function markerOpen(nonce: string): string {
  return `<${MARKER_TAG}:${nonce}>`;
}
/** Close delimiter for a job's nonce. */
export function markerClose(nonce: string): string {
  return `</${MARKER_TAG}:${nonce}>`;
}

/** Generate an unguessable per-job marker nonce (matches html-assets token style). */
export function makeMarkerNonce(): string {
  return "pn" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

/**
 * Recover the nonce embedded in a composed prompt's marker contract. Returns
 * null when absent — the parser then fails closed, since no payload can be
 * trusted without the expected delimiter.
 */
export function extractMarkerNonce(prompt: string): string | null {
  const m = new RegExp(`<${MARKER_TAG}:(pn[0-9a-f]{12})>`).exec(prompt);
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Finding model — IDENTICAL to ClaudeFinding: nullable file/line/end_line so a
// finding can be a line issue (file + line), a whole-file issue (file, line
// null), or a general review-level note (both null). Nothing is dropped.
// ---------------------------------------------------------------------------

// Marker findings ARE review findings — reuse the one shared shape from
// review-findings.ts (this module already imports its transform) rather than
// keeping a byte-identical copy that could silently diverge.
export type MarkerSeverity = ReviewSeverity;
export type MarkerFinding = ReviewFinding;

export interface MarkerReviewSummary {
  correctness: string;
  explanation: string;
  confidence: number;
}

export interface MarkerReviewOutput {
  findings: MarkerFinding[];
  summary: MarkerReviewSummary;
}

const VALID_SEVERITIES: ReadonlySet<string> = new Set([
  "important",
  "nit",
  "pre_existing",
]);

// ---------------------------------------------------------------------------
// Schema validator — hand-rolled (no Ajv): marker output is prompt-enforced, so
// validation is the floor that turns prose back into a trusted object. Mirrors
// the claude-review.ts schema, which uses type [string,null] for file/line/
// end_line: a missing or null placement is VALID (whole-file / general note).
// Empty findings are valid as long as the JSON is valid and the summary is.
// ---------------------------------------------------------------------------

/**
 * Read a line coordinate that may be a finite integer, null, or absent. The
 * marker block is prompt-enforced, so a fractional/NaN/Infinity line is garbage
 * we will not trust as an annotation coordinate — it is rejected here.
 */
function optionalNullableInteger(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "number" && Number.isInteger(value)) return { ok: true, value };
  return { ok: false };
}

/** Read a value that may be a string, null, or absent — anything else is invalid. */
function optionalNullableString(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "string") return { ok: true, value };
  return { ok: false };
}

/**
 * Validate a parsed object against the marker review schema. Returns the typed
 * output, or null if the shape is invalid. file/line/end_line are nullable —
 * absent or null is accepted (whole-file or general findings).
 */
export function validateMarkerReviewOutput(parsed: unknown): MarkerReviewOutput | null {
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;

  if (!Array.isArray(obj.findings)) return null;

  const summary = obj.summary;
  if (!summary || typeof summary !== "object") return null;
  const s = summary as Record<string, unknown>;
  if (typeof s.correctness !== "string") return null;
  if (typeof s.explanation !== "string") return null;
  if (typeof s.confidence !== "number" || !Number.isFinite(s.confidence)) return null;

  const findings: MarkerFinding[] = [];
  for (const raw of obj.findings) {
    if (!raw || typeof raw !== "object") return null;
    const f = raw as Record<string, unknown>;

    if (typeof f.severity !== "string" || !VALID_SEVERITIES.has(f.severity)) return null;
    if (typeof f.description !== "string") return null;

    const file = optionalNullableString(f.file);
    if (!file.ok) return null;
    const line = optionalNullableInteger(f.line);
    if (!line.ok) return null;
    const endLine = optionalNullableInteger(f.end_line);
    if (!endLine.ok) return null;

    findings.push({
      severity: f.severity as MarkerSeverity,
      file: file.value,
      line: line.value,
      end_line: endLine.value,
      description: f.description,
      reasoning: typeof f.reasoning === "string" ? f.reasoning : "",
    });
  }

  return {
    findings,
    summary: {
      correctness: s.correctness,
      explanation: s.explanation,
      // Clamp to [0,1] — the model occasionally reports out-of-range confidence.
      confidence: Math.max(0, Math.min(1, s.confidence)),
    },
  };
}

// ---------------------------------------------------------------------------
// MarkerEngine descriptor — the ONLY per-engine surface. Six fields.
// ---------------------------------------------------------------------------

export interface MarkerModel {
  id: string;
  label: string;
}

/** One parsed stream event, opaque to the shared reducer (each engine reads it). */
export type MarkerStreamEvent = Record<string, unknown>;

/** Optional per-engine run knobs. Engines ignore fields they have no flag
 *  for — today Pi consumes `thinking` (its unified reasoning level) and
 *  Cursor consumes `cursorSandbox`. */
export interface MarkerBuildOptions {
  /** Pi: `--thinking off|minimal|low|medium|high|xhigh` (Pi's default is
   *  medium; xhigh is accepted only by codex-max models — Pi errors clearly
   *  otherwise, surfaced as a failed job). */
  thinking?: string;
  /** Cursor: pass `--sandbox enabled` (default true). Callers resolve this via
   *  resolveCursorSandbox() (PLANNOTATOR_CURSOR_SANDBOX env var / config.json
   *  `cursorSandbox`) — this module stays env-free. When false the pair is
   *  OMITTED entirely (never `--sandbox disabled`), deferring to the user's
   *  own Cursor Agent sandbox configuration. */
  cursorSandbox?: boolean;
  /** The platform the job runs on (default `process.platform`); tests set it. */
  platform?: NodeJS.Platform;
}

/** Stable ids of the marker engines — the single union every cast/lookup
 *  should use, so adding an engine is one edit here plus a descriptor below. */
export type MarkerEngineId = "cursor" | "opencode" | "pi" | "copilot" | "antigravity";

/**
 * How an engine runs under one of its `altBinaries` programs, whose flags and model
 * listing differ from the engine's own CLI (Pi's flags, run by Oh My Pi's `omp`).
 */
export interface MarkerProgramVariant {
  /** The argv after the program name, rewritten for this program's own flags. */
  adaptArgv: (args: string[]) => string[];
  /** Argv (after the program) for model discovery. */
  modelsArgv: string[];
}

export interface MarkerEngine {
  /** Stable engine id — also the provider id used by the server. */
  id: MarkerEngineId;
  /** Display name for the capabilities/provider listing (e.g. "Cursor CLI"). */
  name: string;
  /** The CLI binary to spawn, by its own name (Cursor's: `cursor-agent`). */
  binary: string;
  /**
   * Other names the same CLI is installed under, tried after `binary` (Cursor's
   * installer also links `agent`). A program found under one is used only when
   * it has `binarySignature`: other tools install a generic `agent` too.
   */
  altBinaries?: readonly string[];
  binarySignature?: ProgramSignature;
  /** How the engine runs under an `altBinaries` program, by program name. */
  variants?: Readonly<Record<string, MarkerProgramVariant>>;
  /** Author string stamped on every annotation this engine produces. */
  author: string;
  /** Build the full argv (binary + flags + trailing prompt) for a review run. */
  buildArgv: (prompt: string, model?: string, cwd?: string, opts?: MarkerBuildOptions) => string[];
  /**
   * The same run with its prompt on stdin when the argv is too long for this
   * platform to start at all, or null to keep the argv as built. Used by
   * `buildMarkerCommand` (Copilot, #3798).
   */
  promptViaStdin?: (argv: string[], platform: NodeJS.Platform) => { command: string[]; stdin: string } | null;
  /** Pull readable text out of one parsed stream event, or null if none. */
  extractText: (event: MarkerStreamEvent) => string | null;
  /** Update the stream's provider failure: undefined = unrelated event,
   *  null = successful terminal assistant outcome, string = safe failure. */
  extractError?: (event: MarkerStreamEvent) => string | null | undefined;
  /** Argv (after the binary) for model discovery, e.g. ["models"]. */
  modelsArgv: string[];
  /** Parse the model-discovery stdout into a catalog. */
  parseModels: (stdout: string) => MarkerModel[];
  /** Format one stream line for the live log, or null to skip it. */
  formatLogEvent: (event: MarkerStreamEvent) => string | null;
  /**
   * The same run with its prompt on stdin instead of in the argv, or null when
   * the argv is not this engine's. Used only where the prompt cannot be an
   * argument: a Windows `.cmd` shim, which runs through cmd.exe (#2372).
   */
  promptOnStdin?: (argv: string[]) => { command: string[]; stdin: string } | null;
  /**
   * The engine speaks the Agent Client Protocol (`agy acp`): the job does not
   * spawn the argv as a one-shot CLI but runs one ACP prompt turn through
   * acp-review.ts, which writes the turn as this engine's NDJSON events
   * (`acpReviewEvent`). Its models come from the session's config options,
   * not `modelsArgv`. Review only: Guided Review never offers it. `args` is
   * what follows the program for both the review and its model-list read.
   */
  acp?: { args: readonly string[] };
}

// ---------------------------------------------------------------------------
// Cursor engine helpers
// ---------------------------------------------------------------------------

/**
 * A Cursor partial-output assistant event is a real new text delta only when
 * `timestamp_ms` is present AND `model_call_id` is absent. Every other assistant
 * flush is a duplicate re-emission (pre-tool-call flush or end-of-turn flush).
 */
function cursorIsRealAssistantDelta(event: MarkerStreamEvent): boolean {
  return event.timestamp_ms !== undefined && event.model_call_id === undefined;
}

/** Pull readable text out of a Cursor assistant event's content (string or parts). */
function cursorAssistantText(event: MarkerStreamEvent): string {
  if (typeof event.text === "string") return event.text;
  const message = event.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p): p is { type?: string; text?: string } => !!p && typeof p === "object")
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join("");
  }
  return "";
}

/**
 * Cursor `extractText` for the canonical-text reducer: append a real new delta
 * (timestamp_ms present, model_call_id absent). The no-timestamp branch KEEPS
 * the end-of-turn flush — it covers both partial-streaming-disabled output (the
 * full message arrives once) and the enabled-mode final flush, and is a
 * parse-robustness safety net (extractLastMarkerBlock takes the LAST block, so a
 * duplicate is harmless). result events carry the final text too.
 *
 * This is deliberately MORE lenient than cursorFormatLogEvent, which drops the
 * flush so live logs don't repeat the whole assistant output. Do not unify them.
 */
function cursorExtractText(event: MarkerStreamEvent): string | null {
  if (event.type === "assistant") {
    if (event.timestamp_ms !== undefined) {
      if (cursorIsRealAssistantDelta(event)) return cursorAssistantText(event);
      return null;
    }
    if (event.model_call_id === undefined) return cursorAssistantText(event);
    return null;
  }
  if (event.type === "result") {
    if (typeof event.result === "string") return event.result;
    if (typeof event.text === "string") return event.text;
    return null;
  }
  return null;
}

/**
 * Parse `agent models` / `agent --list-models` output into a model catalog. The
 * CLI prints one model per line as `<id> - <Label>`, wrapped by an "Available
 * models" header and a "Tip: ..." footer. Returns [] when no model lines are
 * present (e.g. unauthenticated: "No models available...").
 */
function cursorParseModels(stdout: string): MarkerModel[] {
  if (!stdout) return [];
  const models: MarkerModel[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    // `id - Label` — id is a single whitespace-free token; the separator is
    // " - " with surrounding spaces (model ids contain hyphens but never " - ").
    const match = /^(\S+)\s+-\s+(.+)$/.exec(line);
    if (!match) continue;
    const id = match[1];
    const label = match[2].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label });
  }
  return models;
}

/**
 * Format one Cursor `stream-json` event for the LiveLogViewer. Applies the same
 * partial-output dedup rule as the reducer: an assistant delta is shown only
 * when `timestamp_ms` is present and `model_call_id` is absent.
 */
function cursorFormatLogEvent(event: MarkerStreamEvent): string | null {
  switch (event.type) {
    case "system": {
      if (event.subtype === "init") {
        const model = typeof event.model === "string" ? event.model : undefined;
        const sessionId = typeof event.session_id === "string" ? event.session_id : undefined;
        const bits = ["[init]"];
        if (model) bits.push(`model=${model}`);
        if (sessionId) bits.push(`session=${sessionId}`);
        return bits.join(" ");
      }
      return null;
    }
    case "assistant": {
      if (!cursorIsRealAssistantDelta(event)) return null;
      const text = cursorAssistantText(event);
      return text ? text : null;
    }
    case "tool_call": {
      const name = typeof event.name === "string" ? event.name : "tool";
      if (event.subtype === "completed") {
        return `[${name}] completed`;
      }
      const args =
        typeof event.args === "string"
          ? event.args.slice(0, 100)
          : event.args !== undefined
            ? JSON.stringify(event.args).slice(0, 100)
            : "";
      return `[${name}] ${args}`.trimEnd();
    }
    case "result": {
      const duration =
        typeof event.duration_ms === "number" ? `${event.duration_ms}ms` : undefined;
      const requestId = typeof event.request_id === "string" ? event.request_id : undefined;
      const bits = ["[result]"];
      if (duration) bits.push(duration);
      if (requestId) bits.push(`request=${requestId}`);
      return bits.length > 1 ? bits.join(" ") : null;
    }
    default:
      return null;
  }
}

/**
 * Build the `cursor-agent -p` command. NOTE the binary is `cursor-agent` (or
 * Cursor's own `agent`, swapped in at spawn by resolveMarkerBinary), NOT
 * `cursor`, and never another program named `agent`.
 *
 * Read-only posture comes entirely from `--mode ask` + `--sandbox enabled` and
 * the absence of `--force`/`--yolo`. `--trust` is required in headless print
 * mode: without it Cursor stops on an interactive workspace-trust prompt that a
 * background job can never answer. The prompt is the trailing positional arg —
 * `agent` reads task text from argv, not stdin. `--model` is omitted when the
 * model is `Auto`/empty so Cursor uses its default model selection. `--workspace`
 * is set to the launch cwd when provided.
 *
 * Escape hatch: on systems where Cursor's sandbox cannot start (NixOS,
 * AppArmor-restricted Linux) the hardcoded `--sandbox enabled` hard-fails the
 * job ("Sandbox mode is enabled but not available on this system") and
 * overrides the user's own `agent sandbox` configuration. `opts.cursorSandbox:
 * false` (resolved from PLANNOTATOR_CURSOR_SANDBOX / config.json
 * `cursorSandbox`) OMITS the pair entirely — never `--sandbox disabled` — so
 * the user's Cursor Agent configuration governs. Tradeoff stated plainly:
 * opting out means the review job's write protection rests on `--mode ask`
 * plus whatever sandboxing the user's own Cursor config provides.
 */
function cursorBuildArgv(
  prompt: string,
  model?: string,
  cwd?: string,
  opts?: MarkerBuildOptions,
): string[] {
  // `auto` is Cursor's default model id — omit --model so the CLI chooses.
  const useModel = !!model && model.toLowerCase() !== "auto";
  return [
    "cursor-agent",
    "-p",
    "--mode",
    "ask",
    "--output-format",
    "stream-json",
    "--stream-partial-output",
    "--trust",
    ...(cwd ? ["--workspace", cwd] : []),
    ...(opts?.cursorSandbox === false ? [] : ["--sandbox", "enabled"]),
    ...(useModel ? ["--model", model] : []),
    // Prompt is the trailing positional arg — agent reads it from argv, not stdin.
    prompt,
  ];
}

// ---------------------------------------------------------------------------
// OpenCode engine helpers
// ---------------------------------------------------------------------------

/**
 * OpenCode `extractText`: the assistant text arrives in `type: "text"` events
 * carrying `part.text` (each finalized once). No partial-output dedup is needed —
 * just return the text part. tool_use / step_start / step_finish / reasoning /
 * error events carry no review text.
 */
function opencodeExtractText(event: MarkerStreamEvent): string | null {
  if (event.type === "text") {
    const part = event.part as { text?: unknown } | undefined;
    if (typeof part?.text === "string") return part.text;
  }
  return null;
}

/**
 * Parse `opencode models` output into a model catalog. The CLI prints one model
 * id per line as `provider/model`. Returns [] when there are no model lines
 * (e.g. unauthenticated / no providers configured).
 */
function opencodeParseModels(stdout: string): MarkerModel[] {
  if (!stdout) return [];
  const models: MarkerModel[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split("\n")) {
    const id = rawLine.trim();
    // A model id is `provider/model` and may carry extra `/` segments (e.g.
    // OpenRouter's `openrouter/deepseek/deepseek-chat-v3`): a leading provider,
    // a slash, then a non-empty remainder, all whitespace-free.
    if (!id || /\s/.test(id) || !/^[^/\s]+\/\S+$/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: id });
  }
  return models;
}

/**
 * Format one `opencode run --format json` event for the LiveLogViewer. Returns a
 * human-readable string, or null if the event should be skipped.
 */
function opencodeFormatLogEvent(event: MarkerStreamEvent): string | null {
  const part = event.part as
    | { text?: unknown; tool?: unknown; state?: { status?: unknown } }
    | undefined;
  switch (event.type) {
    case "text": {
      const text = typeof part?.text === "string" ? part.text.trim() : "";
      return text ? text : null;
    }
    case "tool_use": {
      const tool = typeof part?.tool === "string" ? part.tool : "tool";
      const status = typeof part?.state?.status === "string" ? part.state.status : "";
      return `[${tool}] ${status}`.trimEnd();
    }
    case "error": {
      return "[error] session error";
    }
    default:
      // step_start / step_finish / reasoning — skipped for live logs.
      return null;
  }
}

/**
 * Build the `opencode run` command.
 *
 * `--format json` emits NDJSON events we capture on stdout. `--agent plan` is
 * OpenCode's read-oriented agent — a sensible default for review (it does not
 * edit). The message (prompt) is the trailing positional arg. `--model` is
 * `provider/model` and is omitted when empty so OpenCode uses the configured
 * default.
 *
 * NO `--dir` (#1609): OpenCode 1.x's `run --dir` means "directory to run in,
 * path on remote server if attaching", and OpenCode v2's `run` rejects the flag
 * outright ("Unrecognized flag: --dir"). We never attach to a remote server, so
 * the working directory is expressed the same way as Pi's: the job's spawn cwd
 * (spawnJob already spawns with the build result's `cwd`). `cwd` is accepted
 * only to match the shared `MarkerEngine["buildArgv"]` signature.
 */
function opencodeBuildArgv(prompt: string, model?: string, _cwd?: string): string[] {
  const useModel = !!model && model.trim().length > 0;
  return [
    "opencode",
    "run",
    "--format",
    "json",
    "--agent",
    "plan",
    ...(useModel ? ["--model", model] : []),
    // Message (prompt) is the trailing positional arg.
    prompt,
  ];
}

// ---------------------------------------------------------------------------
// Pi engine helpers
// ---------------------------------------------------------------------------

/**
 * Pi `extractText`: assistant text lives on `message_end` events (the complete
 * message for that turn) as `message.content` blocks with `type: "text"`. We
 * deliberately do NOT also read `message_update` deltas (`text_delta` etc.) —
 * `message_end` already carries the fully-assembled text, so summing both
 * would double the canonical text. Non-assistant messages (the echoed user
 * turn) and non-text content blocks (`thinking`, `toolCall`) contribute
 * nothing here.
 */
function piExtractText(event: MarkerStreamEvent): string | null {
  if (event.type !== "message_end") return null;
  const message = event.message as { role?: unknown; content?: unknown } | undefined;
  if (message?.role !== "assistant") return null;
  const content = message.content;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((b): b is { type?: string; text?: string } => !!b && typeof b === "object")
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("");
  return text ? text : null;
}

/** Strip ANSI SGR escape sequences (color/style codes) from CLI table output. */
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

const MAX_PROVIDER_ERROR_CHARS = 500;

/**
 * Project a provider-owned diagnostic into a single bounded, redaction-safe
 * line suitable for AgentJobInfo.error and server logs. The raw NDJSON record
 * is never surfaced: it may be large and can contain provider metadata.
 */
function sanitizeProviderError(message: unknown, fallback: string): string {
  if (typeof message !== "string") return fallback;

  let withoutControls = "";
  for (const char of stripAnsi(message)) {
    const code = char.charCodeAt(0);
    withoutControls += code < 32 || code === 127 ? " " : char;
  }

  const collapsed = withoutControls.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;

  const redacted = collapsed
    .replace(
      /\b((?:api[-_ ]?key|access[-_ ]?token|authorization|client[-_ ]?secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Bearer\s+)?[^\s,;]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]");

  if (redacted.length <= MAX_PROVIDER_ERROR_CHARS) return redacted;
  return redacted.slice(0, MAX_PROVIDER_ERROR_CHARS - 1).trimEnd() + "…";
}

/** Read Pi's final assistant-message outcome contract without trusting it. */
function piAssistantError(message: unknown): string | null | undefined {
  if (!message || typeof message !== "object") return undefined;
  if (Reflect.get(message, "role") !== "assistant") return undefined;

  const stopReason = Reflect.get(message, "stopReason");
  if (stopReason !== "error" && stopReason !== "aborted") {
    return stopReason === "stop" || stopReason === "length" || stopReason === "toolUse"
      ? null
      : undefined;
  }

  const fallback = stopReason === "aborted" ? "Pi request aborted" : "Pi request failed";
  return sanitizeProviderError(Reflect.get(message, "errorMessage"), fallback);
}

/**
 * Extract Pi's exit-0 in-run failure from its documented JSON event stream.
 * The same AssistantMessage is repeated across message_update, message_end,
 * turn_end, and agent_end; accepting each location makes the completed buffer
 * robust to a truncated final event without inspecting arbitrary output text.
 */
function piExtractError(event: MarkerStreamEvent): string | null | undefined {
  switch (event.type) {
    case "message_update": {
      const assistantEvent = event.assistantMessageEvent;
      if (!assistantEvent || typeof assistantEvent !== "object") return undefined;
      if (Reflect.get(assistantEvent, "type") !== "error") return undefined;
      const nested = piAssistantError(Reflect.get(assistantEvent, "error"));
      if (typeof nested === "string") return nested;
      const reason = Reflect.get(assistantEvent, "reason");
      return reason === "aborted" ? "Pi request aborted" : "Pi request failed";
    }
    case "message_end":
    case "turn_end":
      return piAssistantError(event.message);
    case "agent_end": {
      const messages = event.messages;
      if (!Array.isArray(messages)) return undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        const error = piAssistantError(messages[i]);
        if (error !== undefined) return error;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Parse `pi --list-models` output into a model catalog. Unlike Cursor/OpenCode,
 * Pi prints a HUMAN TABLE (`provider  model  context  max-out  thinking  images`),
 * not one-model-per-recognizable-token-pattern text — so instead of matching a
 * per-line shape, we first locate the header row (whose first two whitespace-
 * separated columns are literally "provider" and "model") and record its column
 * count. Only subsequent lines with that SAME column count are treated as data
 * rows: this is what lets a non-table message (e.g. "No models available. Run
 * `pi login`...", "No models matching \"x\"") — which has no header at all —
 * fail closed to [] rather than being misparsed into garbage ids. On any header
 * match, `provider` + `model` (the first two columns) become `id: "provider/id"`.
 * Never throws; unparseable input returns [].
 */
function piParseModels(stdout: string): MarkerModel[] {
  try {
    if (!stdout) return [];
    // `omp models --json` (Oh My Pi standing in for `pi`) prints JSON, not the table.
    if (stdout.trimStart().startsWith("{")) return ompParseModelsJson(stdout);
    const lines = stripAnsi(stdout)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const headerIndex = lines.findIndex((l) => {
      const cols = l.split(/\s+/);
      return cols[0]?.toLowerCase() === "provider" && cols[1]?.toLowerCase() === "model";
    });
    if (headerIndex === -1) return []; // no recognizable table — e.g. an error/empty message

    const columnCount = lines[headerIndex].split(/\s+/).length;
    const models: MarkerModel[] = [];
    const seen = new Set<string>();
    for (const line of lines.slice(headerIndex + 1)) {
      const cols = line.split(/\s+/);
      if (cols.length !== columnCount) continue; // not a row of this table
      const [provider, model] = cols;
      if (!provider || !model) continue;
      const id = `${provider}/${model}`;
      if (seen.has(id)) continue;
      seen.add(id);
      models.push({ id, label: id });
    }
    return models;
  } catch {
    return [];
  }
}

/**
 * Parse `omp models --json`: `{ models: [{ kind, selector: "provider/id", ... }] }`.
 * Only chat models are offered, by their `selector` (what `--model` takes), so
 * Cursor's models appear as `cursor/<id>`. Never throws; anything else returns [].
 */
function ompParseModelsJson(stdout: string): MarkerModel[] {
  try {
    const rows = (JSON.parse(stdout) as { models?: unknown }).models;
    if (!Array.isArray(rows)) return [];
    const models: MarkerModel[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const { kind, selector, provider, id } = row as Record<string, unknown>;
      if (kind !== undefined && kind !== "chat") continue;
      const selected =
        typeof selector === "string" && selector
          ? selector
          : typeof provider === "string" && typeof id === "string" && provider && id
            ? `${provider}/${id}`
            : "";
      if (!selected || seen.has(selected)) continue;
      seen.add(selected);
      models.push({ id: selected, label: selected });
    }
    return models;
  } catch {
    return [];
  }
}

/** omp's read-only tool allowlist for a review: bash stays, because the review prompt has the agent run git/gh itself. */
const OMP_REVIEW_TOOLS = "read,grep,glob,bash";

/**
 * Rewrite `pi`'s review argv for `omp`, which has no `--no-approve` or
 * `--exclude-tools`: approvals are skipped with `--auto-approve`, and `--no-tools
 * --tools <allowlist>` (no edit/write, and no MCP, extensions or memory loaded in
 * the review's child) replaces excluding the mutation tools. Everything else
 * (`--mode json --no-session --model --thinking -p`) is the same flag in both.
 * The prompt follows `-p` and is never touched.
 */
export function ompAdaptPiArgs(args: string[]): string[] {
  const promptFlag = args.lastIndexOf("-p");
  const flags = promptFlag === -1 ? args : args.slice(0, promptFlag);
  const out: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    const arg = flags[i]!;
    if (arg === "--no-approve") out.push("--auto-approve");
    else if (arg === "--exclude-tools") {
      out.push("--no-tools", "--tools", OMP_REVIEW_TOOLS);
      i++; // its value: pi's `edit,write`
    } else out.push(arg);
  }
  return promptFlag === -1 ? out : [...out, ...args.slice(promptFlag)];
}

/**
 * Format one Pi `--mode json` event for the LiveLogViewer. Tool calls surface
 * as `tool_execution_start` (name + a brief args preview); assistant text
 * surfaces once, on `message_end` (same event `piExtractText` reads — the
 * live log and the marker extraction agree on when a turn's text is final).
 * Thinking/reasoning content (`message_update` with a `thinking_*` assistant
 * event, or `type: "thinking"` content blocks) is intentionally NOT surfaced —
 * same posture as Cursor/OpenCode, which only show finalized assistant text,
 * never raw reasoning deltas. Everything else (session header, agent/turn
 * lifecycle, message_start, message_update deltas, tool_execution_update/end)
 * is noise for a live log and is skipped. Unknown event types return null.
 */
function piFormatLogEvent(event: MarkerStreamEvent): string | null {
  switch (event.type) {
    case "tool_execution_start": {
      const name = typeof event.toolName === "string" ? event.toolName : "tool";
      const args =
        event.args !== undefined ? JSON.stringify(event.args).slice(0, 100) : "";
      return `[${name}] ${args}`.trimEnd();
    }
    case "message_end": {
      const text = piExtractText(event);
      return text ? text : null;
    }
    default:
      return null;
  }
}

/**
 * Build the `pi --mode json` command.
 *
 * `--no-approve` is a SECURITY requirement, not a style choice: non-interactive
 * Pi silently applies `defaultProjectTrust` when unset, and an untrusted
 * checkout's `.pi/settings.json` / project extensions / project skills must
 * NEVER be allowed to load for an arbitrary review job. `--no-session` keeps
 * the run ephemeral so background jobs don't accumulate in the user's
 * `~/.pi/agent/sessions`. Pi has NO `--cwd`/`--workspace`/`--dir` flag (unlike
 * Cursor's `--workspace`; OpenCode's run also relies on the spawn cwd) — it always operates on the
 * process's actual working directory, which is exactly the job's spawn cwd
 * (spawnJob already spawns with the build result's `cwd`), so `cwd` is
 * accepted only to match the shared `MarkerEngine["buildArgv"]` signature and
 * is otherwise unused here. The prompt is the trailing positional arg after
 * `-p`. `--model` is omitted when empty/omitted so Pi falls back to its own
 * configured default model.
 *
 * SEMANTICS NOTE (do not "fix" this later): `pi --mode json` exits 0 even when
 * the agent's own run errored or was aborted — the text-mode stopReason check
 * in Pi's print-mode is gated on `mode === "text"`, so JSON mode never sets a
 * non-zero exit for an in-run failure. The marker pipeline is fail-closed;
 * when marker parsing fails, the shared stream reducer preserves Pi's
 * structured assistant error instead of misclassifying it as malformed marker
 * output. Exit 1 here means Pi itself crashed or was misconfigured (bad model,
 * no auth, extension load failure), which is a separate, correctly-surfaced
 * failure mode.
 */
function piBuildArgv(prompt: string, model?: string, cwd?: string, opts?: MarkerBuildOptions): string[] {
  void cwd; // no cwd flag exists — spawn cwd is authoritative (see comment above)
  const useModel = !!model && model.trim().length > 0;
  return [
    "pi",
    "--mode",
    "json",
    "--no-session",
    "--no-approve",
    // Full read-only (`--tools read,grep,find,ls`) would break these jobs:
    // the review/guide prompt tells the agent to inspect the diff itself
    // (git diff/log, gh pr view, etc. per buildAgentReviewUserMessage), which
    // needs Bash, not just file-read tools. `--exclude-tools edit,write`
    // instead removes only Pi's purpose-built mutation tools while keeping
    // every inspection path (Bash included) intact. Bash itself is therefore
    // still available here — the same residual trust level as Cursor and
    // OpenCode, whose CLIs offer no tool-restriction flags at all and so run
    // with Bash unrestricted too. PR jobs additionally run inside disposable
    // worktrees, bounding the blast radius of anything Bash could still do.
    "--exclude-tools",
    "edit,write",
    ...(useModel ? ["--model", model] : []),
    // Pi's unified reasoning knob (thinking level) applies to whatever model
    // is selected; omitted ⇒ Pi's own default (medium).
    ...(opts?.thinking ? ["--thinking", opts.thinking] : []),
    // Prompt is the trailing positional arg after -p.
    "-p",
    prompt,
  ];
}

/**
 * Pi reads piped stdin as the message (`readPipedStdin`, in every release
 * since the 0.79.1 peer floor), so `pi … -p <prompt>` runs the same as
 * `pi … -p` with the prompt on stdin.
 */
function piPromptOnStdin(argv: string[]): { command: string[]; stdin: string } | null {
  if (argv.length < 2 || argv[argv.length - 2] !== "-p") return null;
  return { command: argv.slice(0, -1), stdin: argv[argv.length - 1]! };
}

// ---------------------------------------------------------------------------
// Copilot engine helpers
// ---------------------------------------------------------------------------

/**
 * Copilot `extractText`: assistant text lives on `assistant.message` events
 * (the complete message for that turn) as `data.content`. We deliberately do
 * NOT also read `assistant.message_delta` events — `assistant.message` already
 * carries the fully-assembled text, so summing both would double the canonical
 * text (same shape as Pi's message_update/message_end split). A message that
 * only carries toolRequests has empty content and contributes nothing.
 */
function copilotExtractText(event: MarkerStreamEvent): string | null {
  if (event.type !== "assistant.message") return null;
  const data = event.data as { content?: unknown } | undefined;
  return typeof data?.content === "string" && data.content ? data.content : null;
}

/**
 * Parse `copilot help config` output into a model catalog. Copilot has no
 * dedicated model-list command; the config help enumerates the valid values of
 * the `model` setting as an indented block:
 *
 *   `model`: AI model to use for Copilot CLI; ...
 *     - "claude-sonnet-5"
 *     - "gpt-5.5"
 *
 * We locate the `model`: line, then collect consecutive `- "<id>"` lines until
 * the first line that isn't one (the next setting's block). No header found —
 * e.g. a future help rewrite — fails closed to [] (the picker just offers
 * "Default" and the --model flag is omitted).
 */
function copilotParseModels(stdout: string): MarkerModel[] {
  try {
    if (!stdout) return [];
    const lines = stripAnsi(stdout).split("\n");
    const headerIndex = lines.findIndex((l) => /^\s*`model`\s*:/.test(l));
    if (headerIndex === -1) return [];

    const models: MarkerModel[] = [];
    const seen = new Set<string>();
    for (const line of lines.slice(headerIndex + 1)) {
      const match = /^\s*-\s*"([^"]+)"\s*$/.exec(line);
      if (!match) break; // end of the model value block
      const id = match[1];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, label: id });
    }
    return models;
  } catch {
    return [];
  }
}

/**
 * Format one `copilot --output-format json` event for the LiveLogViewer. Tool
 * calls surface as `tool.execution_start` (toolName + args preview) and their
 * failures as `tool.execution_complete` errors (a permission denial is worth
 * seeing live); assistant text surfaces once, on `assistant.message` — the same
 * event `copilotExtractText` reads. Session bookkeeping (mcp_servers_loaded,
 * skills_loaded), the echoed user turn, turn lifecycle, and per-character
 * `assistant.message_delta` events are noise and are skipped.
 */
function copilotFormatLogEvent(event: MarkerStreamEvent): string | null {
  const data = event.data as Record<string, unknown> | undefined;
  switch (event.type) {
    case "session.tools_updated": {
      const model = typeof data?.model === "string" ? data.model : undefined;
      return model ? `[init] model=${model}` : null;
    }
    case "tool.execution_start": {
      const name = typeof data?.toolName === "string" ? data.toolName : "tool";
      const args = data?.arguments !== undefined ? JSON.stringify(data.arguments).slice(0, 100) : "";
      return `[${name}] ${args}`.trimEnd();
    }
    case "tool.execution_complete": {
      const error = data?.error as { message?: unknown } | undefined;
      if (error && typeof error.message === "string") return `[tool] ${error.message}`;
      return null; // success — the start line already showed the call
    }
    case "assistant.message": {
      const text = copilotExtractText(event);
      return text ? text : null;
    }
    default:
      return null;
  }
}

/**
 * Build the `copilot -p` command.
 *
 * `--output-format json` emits the JSONL event stream we capture on stdout.
 * `--no-ask-user` disables the ask_user tool (a background job can never
 * answer), and in non-interactive mode any tool without an allow rule is
 * auto-denied rather than prompted — the model receives a clean "denied"
 * result and continues. Read-ONLY-ish posture: `--deny-tool=write` removes the
 * file-mutation tools (deny rules beat every allow rule, per Copilot's
 * permission docs) and the allowlist opens only the VCS/forge inspection
 * commands the review/guide prompts rely on (`git`/`gh`/`glab`/`jj`, plus wc) —
 * the same command families Claude's fine-grained allowlist grants, at
 * first-level-subcommand-wildcard granularity because that's the pattern shape
 * Copilot documents for git/gh. Shell is otherwise auto-denied, which puts
 * Copilot BETWEEN Claude (full subcommand granularity) and Cursor/OpenCode/Pi
 * (Bash unrestricted) on the trust spectrum. `--disable-builtin-mcps` skips the
 * github-mcp-server handshake at startup (PR reads go through the allowlisted
 * `gh` CLI instead); `--no-auto-update` keeps a background job from pausing to
 * download a CLI update. The `=` form is used for the variadic permission
 * flags so they can never greedily consume a following argument. The prompt is
 * the value of `-p`, passed last. `--model` is omitted when empty or `auto`
 * so Copilot picks its own default.
 */
function copilotBuildArgv(prompt: string, model?: string, cwd?: string): string[] {
  const useModel = !!model && model.trim().length > 0 && model.toLowerCase() !== "auto";
  return [
    "copilot",
    ...(cwd ? ["-C", cwd] : []),
    "--output-format",
    "json",
    "--no-ask-user",
    "--no-auto-update",
    "--disable-builtin-mcps",
    "--deny-tool=write",
    // Deny rules take precedence over every allow rule (Copilot's documented
    // permission model), and match at first-level-subcommand granularity
    // ("git push", "gh pr create") — probe-verified: with these in place,
    // `git log` runs while `git push --dry-run` is denied. This keeps the
    // broad `git:*`/`gh:*` allows below for inspection ergonomics while
    // structurally blocking the high-consequence verbs a prompt-injected
    // background job could abuse: remote writes (push), working-tree
    // destruction (reset/clean/checkout/restore — local reviews run in the
    // user's REAL working tree, so these mean uncommitted-work loss), and
    // outward-facing forge writes (PR/MR/issue comments, creation, merges),
    // which the review methodology already forbids at the prompt level.
    "--deny-tool=shell(git push)",
    "--deny-tool=shell(git reset)",
    "--deny-tool=shell(git clean)",
    "--deny-tool=shell(git checkout)",
    "--deny-tool=shell(git restore)",
    "--deny-tool=shell(gh pr comment)",
    "--deny-tool=shell(gh pr create)",
    "--deny-tool=shell(gh pr merge)",
    "--deny-tool=shell(gh pr close)",
    "--deny-tool=shell(gh pr edit)",
    "--deny-tool=shell(gh pr review)",
    "--deny-tool=shell(gh issue comment)",
    "--deny-tool=shell(gh issue create)",
    "--deny-tool=shell(glab mr note)",
    "--deny-tool=shell(glab mr create)",
    "--deny-tool=shell(glab mr merge)",
    "--deny-tool=shell(glab mr close)",
    "--allow-tool=shell(git:*)",
    "--allow-tool=shell(gh:*)",
    "--allow-tool=shell(glab:*)",
    "--allow-tool=shell(jj:*)",
    "--allow-tool=shell(wc)",
    ...(useModel ? ["--model", model] : []),
    // Prompt is the value of -p; copilotPromptOnStdin moves it to stdin only
    // where -p cannot work.
    "-p",
    prompt,
  ];
}

/**
 * Sizes at which a Copilot command line cannot be started at all, so
 * `-p <prompt>` fails before Copilot runs. Each counts the terminating nulls.
 */
const COPILOT_ARGV_LIMITS = {
  /** Windows CreateProcess: the whole command line, in characters. */
  win32: 32_767,
  /** Linux MAX_ARG_STRLEN: one argument (the prompt), in bytes. */
  linux: 131_072,
  /** macOS (and others) ARG_MAX: all arguments plus the environment, in bytes. */
  other: 1_048_576,
} as const;

/**
 * Where Copilot's prompt goes (#3798). It stays `-p <prompt>`, as it always
 * was, except where that cannot work: a Windows `.cmd`/`.bat` shim (cmd.exe
 * refuses an argument with a line break, and every prompt has one) or a
 * command line over the platform's limit above. Only then is the prompt piped
 * on stdin with `-p <prompt>` dropped. The sizes are lower bounds of the real
 * ones, so a run that fits is never moved. Null keeps the argv as built.
 */
export function copilotPromptOnStdin(
  argv: string[],
  platform: NodeJS.Platform,
  commandScript: boolean,
): { command: string[]; stdin: string } | null {
  if (argv.length < 2 || argv[argv.length - 2] !== "-p") return null;
  const prompt = argv[argv.length - 1]!;
  const tooLong =
    platform === "win32" ? argv.reduce((n, arg) => n + arg.length + 1, 0) > COPILOT_ARGV_LIMITS.win32
    : platform === "linux" ? Buffer.byteLength(prompt) + 1 > COPILOT_ARGV_LIMITS.linux
    : argv.reduce((n, arg) => n + Buffer.byteLength(arg) + 1, 0) > COPILOT_ARGV_LIMITS.other;
  if (!commandScript && !tooLong) return null;
  return { command: argv.slice(0, -2), stdin: prompt };
}

// ---------------------------------------------------------------------------
// The four descriptors + registry.
// ---------------------------------------------------------------------------

const CURSOR_ENGINE: MarkerEngine = {
  id: "cursor",
  name: "Cursor CLI",
  binary: "cursor-agent",
  altBinaries: ["agent"],
  binarySignature: CURSOR_CLI_SIGNATURE,
  author: "Cursor",
  buildArgv: cursorBuildArgv,
  extractText: cursorExtractText,
  modelsArgv: ["models"],
  parseModels: cursorParseModels,
  formatLogEvent: cursorFormatLogEvent,
};

const OPENCODE_ENGINE: MarkerEngine = {
  id: "opencode",
  name: "OpenCode",
  binary: "opencode",
  author: "OpenCode",
  buildArgv: opencodeBuildArgv,
  extractText: opencodeExtractText,
  modelsArgv: ["models"],
  parseModels: opencodeParseModels,
  formatLogEvent: opencodeFormatLogEvent,
};

const PI_ENGINE: MarkerEngine = {
  id: "pi",
  name: "Pi",
  binary: "pi",
  author: "Pi",
  buildArgv: piBuildArgv,
  extractText: piExtractText,
  extractError: piExtractError,
  modelsArgv: ["--list-models"],
  // When `pi` is not installed, Oh My Pi's `omp` runs the same review (and offers its
  // providers' models, Cursor's among them).
  altBinaries: ["omp"],
  binarySignature: OMP_CLI_SIGNATURE,
  variants: {
    omp: { adaptArgv: ompAdaptPiArgs, modelsArgv: ["models", "--json", "--no-extensions"] },
  },
  parseModels: piParseModels,
  formatLogEvent: piFormatLogEvent,
  promptOnStdin: piPromptOnStdin,
};

const COPILOT_ENGINE: MarkerEngine = {
  id: "copilot",
  name: "Copilot CLI",
  binary: "copilot",
  author: "Copilot",
  buildArgv: copilotBuildArgv,
  extractText: copilotExtractText,
  modelsArgv: ["help", "config"],
  parseModels: copilotParseModels,
  formatLogEvent: copilotFormatLogEvent,
  // planAgentJobSpawn calls this only for a Windows .cmd/.bat shim.
  promptOnStdin: (argv) => copilotPromptOnStdin(argv, "win32", true),
  promptViaStdin: (argv, platform) => copilotPromptOnStdin(argv, platform, false),
};

// ---------------------------------------------------------------------------
// Antigravity engine — `agy acp`, driven over ACP by acp-review.ts, which turns
// the prompt turn into the NDJSON events below (one JSON object per line), so
// the shared reducer, parser and log formatter take it like any other engine.
// ---------------------------------------------------------------------------

/** One line of an ACP review run's stdout (written by acp-review.ts). */
export type AcpReviewEvent =
  /** The agent's message text, coalesced from `agent_message_chunk`s. */
  | { type: "text"; text: string }
  /** A tool call the agent made or updated (`tool_call` / `tool_call_update`). */
  | { type: "tool"; title: string; kind?: string; status?: string }
  /** A permission request and what the review answered. */
  | { type: "permission"; title: string; kind?: string; answer: "allowed" | "refused" }
  /** The model and effort the session runs with, or a requested one it does not offer. */
  | { type: "session"; model?: string; effort?: string; note?: string }
  /** The turn ended (`session/prompt`'s stopReason). */
  | { type: "end"; stopReason: string };

/** A turn that ended without a full answer, in words; null for a normal end. */
export function acpStopReasonError(stopReason: string): string | null {
  if (stopReason === "end_turn") return null;
  if (stopReason === "refusal") return "Antigravity refused to answer.";
  if (stopReason === "max_tokens") return "Antigravity reached its token limit before it finished.";
  if (stopReason === "max_turn_requests") return "Antigravity reached its turn limit before it finished.";
  if (stopReason === "cancelled") return "Antigravity's turn was cancelled.";
  return `Antigravity stopped (${stopReason}).`;
}

function antigravityExtractText(event: MarkerStreamEvent): string | null {
  return event.type === "text" && typeof event.text === "string" ? event.text : null;
}

function antigravityExtractError(event: MarkerStreamEvent): string | null | undefined {
  if (event.type !== "end" || typeof event.stopReason !== "string") return undefined;
  return acpStopReasonError(event.stopReason);
}

function antigravityFormatLogEvent(event: MarkerStreamEvent): string | null {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (event.type) {
    case "text":
      return str(event.text).trim() || null;
    case "tool":
      return `[${str(event.kind) || "tool"}] ${str(event.title)}${event.status ? ` (${str(event.status)})` : ""}`.trimEnd();
    case "permission":
      return `[${str(event.answer)}] ${str(event.title) || str(event.kind)}`.trimEnd();
    case "session": {
      if (event.note) return `[session] ${str(event.note)}`;
      const bits = [event.model && `model=${str(event.model)}`, event.effort && `effort=${str(event.effort)}`].filter(Boolean);
      return bits.length ? `[session] ${bits.join(" ")}` : null;
    }
    case "end":
      return `[end] ${str(event.stopReason)}`;
    default:
      return null;
  }
}

/**
 * What a review (and its model-list read) runs after `agy`: the ACP server in
 * Antigravity's sandbox mode, whose terminal restrictions apply to commands
 * Antigravity runs without asking. The Inbox launch is not a review and does
 * not use it. Never `--dangerously-skip-permissions`.
 */
export const ANTIGRAVITY_REVIEW_ARGS: readonly string[] = ["acp", "--sandbox"];

/**
 * `agy acp --sandbox`: the command names the program and its ACP arguments; the
 * prompt is never an argument. It always moves to `stdinPrompt`, which the job
 * hands to acp-review.ts as the turn's text (nothing is written to agy's stdin
 * but ACP). Model and effort are chosen over ACP after `session/new`.
 */
function antigravityBuildArgv(prompt: string): string[] {
  return ["agy", ...ANTIGRAVITY_REVIEW_ARGS, prompt];
}

const ANTIGRAVITY_ENGINE: MarkerEngine = {
  id: "antigravity",
  name: "Antigravity",
  binary: "agy",
  author: "Antigravity",
  buildArgv: antigravityBuildArgv,
  promptViaStdin: (argv) => ({ command: argv.slice(0, -1), stdin: argv.at(-1) ?? "" }),
  extractText: antigravityExtractText,
  extractError: antigravityExtractError,
  modelsArgv: [],
  parseModels: () => [],
  formatLogEvent: antigravityFormatLogEvent,
  acp: { args: ANTIGRAVITY_REVIEW_ARGS },
};

export const MARKER_ENGINES: Record<MarkerEngineId, MarkerEngine> = {
  cursor: CURSOR_ENGINE,
  opencode: OPENCODE_ENGINE,
  pi: PI_ENGINE,
  copilot: COPILOT_ENGINE,
  antigravity: ANTIGRAVITY_ENGINE,
};

// ---------------------------------------------------------------------------
// Stream reduction — line-buffered NDJSON reducer, shared across engines.
// ---------------------------------------------------------------------------

export interface MarkerStreamReduction {
  /** Canonical assistant/result text — the substrate for marker extraction. */
  canonicalText: string;
  /** Number of NDJSON records that parsed successfully. */
  recordCount: number;
  /** Last structured, sanitized provider failure found in the stream. */
  providerError: string | null;
}

/**
 * Reduce a complete NDJSON stdout buffer into canonical text by calling the
 * engine's `extractText` on every parsed record.
 *
 * Critically line-buffered: only complete lines (terminated by `\n`) are parsed.
 * A trailing partial line with no newline is treated as complete (the process
 * has exited by the time this runs on the accumulated buffer), but mid-stream
 * chunk boundaries never corrupt a record because the whole buffer is joined
 * before splitting on newlines.
 */
export function reduceMarkerStream(stdout: string, engine: MarkerEngine): MarkerStreamReduction {
  let canonicalText = "";
  let recordCount = 0;
  let providerError: string | null = null;

  if (!stdout) return { canonicalText, recordCount, providerError };

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    let event: MarkerStreamEvent;
    try {
      event = JSON.parse(line) as MarkerStreamEvent;
    } catch {
      continue; // not a complete/valid NDJSON record — skip
    }
    recordCount++;

    const text = engine.extractText(event);
    if (text) canonicalText += text;

    const error = engine.extractError?.(event);
    if (error !== undefined) providerError = error;
  }

  return { canonicalText, recordCount, providerError };
}

// ---------------------------------------------------------------------------
// Marker-block parsing — reduce → take the LAST complete marker block → parse →
// schema-validate. Returns null on any failure (caller fails the job).
// ---------------------------------------------------------------------------

/**
 * Extract the content of the LAST complete marker block from canonical text.
 * The open/close tags carry the job nonce, so bare `plannotator-review-json`
 * mentions in the diff or the model's prose (which lack the nonce) are ignored
 * rather than mistaken for delimiters.
 */
export function extractLastMarkerBlock(text: string, openTag: string, closeTag: string): string | null {
  let result: string | null = null;
  let searchFrom = 0;

  while (true) {
    const open = text.indexOf(openTag, searchFrom);
    if (open === -1) break;
    const contentStart = open + openTag.length;
    const close = text.indexOf(closeTag, contentStart);
    // A dangling opener (no matching close) almost always means the model's
    // final block was truncated mid-stream. Fail closed — return null — rather
    // than silently falling back to an earlier (draft, or echoed prompt-example)
    // block, which would mark a truncated review green with the wrong findings.
    if (close === -1) return null;
    result = text.slice(contentStart, close);
    searchFrom = close + closeTag.length;
  }

  return result;
}

/**
 * Parse a marker engine's NDJSON stdout into a validated review output.
 *
 * Pipeline: line-buffered NDJSON reduce → reconstruct canonical text → take the
 * LAST complete marker block → JSON.parse → schema-validate. Returns null on
 * ANY failure (missing marker, malformed JSON, schema mismatch) so the caller
 * can fail the job.
 */
export function parseMarkerStreamOutput(stdout: string, engine: MarkerEngine, nonce: string): MarkerReviewOutput | null {
  if (!stdout || !stdout.trim()) return null;
  if (!nonce) return null; // no expected nonce → cannot trust any block

  const { canonicalText } = reduceMarkerStream(stdout, engine);
  if (!canonicalText) return null;

  const block = extractLastMarkerBlock(canonicalText, markerOpen(nonce), markerClose(nonce));
  if (block === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(block.trim());
  } catch {
    return null;
  }

  return validateMarkerReviewOutput(parsed);
}

// ---------------------------------------------------------------------------
// Live log formatter — parse one NDJSON line, hand the event to the engine.
// ---------------------------------------------------------------------------

/**
 * Format one NDJSON line for the LiveLogViewer using the engine's per-event
 * formatter. Returns a human-readable string, or null if the line should be
 * skipped (unparseable or not log-worthy).
 */
export function formatMarkerLogEvent(line: string, engine: MarkerEngine): string | null {
  let event: MarkerStreamEvent;
  try {
    event = JSON.parse(line) as MarkerStreamEvent;
  } catch {
    return null;
  }
  return engine.formatLogEvent(event);
}

// ---------------------------------------------------------------------------
// Review prompt — investigation-first methodology (shared with Cursor/OpenCode
// today, byte-identical) split from the marker-block output contract so a custom
// review profile can replace the methodology while the contract — the only thing
// that makes marker output parseable — is ALWAYS appended.
// ---------------------------------------------------------------------------

export const MARKER_REVIEW_METHODOLOGY = `# Code Review

## Your role
You are a senior engineer reviewing a code change. Find the bugs a maintainer
would fix before merging — logic errors, regressions, broken edge cases,
security holes with a real exploit path, data-loss risks. You are not a linter
or style checker. Optimize for findings that get resolved, not for volume: a
few real, well-evidenced bugs beat a long list of nits.

## Method — investigate before you report
You have tools. Use them. Do not judge the diff in isolation:
  - Read the full function and module around each change, not just the hunk.
  - Trace call sites and data flow to see how the changed code is actually used.
  - Read any repo guidance and honor it if present: AGENTS.md, CLAUDE.md,
    REVIEW.md, and any rules files at the repo root and in the directories
    you're reviewing. Treat these as authoritative for this repo and respect any
    skip/ignore rules they define.
  - Before reporting, check whether the issue is already handled elsewhere (a
    guard, try/catch, fallback, type guarantee).
  - Look at sibling code and tests: is the pattern you're flagging used safely
    elsewhere? Is the failure path you fear already covered?

## What to look for
  - Correctness: logic errors, regressions, broken edge cases, off-by-one,
    wrong results, build/type breakage.
  - Robustness: unhandled errors on realistic paths, resource/process leaks,
    races with observable consequences, state left inconsistent on failure.
  - Security (only when the change introduces it): execution of
    user/client-controlled input, trusting unvalidated external or model
    output, weakened trust/read-only guarantees, newly exposed surfaces.
  - Contracts & attribution: wrong file/line/path mapping, scope confusion, or a
    change to one side of a contract (types, API shape, parallel
    implementations) without the matching change on the other side.
  - Clear, citable violations of the repo guidance files above.

## Validate every finding
Confirm each candidate is real by tracing the actual code path. If you can't
show how it triggers, drop it — prefer silence over a false positive. The
confirmation you write becomes the \`reasoning\` field: what triggers it, what
breaks, and why it isn't already handled.

## Severity — report what a maintainer would actually fix
  important — should be fixed before merge: data loss, silent wrong results,
    security with an exploit path, crashes/leaks, contract drift that breaks a
    real consumer, fail-open where it must fail-closed.

  nit — minor and non-blocking: a real but low-impact edge case, missing
    handling on an unlikely path, a robustness gap with an easy workaround.

  pre_existing — a genuine bug in surrounding code NOT introduced by this
    change. Only flag when it directly affects the changed code path.

## Do NOT report
  - Formatting, naming, or style preferences (unless a repo guideline requires).
  - Missing tests, unless the change adds non-trivial logic with no test
    coverage at all.
  - Hypothetical problems needing exotic conditions with no real code path.
  - Speculative refactors or "this could be cleaner" outside the change's scope.

## Hard constraints
- This is a read-only review. Do NOT modify files.
- Do NOT post any comments to GitHub or GitLab. Do NOT use gh pr comment, glab,
  or any commenting tool.
- Never approve or block the change. Your only output is findings.`;

export function buildMarkerOutputContract(nonce: string): string {
  return `## Output contract
Your only machine-readable output is a single marker-delimited JSON block.
Any natural-language commentary you write must come BEFORE the final marker
block. Emit the block exactly once, as the last thing in your response. The
opening and closing tags carry a session id (after the colon) — reproduce both
tags EXACTLY as shown, including that id, or your findings will be discarded:

${markerOpen(nonce)}
{
  "findings": [
    {
      "file": "packages/server/review.ts",
      "line": 123,
      "end_line": 123,
      "severity": "important",
      "description": "The issue...",
      "reasoning": "Why this is a real issue..."
    }
  ],
  "summary": {
    "correctness": "Issues Found",
    "explanation": "One important issue was found.",
    "confidence": 0.85
  }
}
${markerClose(nonce)}

Schema:
- findings: array of objects, each with
  - file: string or null — path as shown in the diff. Use null for a general,
    review-level note that isn't about any one file.
  - line: integer or null — start line, post-change numbering. Give a line for a
    line-level issue; use null for a whole-file issue or a general note.
  - end_line: integer or null — end line; equal to line for a single line, null
    when line is null.
  - severity: one of "important", "nit", "pre_existing"
  - description: string (one paragraph) — state the IMPACT (what breaks, for
    whom) and the TRIGGER (when it happens); suggest a minimal fix if obvious
  - reasoning: string (how the issue was confirmed)
- summary: object with
  - correctness: string ("Correct" or "Issues Found")
  - explanation: string (one sentence)
  - confidence: number between 0 and 1

Place each finding by how specific it is: give file AND line for a line-level
issue; give file with line null for a whole-file issue; set both file and line
null for a general, review-level note. Never invent a line you are unsure of —
drop to a file or general placement instead of guessing. Cite file/line from the
new (post-change) code. One finding per distinct bug — do not stack unrelated
issues. If no issues are found, return an empty "findings" array with a valid
summary.`;
}

/**
 * Compose a marker engine's review prompt.
 *
 * A custom review profile REPLACES the methodology (its own instructions take
 * over). But unlike Claude/Codex — which use a native schema flag — marker
 * engines have NO schema flag, so the marker output contract is the ONLY thing
 * that makes their output parseable. It is therefore ALWAYS appended, even for a
 * custom profile. (This is why we do NOT call composeReviewPrompt directly: that
 * helper REPLACES the whole system prompt for custom profiles, which would strip
 * our contract.)
 *
 * The contract embeds `nonce` in its marker tags; the caller must generate it
 * with makeMarkerNonce() and recover it with extractMarkerNonce() at parse time.
 *
 *   <methodology OR custom profile instructions>
 *   <marker output contract (nonce-tagged)>
 *   ---
 *   <user message>
 */
export function composeMarkerReviewPrompt(
  profile: ResolvedReviewProfile | undefined,
  userMessage: string,
  nonce: string,
  shellGuidance?: string,
): string {
  const head = profileHasCustomSection(profile)
    ? (profile as ResolvedReviewProfile).instructions.trim()
    : MARKER_REVIEW_METHODOLOGY;
  const parts = [head, ...(shellGuidance ? [`## Shell access\n${shellGuidance}`] : []), buildMarkerOutputContract(nonce)];
  return parts.join("\n\n") + "\n\n---\n\n" + userMessage;
}

// ---------------------------------------------------------------------------
// Command builder
// ---------------------------------------------------------------------------

export interface MarkerCommandResult {
  command: string[];
  /** Prompt text to pipe on stdin, when the engine's `promptViaStdin` moved it there. */
  stdinPrompt?: string;
}

/**
 * The engine's CLI on PATH: `binary`, else an `altBinaries` name that is the
 * same CLI (Cursor's `agent`, never Grok Build's or another tool's). Null when
 * none is installed. `which` is the runtime's PATH lookup.
 */
export function resolveMarkerBinary(
  engine: MarkerEngine,
  which: (name: string) => string | null,
  sameProgram: SameProgramCheck = isSameProgram,
): Promise<ResolvedProgram | null> {
  return resolveProgram({ command: engine.binary, alt: engine.altBinaries, signature: engine.binarySignature }, which, sameProgram);
}

/**
 * The argv to spawn: when it starts with one of the engine's names, that name
 * is replaced by the one resolveMarkerBinary found. When none was found the
 * argv keeps the engine's own name, so the spawn fails as "not found" rather
 * than starting another program.
 */
export function withMarkerBinary(command: string[], engine: MarkerEngine, resolved: ResolvedProgram | null): string[] {
  if (!engine.altBinaries?.length) return command;
  const names = [engine.binary, ...engine.altBinaries];
  if (command.length === 0 || !names.includes(command[0]!)) return command;
  // By name: the spawn looks it up on the same PATH and finds the file that
  // was checked (on Windows with the same .exe/.cmd extension).
  const name = resolved?.name ?? engine.binary;
  const args = command.slice(1);
  return [name, ...(engine.variants?.[name]?.adaptArgv(args) ?? args)];
}

/** Build the full argv (and optional stdinPrompt) for a review run with the given engine. */
export function buildMarkerCommand(
  engine: MarkerEngine,
  prompt: string,
  model?: string,
  cwd?: string,
  opts?: MarkerBuildOptions,
): MarkerCommandResult {
  const command = engine.buildArgv(prompt, model, cwd, opts);
  const moved = engine.promptViaStdin?.(command, opts?.platform ?? process.platform);
  return moved ? { command: moved.command, stdinPrompt: moved.stdin } : { command };
}

// ---------------------------------------------------------------------------
// Finding transform — marker findings → external annotations. IDENTICAL logic
// to transformClaudeFindings (classifyFindingPlacement; nothing dropped); only
// the author differs, supplied by the engine descriptor.
// ---------------------------------------------------------------------------

export type MarkerReviewAnnotationInput = ReviewAnnotationInput;

/** Transform marker findings into the external annotation format. */
export function transformMarkerFindings(
  findings: MarkerFinding[],
  source: string,
  author: string,
  cwd?: string,
  pathTransform?: (path: string) => string,
): MarkerReviewAnnotationInput[] {
  // Routing (line / whole-file / general) is shared with Claude in
  // review-findings.ts — nothing is dropped; only the author differs per engine.
  return transformSeverityFindings(findings, source, author, cwd, pathTransform);
}

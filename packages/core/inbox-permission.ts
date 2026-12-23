/**
 * Claude Code permission prompts answered in the Inbox (launch, PR 2; PLAN
 * "Permission hook"). A session the Inbox launched runs
 * `plannotator inbox permission-hook` on every PermissionRequest; the hook
 * hands the event to the Inbox, which asks the person with an ordinary
 * question card in the launch thread, and prints the person's answer in the
 * shape Claude Code reads (proved in .ops/work/bg-perm-test/RESULTS.md).
 *
 * Pure and browser-safe: what the question says, which choices it offers,
 * and how an answer becomes Claude Code's decision. The server and the hook
 * share it; the window reads `isInboxPermissionSession` to draw the card.
 *
 * The question is written by its own identity, `perm:<session id>`, so the
 * person's answer is never handed to the session's own poll as a new turn.
 */

import type { QuestionAnswer } from "./question-block";
import { inboxCommandPreview } from "./inbox-command-preview";
import { cutText } from "./text-cut";

export const INBOX_PERMISSION_ALLOW_ONCE = "Allow once";
export const INBOX_PERMISSION_DENY = "Deny";

/** The author session of a permission question: `perm:<Claude Code session id>`. */
export const INBOX_PERMISSION_SESSION_PREFIX = "perm:";

export const inboxPermissionSession = (sessionId: string): string => `${INBOX_PERMISSION_SESSION_PREFIX}${sessionId}`;

/** Whether an author session is a permission question's (`perm:…`). */
export function isInboxPermissionSession(session: string | null | undefined): boolean {
  return typeof session === "string" && session.startsWith(INBOX_PERMISSION_SESSION_PREFIX);
}

/** The follow-ups that withdraw a question no hook waits on any more. */
export const INBOX_PERMISSION_ANSWERED_IN_TERMINAL = "Answered in Terminal.";
export const INBOX_PERMISSION_NO_LONGER_WAITING = "No longer waiting.";
export const INBOX_PERMISSION_TIMED_OUT = "Claude Code said no by itself after 2 minutes.";
/** The follow-up when a card could not offer exactly this prompt's choices: it is never answered here. */
export const INBOX_PERMISSION_ASK_IN_TERMINAL = "This one can't be answered here. Answer it in Terminal.";

/** The part of Claude Code's PermissionRequest stdin the Inbox reads. */
export interface InboxPermissionEvent {
  session_id: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd: string | null;
  permission_suggestions: Record<string, unknown>[];
  /** The session's permission mode as Claude Code's common hook input says (`default`, `bypassPermissions`, …), or null. */
  permission_mode: string | null;
  /** The subagent that asks, as Claude Code's hook input names it; absent for the session itself. */
  agent_id?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The event from a hook's stdin JSON (or the route's body), or null when it is not one. */
export function readInboxPermissionEvent(value: unknown): InboxPermissionEvent | null {
  if (!isRecord(value)) return null;
  const { session_id, tool_name, tool_input, cwd, permission_suggestions, permission_mode, agent_id } = value;
  if (typeof session_id !== "string" || session_id === "" || typeof tool_name !== "string" || tool_name === "") return null;
  return {
    session_id,
    tool_name,
    tool_input: isRecord(tool_input) ? tool_input : {},
    cwd: typeof cwd === "string" && cwd !== "" ? cwd : null,
    permission_suggestions: Array.isArray(permission_suggestions) ? permission_suggestions.filter(isRecord) : [],
    permission_mode: typeof permission_mode === "string" && permission_mode !== "" ? permission_mode : null,
    ...(typeof agent_id === "string" && agent_id !== "" ? { agent_id } : {}),
  };
}

/**
 * Tools the hook never answers: ExitPlanMode stays with plan review, and
 * AskUserQuestion with Claude Code's own dialog (an Allow there would carry no
 * answers). The hook says nothing for them.
 */
export const isPassThroughTool = (event: { tool_name: string }): boolean => event.tool_name === "ExitPlanMode" || event.tool_name === "AskUserQuestion";

/** The longest command, path or input the card shows. A longer one is never asked here: the person could not read all of it. */
export const INBOX_PERMISSION_DETAIL_MAX = 8_000;

/** The longest "for this session" label. A longer one is not offered: every rule it grants must be readable. */
export const INBOX_PERMISSION_LABEL_MAX = 200;

/**
 * Bidi controls and invisible characters (a reversed or hidden part of a command, as in Trojan Source):
 * the soft hyphen, the combining grapheme joiner, the Hangul fillers, the Mongolian vowel separator,
 * zero-width and bidi marks, the word joiner and invisible operators, the variation selectors, the BOM,
 * and the tag block (text a reader never sees).
 */
const INVISIBLE =
  "\\u00AD\\u034F\\u061C\\u115F\\u1160\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\u3164\\uFE00-\\uFE0F\\uFEFF\\uFFA0\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}";
/** Controls a multi-line block may not show as they are: every C0 but a tab and a line feed, C1, and the Unicode line and paragraph separators. */
const BLOCK_CONTROL = "\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u2028\\u2029";
/** Text that reads exactly as it is, on one line: no control (a tab or a line break neither), nothing invisible. */
const PLAIN = new RegExp(`^[^\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029${INVISIBLE}]*$`, "u");
const HIDDEN = new RegExp(`[${BLOCK_CONTROL}${INVISIBLE}]`, "gu");
const plain = (text: string) => PLAIN.test(text);

/**
 * Text as the person reads it: every control (a tab and a line feed excepted)
 * and every invisible character shown as `⟨U+202E⟩`, never hidden and never
 * acted on. Display only: the hook echoes the real input.
 */
const visible = (text: string) =>
  text.replace(/\r\n/g, "\n").replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);

/** A Bash rule's command, as the person reads it: `bun run:*` → `bun run`. */
const ruleCommand = (content: string) => content.replace(/(?::\*|\s\*)$/, "").trim();

/** Inline code that survives backticks in the text. */
function code(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

/**
 * A label's text and inline code, read the way Markdown reads it: a run of N
 * backticks opens a span that only a run of exactly N closes, and a span that
 * starts and ends with a space (the padding `code` adds) loses one of each. A
 * run with no matching close is plain text. So ``echo `id` `` reads back as the
 * code "echo `id`", never as "echo id".
 */
export function inboxPermissionCodeSpans(text: string): { text: string; code: boolean }[] {
  const out: { text: string; code: boolean }[] = [];
  const push = (part: string, isCode: boolean) => {
    if (!part) return;
    const last = out.at(-1);
    if (last && !last.code && !isCode) last.text += part;
    else out.push({ text: part, code: isCode });
  };
  let i = 0;
  let plainFrom = 0;
  while (i < text.length) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let n = 0;
    while (text[i + n] === "`") n++;
    let j = i + n;
    let close = -1;
    while (j < text.length) {
      if (text[j] !== "`") {
        j++;
        continue;
      }
      let m = 0;
      while (text[j + m] === "`") m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    push(text.slice(plainFrom, i), false);
    let inner = text.slice(i + n, close);
    if (inner.length > 1 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim() !== "") inner = inner.slice(1, -1);
    push(inner, true);
    i = close + n;
    plainFrom = i;
  }
  push(text.slice(plainFrom), false);
  return out;
}

/** One line, at most `max` characters, every control and invisible character shown. */
function oneLine(text: string, max = 80): string {
  const flat = visible(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** "a", "a and b", "a, b and c". */
const listed = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** One rule as the person reads it, in full; null when it cannot be shown exactly (a line break, a control, an invisible character). */
function ruleWords(rule: Record<string, unknown>, fallbackTool: string): string | null {
  const tool = typeof rule.toolName === "string" ? rule.toolName : fallbackTool;
  const content = typeof rule.ruleContent === "string" ? rule.ruleContent.trim() : "";
  if (!plain(tool) || !plain(content)) return null;
  if (!content) return tool === "Bash" ? "every command" : `every ${toolNoun(tool)}`;
  if (tool === "Bash") return code(ruleCommand(content));
  if (tool === "WebFetch" && content.startsWith("domain:")) return `pages on ${content.slice("domain:".length)}`;
  return `${toolNoun(tool)} ${code(content)}`;
}

/**
 * The "for this session" choice Claude Code itself suggests (`permission_suggestions`,
 * the dialog's "Yes, and don't ask again"), in words, and the update to send back
 * with destination `session` (never the person's settings files). A rule first,
 * then accepting edits, then a folder. The label names EVERY rule or folder the
 * update grants, in full: one it cannot show exactly, or a label longer than
 * `INBOX_PERMISSION_LABEL_MAX`, offers no session choice. Null when nothing fits:
 * the card offers Allow once and Deny only. Never a mode that skips every prompt.
 */
export function inboxPermissionSessionChoice(
  event: InboxPermissionEvent,
  shownPath: (path: string) => string = (path) => path,
): { label: string; update: Record<string, unknown> } | null {
  const session = (s: Record<string, unknown>) => ({ ...s, destination: "session" });
  const offer = (granted: (string | null)[], suggestion: Record<string, unknown>) => {
    if (granted.length === 0 || granted.some((g) => g === null)) return null;
    const label = `Allow ${listed(granted as string[])} for this session`;
    return label.length > INBOX_PERMISSION_LABEL_MAX ? null : { label, update: session(suggestion) };
  };
  const rules = event.permission_suggestions.find(
    (s) => s.type === "addRules" && (s.behavior === undefined || s.behavior === "allow") && Array.isArray(s.rules) && s.rules.some(isRecord),
  );
  if (rules) return offer((rules.rules as unknown[]).filter(isRecord).map((rule) => ruleWords(rule, event.tool_name)), rules);
  const edits = event.permission_suggestions.find((s) => s.type === "setMode" && s.mode === "acceptEdits");
  if (edits) return { label: "Allow file edits for this session", update: session(edits) };
  const folders = event.permission_suggestions.find((s) => s.type === "addDirectories" && Array.isArray(s.directories) && s.directories.some((d) => typeof d === "string"));
  if (folders) {
    const dirs = (folders.directories as unknown[]).filter((d): d is string => typeof d === "string");
    return offer(dirs.map((dir) => (plain(dir) ? `work in ${code(shownPath(dir))}` : null)), folders);
  }
  return null;
}

/** A tool's name as a noun in a sentence ("a file edit"); MCP tools by their own name. */
function toolNoun(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return oneLine(`${mcp[2]} (${mcp[1]})`);
  return { Edit: "file edit", MultiEdit: "file edit", Write: "file write", Read: "file read", WebFetch: "web page", WebSearch: "web search", NotebookEdit: "notebook edit" }[tool] ?? oneLine(tool);
}

/** What the card shows over the question: a command or the input in a fenced block, or a path, a link or a query on one line. */
type Detail = { text: string; on: "block" | "line" };

/** What the agent wants, as the card's prompt, and the detail to show over it (taken from the tool's input). */
function asked(event: InboxPermissionEvent, agent: string, shownPath: (path: string) => string, overwrite?: boolean): { prompt: string; detail: Detail | null } {
  const input = event.tool_input;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : null);
  const json: Detail | null = Object.keys(input).length > 0 ? { text: JSON.stringify(input, null, 2), on: "block" } : null;
  const line = (value: string | null): Detail | null => (value === null ? json : { text: value, on: "line" });
  const path = text("file_path") ?? text("notebook_path") ?? text("path");
  const file = line(path === null ? null : shownPath(path));
  switch (event.tool_name) {
    case "Bash": {
      const command = text("command");
      return { prompt: `${agent} wants to run a command`, detail: command === null ? json : { text: command, on: "block" } };
    }
    case "Edit":
    case "MultiEdit":
      return { prompt: `${agent} wants to edit a file`, detail: file };
    case "Write":
      return { prompt: `${agent} wants to ${overwrite === true ? "overwrite" : overwrite === false ? "create" : "write"} a file`, detail: file };
    case "NotebookEdit":
      return { prompt: `${agent} wants to edit a notebook`, detail: file };
    case "Read":
      return { prompt: `${agent} wants to read a file`, detail: file };
    case "WebFetch":
      return { prompt: `${agent} wants to open a web page`, detail: line(text("url")) };
    case "WebSearch":
      return { prompt: `${agent} wants to search the web`, detail: line(text("query")) };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(event.tool_name);
  if (mcp) return { prompt: `${agent} wants to use ${code(oneLine(mcp[2]!))} from ${oneLine(mcp[1]!)}`, detail: json };
  return { prompt: `${agent} wants to use ${code(oneLine(event.tool_name))}`, detail: json };
}

/** A fenced block for the body: longer than any run of 3+ backticks in the text, a line starting `:::` broken with a zero-width space, every control or invisible character shown. */
function fenced(text: string, info = ""): string {
  const shown = visible(text).replace(/^(\s*):::/gm, "$1:​::");
  const fence = "`".repeat(Math.max(2, ...(shown.match(/`{3,}/g) ?? []).map((run) => run.length)) + 1);
  return `${fence}${info}\n${shown}\n${fence}`;
}

/**
 * The detail as Markdown over the card, or null when it cannot be shown in
 * full and exactly: longer than `INBOX_PERMISSION_DETAIL_MAX`, or a path, link
 * or query holding a line break, a control or an invisible character (a line
 * break could open a `:::question` of its own over the real choices). A block
 * is fenced (`fenced`).
 */
function shownDetail(detail: Detail): string | null {
  if (detail.text.length > INBOX_PERMISSION_DETAIL_MAX) return null;
  if (detail.on === "line") return plain(detail.text) ? code(detail.text) : null;
  return fenced(detail.text);
}

/** The longest file content or change a card shows. A longer one is never asked here: the person could not read all of what they allow. */
export const INBOX_PERMISSION_PREVIEW_MAX = 50_000;

/**
 * What Claude Code's own dialog shows besides the detail. A Write's content: `new` (the file does not
 * exist), `overwrite` (it does), `write` (not known). An Edit's change as `-` and `+` lines: `diff`, or
 * `diff-all` when it replaces every occurrence; a MultiEdit's edits in one `diff`, each after a line
 * `@@ Edit 2 of 3` (`, every occurrence` when it replaces all). A notebook cell's new source: `cell`.
 */
export interface InboxPermissionPreview {
  kind: "new" | "overwrite" | "write" | "diff" | "diff-all" | "cell";
  text: string;
}

/** The fence info words a preview is written with (and the leftover input's, `input`). */
const PREVIEW_KINDS = ["new", "overwrite", "write", "diff", "diff-all", "cell"] as const;
const OPEN_FENCE = new RegExp(`^(\`{3,})(${[...PREVIEW_KINDS, "input"].join("|")})?$`);

/** The line a Bash call that asks to run outside the sandbox carries over the card (`dangerouslyDisableSandbox: true`). */
export const INBOX_PERMISSION_UNSANDBOXED = "Runs outside the sandbox.";

/** A preview and the input keys it shows. */
function previewOf(event: InboxPermissionEvent, overwrite?: boolean): { preview: InboxPermissionPreview; keys: string[] } | null {
  const input = event.tool_input;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : null);
  const sign = (mark: string, body: string) => body.split("\n").map((line) => `${mark}${line}`);
  if (event.tool_name === "Write" && text("content") !== null) {
    const kind = overwrite === true ? "overwrite" : overwrite === false ? "new" : "write";
    return { preview: { kind, text: text("content")!.replace(/\n$/, "") }, keys: ["content"] };
  }
  if (event.tool_name === "Edit" && text("old_string") !== null && text("new_string") !== null && (input.replace_all === undefined || typeof input.replace_all === "boolean")) {
    const lines = [...sign("-", text("old_string")!), ...sign("+", text("new_string")!)];
    return { preview: { kind: input.replace_all === true ? "diff-all" : "diff", text: lines.join("\n") }, keys: ["old_string", "new_string", "replace_all"] };
  }
  if (event.tool_name === "MultiEdit" && Array.isArray(input.edits) && input.edits.length > 0) {
    const edits = input.edits as unknown[];
    const lines: string[] = [];
    for (const [i, edit] of edits.entries()) {
      // An edit the card cannot draw exactly leaves every edit to the leftover input below.
      if (!isRecord(edit) || typeof edit.old_string !== "string" || typeof edit.new_string !== "string") return null;
      if (Object.keys(edit).some((k) => k !== "old_string" && k !== "new_string" && k !== "replace_all")) return null;
      if (edit.replace_all !== undefined && typeof edit.replace_all !== "boolean") return null;
      lines.push(`@@ Edit ${i + 1} of ${edits.length}${edit.replace_all === true ? ", every occurrence" : ""}`);
      lines.push(...sign("-", edit.old_string), ...sign("+", edit.new_string));
    }
    return { preview: { kind: "diff", text: lines.join("\n") }, keys: ["edits"] };
  }
  if (event.tool_name === "NotebookEdit" && text("new_source") !== null) return { preview: { kind: "cell", text: text("new_source")!.replace(/\n$/, "") }, keys: ["new_source"] };
  return null;
}

/** The input keys each tool's card draws (as its detail, preview, purpose or sandbox line), or that change nothing it allows. */
const DRAWN_KEYS: Record<string, string[]> = {
  Bash: ["command", "description", "timeout", "run_in_background", "dangerouslyDisableSandbox"],
  Write: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Read: ["file_path", "offset", "limit"],
  WebFetch: ["url", "prompt"],
  WebSearch: ["query"],
};

/**
 * Whether the card draws a tool of this name in its own way (a command, a file, a page, an MCP tool's server, or a tool
 * the hook never answers). A name built from an agent's free text (a title) must never be one of these.
 */
export function inboxPermissionDrawsAsBuiltIn(name: string): boolean {
  return Object.hasOwn(DRAWN_KEYS, name) || isPassThroughTool({ tool_name: name }) || /^mcp__(.+?)__(.+)$/.test(name);
}

/** The longest folder the card's "in" line shows; a longer one is cut. */
const FOLDER_LINE_MAX = 200;

/** Whether the card's "in" line shows this folder exactly as written: not cut, no space or invisible character changed. */
export function inboxPermissionFolderShownWhole(folder: string): boolean {
  return oneLine(folder, FOLDER_LINE_MAX) === folder;
}

/**
 * The rest of the input, when the card draws a tool's input in parts: every key it does not draw
 * (a MultiEdit edit it cannot show as a change, a notebook cell's id and mode, a WebSearch's domain
 * lists, anything a newer Claude Code adds), shown as JSON so nothing the person allows is hidden.
 */
function leftoverOf(event: InboxPermissionEvent, detail: Detail | null, previewKeys: string[]): string | null {
  const drawn = DRAWN_KEYS[event.tool_name];
  // A tool the card does not know, or one whose detail is the whole input already.
  if (!drawn || detail === null || (detail.on === "block" && event.tool_name !== "Bash")) return null;
  const input = event.tool_input;
  const left = Object.fromEntries(
    Object.entries(input).filter(([key, value]) => {
      if (key === "dangerouslyDisableSandbox") return typeof value !== "boolean";
      if (key === "description" || key === "prompt") return typeof value !== "string";
      return !drawn.includes(key) && !previewKeys.includes(key);
    }),
  );
  if (event.tool_name === "Bash" && typeof input.command !== "string") return null;
  return Object.keys(left).length > 0 ? JSON.stringify(left, null, 2) : null;
}

/** What Claude says the call is for (a Bash call's description, a fetch's prompt): one plain line, or null. */
function purposeOf(event: InboxPermissionEvent): string | null {
  const key = event.tool_name === "Bash" ? "description" : event.tool_name === "WebFetch" ? "prompt" : null;
  const value = key && typeof event.tool_input[key] === "string" ? (event.tool_input[key] as string).trim() : "";
  // Commentary, not the request: one that cannot be shown exactly on one line is left out.
  return value && plain(value) ? oneLine(value, 300) : null;
}

/**
 * Whether a launched session starts with full permissions (`--permission-mode
 * bypassPermissions`, Claude's skip-permissions env, and no permission hook: it
 * asks nothing, like the person's own bypass terminal); otherwise it starts in
 * the person's own default mode (`own_mode`) or auto mode. The one source is the
 * launch record, fixed when the launch is made (`launchStartOf` in
 * packages/server/inbox-launch-env.ts): every start and Try again reads it, never
 * the live switch or shell. Full permissions needs the person's own recorded
 * bypass consent; with it (`bypass_available`) a launch also starts with
 * `--allow-dangerously-skip-permissions`, so a launch that is not full offers
 * Full permissions on its card and its hook honours it
 * (`INBOX_LAUNCH_FULL_PERMISSIONS_ENV` in its settings file).
 */
export const inboxLaunchFullPermissions = (launch: { full_permissions?: true }): boolean => launch.full_permissions === true;

/** In a launch's settings file `env` when it started with bypass mode allowed (`bypass_available`): the hook honours "Full permissions" only then. */
export const INBOX_LAUNCH_FULL_PERMISSIONS_ENV = "PLANNOTATOR_LAUNCH_FULL_PERMISSIONS";

/** The answer that also switches the session's mode (Claude Code's `setMode`, destination `session`). */
export const INBOX_PERMISSION_AUTO = "Allow and switch to Auto mode";
export const INBOX_PERMISSION_FULL = "Allow and switch to Full permissions";
/** Hand the prompt to the host's own dialog (the hook says nothing): for a prompt the host takes only a deny for from here. */
export const INBOX_PERMISSION_TERMINAL = "Approve in Terminal";

/** A terminal handoff releases the hook without sending an approval. */
export const inboxPermissionHandoffWords = (who: string, rex: boolean) =>
  `${who} continued in ${rex ? "Rex" : "Terminal"}`;

export interface InboxPermissionOptions {
  /** A path as the person reads it (`~/…`). */
  shownPath?: (path: string) => string;
  /** The session can switch to Full permissions (it started with them allowed: `bypass_available`). */
  fullPermissions?: boolean;
  /** The session already runs in Full permissions (a launch made full): no mode switch is offered. */
  full?: boolean;
  /** False for a host with no session modes to switch to (Codex): no Auto mode or Full permissions choice; such a pick from an older card reads as Allow once. */
  modes?: boolean;
  /** False when the host takes only a deny from here (its own dialog keeps the approval): Deny, or hand it to Terminal. */
  allowHere?: boolean;
  onceOnly?: boolean;
  /** The host can take the prompt in its own dialog: Approve in Terminal is offered too (an allow from here may not count). */
  terminal?: boolean;
  /** One plain line from the host the card shows by the answers (why it is approved only in Terminal), or null. */
  note?: string | null;
  /** One plain line from the host the record shows after Approve in Terminal (how long its dialog waits), or null. */
  handoff?: string | null;
  /** A Write's file exists (true), does not (false), or is not known (undefined): "overwrite", "create" or "write". */
  overwrite?: boolean;
  /** The file the tool writes is a symbolic link: where it points, as the person reads it ("Links to …" under the path; one line, so it reads back the same). */
  linksTo?: string;
  /** False when the host cannot say where the call runs (Oh My Pi's bash takes its own `cwd`): no "in" line, never a wrong folder. */
  folderLine?: boolean;
  /** "Always allow … in <repo>": the person's own rule for this command's scope (inbox-permission-scope.ts); offered after Allow once, answered as once. */
  always?: string;
}

/** The line under a file's path when the path is a symbolic link. */
const LINKS_TO = "Links to ";
/** The host's note line (`InboxPermissionOptions.note`). */
const NOTE = "Note: ";
/** The host's line for after Approve in Terminal (`InboxPermissionOptions.handoff`). */
const HANDOFF = "Then: ";

/** The file tools whose path can be a symbolic link the write goes through. */
const WRITES_A_FILE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

export interface InboxPermissionQuestion {
  /** The message body: the detail, the preview, the purpose and the folder, then one `:::question` block holding only the prompt and the choices. */
  body: string;
  /** The question's prompt, as the store must read it back. */
  prompt: string;
  /** The choices in order (`inboxPermissionChoices`). */
  choices: string[];
  /** False when the detail or the preview cannot be shown in full and exactly: never asked here (Claude Code's own dialog decides). */
  askable: boolean;
}

/**
 * The question for one permission prompt: what the agent wants, where, and
 * its choices. The window draws it as the permission card
 * (`readInboxPermissionBody` reads the body back).
 */
export function inboxPermissionQuestion(event: InboxPermissionEvent, options: { agent: string; folder: string } & InboxPermissionOptions): InboxPermissionQuestion {
  const shownPath = options.shownPath ?? ((path: string) => path);
  const overwrite = event.tool_name === "Write" ? options.overwrite : undefined;
  const { prompt, detail } = asked(event, options.agent, shownPath, overwrite);
  const shown = detail === null ? null : shownDetail(detail);
  const drawn = previewOf(event, overwrite);
  const preview = drawn?.preview ?? null;
  const leftover = leftoverOf(event, detail, drawn?.keys ?? []);
  const purpose = purposeOf(event);
  const unsandboxed = event.tool_name === "Bash" && event.tool_input.dangerouslyDisableSandbox === true;
  const linksTo = WRITES_A_FILE.has(event.tool_name) && options.linksTo ? options.linksTo : null;
  const choices = inboxPermissionChoices(event, options);
  // Everything taken from the tool's input goes OVER the block, never in it: inside, a line that reads
  // as a list item (`- Deny`, a commit message's bullets, `- [ ] x`) would become a choice.
  // The block holds only the prompt and the choices, written as checkboxes.
  const lines: string[] = [];
  if (unsandboxed) lines.push(INBOX_PERMISSION_UNSANDBOXED, "");
  if (shown) lines.push(shown, "");
  if (linksTo) lines.push(`${LINKS_TO}${code(oneLine(linksTo, 1_000))}`, "");
  if (preview) lines.push(fenced(preview.text, preview.kind), "");
  if (leftover) lines.push(fenced(leftover, "input"), "");
  if (purpose) lines.push(`Purpose: ${purpose}`, "");
  if (options.note) lines.push(`${NOTE}${oneLine(options.note, 300)}`, "");
  if (options.handoff) lines.push(`${HANDOFF}${oneLine(options.handoff, 300)}`, "");
  if (options.folderLine !== false) lines.push(`in ${code(oneLine(options.folder, FOLDER_LINE_MAX))}`, "");
  lines.push(":::question", prompt, "");
  for (const choice of choices) lines.push(`- [ ] ${choice}`);
  lines.push(":::");
  const askable =
    (detail === null || shown !== null) &&
    (preview === null || preview.text.length <= INBOX_PERMISSION_PREVIEW_MAX) &&
    (leftover === null || leftover.length <= INBOX_PERMISSION_DETAIL_MAX);
  return { body: lines.join("\n"), prompt, choices, askable };
}

/**
 * The choices a prompt's question must have, in order: Allow once, the
 * session choice when there is one, Deny, then the mode switches (Auto mode
 * always, Full permissions only when the session can switch to it), then
 * Approve in Terminal when the host can take it in its own dialog
 * (`terminal`). Deny and Approve in Terminal alone when the host takes no
 * allow from here (`allowHere: false`). Allow once, Deny and Approve in
 * Terminal for the host's own safety check (`onceOnly`).
 */
export function inboxPermissionChoices(event: InboxPermissionEvent, options: InboxPermissionOptions = {}): string[] {
  if (options.allowHere === false) return [INBOX_PERMISSION_DENY, INBOX_PERMISSION_TERMINAL];
  if (options.onceOnly) return [INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY, ...(options.terminal ? [INBOX_PERMISSION_TERMINAL] : [])];
  const session = inboxPermissionSessionChoice(event, options.shownPath);
  return [
    INBOX_PERMISSION_ALLOW_ONCE,
    ...(options.always ? [options.always] : []),
    ...(session ? [session.label] : []),
    INBOX_PERMISSION_DENY,
    ...(options.full || options.modes === false ? [] : [INBOX_PERMISSION_AUTO, ...(options.fullPermissions ? [INBOX_PERMISSION_FULL] : [])]),
    ...(options.terminal ? [INBOX_PERMISSION_TERMINAL] : []),
  ];
}

/** A permission question's body read back for the card: exactly what `inboxPermissionQuestion` wrote over the block. */
export interface InboxPermissionBody {
  /** The command or the input (a block), or the path, link or query (a line), as shown. */
  detail: { text: string; on: "block" | "line" } | null;
  preview: InboxPermissionPreview | null;
  /** The input's keys the card does not draw in parts, as JSON, or null. */
  leftover: string | null;
  purpose: string | null;
  folder: string | null;
  /** A Bash call that asks to run outside the sandbox. */
  unsandboxed: boolean;
  /** Where the file's path points, when it is a symbolic link. */
  linksTo: string | null;
  /** The host's note (why it is approved only in Terminal), or null. */
  note: string | null;
  /** The host's line for after Approve in Terminal, or null. */
  handoff: string | null;
}

/** Inline code back to its text (`code`). */
function uncode(text: string): string | null {
  const m = /^(`+)(.*)\1$/.exec(text);
  if (!m) return null;
  return m[1]!.length > 1 && m[2]!.startsWith(" ") && m[2]!.endsWith(" ") ? m[2]!.slice(1, -1) : m[2]!;
}

/**
 * Reads a permission question's body the way `inboxPermissionQuestion` wrote
 * it, line by line, up to its own `:::question` (a line of the input that
 * starts `:::` was broken, so the first one at a line's start is the block's).
 * A fence closes only on its own exact line (it is longer than any run of
 * backticks inside). Display only: the decision never comes from here.
 */
export function readInboxPermissionBody(body: string): InboxPermissionBody {
  const lines = body.split("\n");
  const end = lines.indexOf(":::question");
  const head = end < 0 ? lines : lines.slice(0, end);
  const out: InboxPermissionBody = { detail: null, preview: null, leftover: null, purpose: null, folder: null, unsandboxed: false, linksTo: null, note: null, handoff: null };
  for (let i = 0; i < head.length; i++) {
    const line = head[i]!;
    const open = OPEN_FENCE.exec(line);
    if (open) {
      const close = head.indexOf(open[1]!, i + 1);
      if (close < 0) break;
      const text = head.slice(i + 1, close).join("\n").replace(/^(\s*):​::/gm, "$1:::");
      if (open[2] === "input") out.leftover = text;
      else if (open[2]) out.preview = { kind: open[2] as InboxPermissionPreview["kind"], text };
      else out.detail = { text, on: "block" };
      i = close;
    } else if (line === INBOX_PERMISSION_UNSANDBOXED) out.unsandboxed = true;
    else if (line.startsWith("in `")) out.folder = uncode(line.slice(3));
    else if (line.startsWith(`${LINKS_TO}\``)) out.linksTo = uncode(line.slice(LINKS_TO.length));
    else if (line.startsWith("Purpose: ")) out.purpose = line.slice("Purpose: ".length);
    else if (line.startsWith(NOTE)) out.note = line.slice(NOTE.length);
    else if (line.startsWith(HANDOFF)) out.handoff = line.slice(HANDOFF.length);
    else if (line.startsWith("`")) {
      const text = uncode(line);
      if (text !== null) out.detail = { text, on: "line" };
    }
  }
  return out;
}

/**
 * A command's visible clues, across the entire script, including nested shells and heredocs.
 * These are reading aids, never a decision or a claim that an unmarked script is safe.
 * Keep them separate from the agent's own words so a long purpose cannot push them out of view.
 */
export function inboxPermissionCommandSummary(body: InboxPermissionBody) {
  const command = body.detail?.text ?? "";
  const purpose = body.purpose && cutText(body.purpose, 80);
  const effects: string[] = [];
  // Join continuations and argv lists (e.g. subprocess.run(["git", "push"])) in embedded scripts.
  const operands: string[] = [];
  const script = commandClues(command, operands).replace(/["'],\s*["']/g, " ");
  // A single matching part cannot account for the other commands in a pipeline or script.
  // Folder, sandbox and hidden-character hints alone don't describe what a command does.
  let deletes = false;
  let sends = false;
  let pushes = false;
  let partial = /\$\(|`|[<>]\(/.test(script);
  for (const part of script.split("\n")) {
    if (!part.trim()) continue;
    // A quoted program in another language or several delegated commands can
    // contain more actions than the hints recognize. Don't claim full coverage.
    if (/(?:^|\s)-[ce]\s+['"][^\n]*;|\s-exec(?:dir)?\s.*\s-exec(?:dir)?\s/.test(part)) partial = true;
    const action = commandActions(part);
    deletes ||= action.deletes;
    sends ||= action.sends;
    pushes ||= action.pushes;
    if (!action.deletes && !action.sends && !action.pushes) partial = true;
  }
  if (deletes) effects.push("Deletes files");
  if (sends) effects.push("Sends data");
  if (pushes) effects.push("Pushes changes");
  if (outsideFolder([script, ...operands].join("\n"), body.folder)) effects.push("Outside project");
  if (body.unsandboxed) effects.push("Outside sandbox");
  if (/⟨U\+[0-9A-F]{4,6}⟩/.test(command)) effects.push("Hidden characters");
  const uncertainty = !effects.length ? "Effects unknown" : partial ? "more unknown" : "";
  const effectLine = [...effects, uncertainty].filter(Boolean).join(" · ");
  return { ...inboxCommandPreview(command), purpose, effects, uncertainty, effectLine };
}

function commandActions(script: string) {
  const deletes =
    /\b(?:rm|rmdir|unlink|shred|trash|Remove-Item|del|erase)\s|(?:^|\s)-delete\b/i.test(script) ||
    /\b(?:rmSync|rmdirSync|unlinkSync|remove|unlink|rm|rmtree)\s*\(/i.test(script) ||
    /\bgit\s+(?:clean\b|reset\s+--hard\b)/i.test(script);
  const sends =
    /\b(?:curl|wget|scp|sftp|rsync|ssh|nc|ncat|mailx?|sendmail|Invoke-WebRequest|Invoke-RestMethod)\s/i.test(script) ||
    /\b(?:fetch|send|sendmail|post|put|upload|request|urlopen)\s*\(/i.test(script) ||
    /\b(?:gh\s+(?:api|(?:pr|issue)\s+(?:create|edit|comment))|(?:npm|pnpm|bun)\s+publish|aws\s+s3\s+(?:cp|sync))\b/i.test(script);
  const pushes = /\b(?:git|docker|podman|boat)\b[^\n;&|]*?\spush\b/i.test(script);
  return { deletes, sends, pushes };
}

/** Only look for clues where the words can have that effect. A tool's path isn't
 * a file operand, and printed text and search patterns aren't instructions.
 * Keep unknown arguments intact: interpreters take scripts as arguments.
 * This only narrows the display hints, it doesn't parse or evaluate the shell. */
function commandClues(command: string, operands: string[]): string {
  const script = command.replace(/\\\n/g, "");
  let role: "program" | "search" | "data" | "git" | "shell" | "script" | "args" | "other" = "program";
  let pattern = false;
  // Keep quotes together, including embedded spaces and command separators.
  const words = /#[^\n]*|[;&|\n<>]|(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s;&|<>'"\\])+/g;
  return script.replace(words, (word, offset: number) => {
    if (word.startsWith("#")) return "";
    if (/^[;&|\n]$/.test(word)) {
      role = "program";
      return "\n"; // A command boundary outside quotes.
    } else if (word === ">" || word === "<") {
      role = "other"; // Even after echo, the redirection target is a path.
    } else if (role === "program") {
      if (/^\w+=/.test(word)) return word;
      const executable = word.replace(/^(['"])([^'"]+)\1$/, "$2");
      const program = executable.replace(/^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?s?bin\/([^/]+)$/, "$1");
      role = "other";
      if (/^(?:[ef]?grep|rg)$/.test(program)) {
        role = "search";
        pattern = true;
      } else if (/^(?:sh|bash|dash|zsh|ksh)$/.test(program)) role = "shell";
      else if (program === "git") role = "git";
      // Printed text fed into another program can itself be a script.
      else if ((program === "echo" || program === "printf") && !/^[^;&|\n]*\|/.test(script.slice(offset))) role = "data";
      return program;
    } else {
      const literal = word.startsWith("'") || !/\$\(|`/.test(word);
      if (role === "shell") {
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word)) role = "script";
        else if (!word.startsWith("-") || word === "--") role = "other";
      } else if (role === "script") {
        // In sh -c only this word is shell code. Its separators belong to the
        // nested shell, while the following words supply $0, $1, …
        role = "args";
        if (/^'[^']*'$/.test(word)) return commandClues(word.slice(1, -1), operands);
        if (/^"(?:[^"\\]|\\.)*"$/.test(word)) return commandClues(word.slice(1, -1).replace(/\\(["\\$`])/g, "$1"), operands);
      } else if (role === "data" || role === "args") {
        if (literal) {
          if (role === "args") operands.push(word);
          return "";
        }
        role = "other"; // The following words can be inside a substitution.
      } else if (role === "search") {
        if (word === "-e") pattern = true;
        if (word === "-f" || word.startsWith("--file")) pattern = false;
        if (word.startsWith("--regexp=") || (pattern && !word.startsWith("-"))) {
          pattern = false;
          if (literal) return "";
        }
      } else if (role === "git" && word.startsWith("--grep=") && literal) return "";
    }
    return word;
  });
}

/** Use the same folder spelling the card has, including older cards with a shortened home directory.
 * Look for parent paths and explicit paths outside it. URLs are not filesystem paths. */
function outsideFolder(script: string, folder: string | null): boolean {
  const root = folder?.replaceAll("\\", "/").replace(/\/$/, "");
  const paths = script
    .replace(/(?:[a-z]:|\.\.|~|\$HOME)\\[^\s"']*/gi, (path) => path.replaceAll("\\", "/"))
    .replace(/\$(?:HOME\b|\{HOME\})/g, "~");
  if (/\$(?:\{?TMPDIR\b|\{?TEMP\b)|%USERPROFILE%/i.test(paths)) return true;
  if (/(?:^|[\s"'=/<>;(])\.\.(?=[\s"'/;)]|$)/.test(paths)) return true;
  for (const match of paths.matchAll(/(?:^|[\s"'=<>;(,|&])((?:~|[a-z]:)?\/[^\s"'<>;),|&]*)/gi)) {
    const path = match[1]!;
    if (path === "//" || path === "/dev/null" || path === "/dev/stdout" || path === "/dev/stderr") continue;
    if (root != null && (path === root || path.startsWith(`${root}/`))) continue;
    return true;
  }
  return false;
}

/** The first command line is always the first thing shown, even in a narrow list. */
export function inboxPermissionCommandPreview(body: string, prompt: string): { text: string; start: string } | null {
  if (!prompt.endsWith(" wants to run a command")) return null;
  const read = readInboxPermissionBody(body);
  if (read.detail?.on !== "block") return null;
  const { start, summary, effectLine } = inboxPermissionCommandSummary(read);
  const text = [summary, read.folder, effectLine].filter(Boolean).join(" · ");
  return { text, start };
}

export function inboxPermissionCommandLine(body: string, prompt: string): string | null {
  return inboxPermissionCommandPreview(body, prompt)?.text ?? null;
}

/** Claude Code's PermissionRequest decision (`hookSpecificOutput.decision`). */
export type InboxPermissionDecision =
  | { behavior: "allow"; updatedPermissions?: Record<string, unknown>[] }
  | { behavior: "deny"; message: string };

/** What the agent is told on a Deny: never to retry, and to go on; the person's reason when they gave one. */
export function inboxPermissionDenyMessage(reason: string | null): string {
  const why = reason?.trim();
  return `The person denied this in the Plannotator Inbox. Do not retry it; go on with the next step without it.${why ? ` Their reason: ${why}` : ""}`;
}

/**
 * What the person chose, as the Inbox hands it to the hook: never a decision's JSON. `auto` and `full` allow and
 * switch the session's mode; `terminal` hands the prompt to the host's own dialog (the hook says nothing).
 */
export type InboxPermissionChoice = "once" | "session" | "deny" | "auto" | "full" | "terminal";
export interface InboxPermissionAnswer {
  choice: InboxPermissionChoice;
  /** The reason the person gave with a Deny, or null. */
  reason: string | null;
}

/** The longest reason passed on to the agent. */
export const INBOX_PERMISSION_REASON_MAX = 2_000;

/**
 * The person's answer as one of the choices. The pick is matched by its
 * exact label against the labels this prompt's event makes, never by
 * position: "Allow once", the session label rebuilt from the event, the mode
 * switches (Full permissions only when the session can switch to it; else,
 * a card from before that still shows it, Allow once: the person allowed), and
 * anything else (a Skip, free text with no pick, an unknown label) is a Deny.
 * The free text (or a note) is the reason. Where the host takes no allow from
 * here (`allowHere: false`), Approve in Terminal, and any allow from a card
 * from before, hands it to Terminal.
 */
export function inboxPermissionAnswer(answer: QuestionAnswer | null, event: InboxPermissionEvent, options: InboxPermissionOptions = {}): InboxPermissionAnswer {
  const reason = [answer?.other, answer?.note].map((t) => t?.trim()).filter(Boolean).join(" ").slice(0, INBOX_PERMISSION_REASON_MAX) || null;
  const picked = answer && !answer.skipped && answer.selected.length === 1 ? answer.selected[0] : undefined;
  if (options.allowHere === false) {
    const allows = [INBOX_PERMISSION_TERMINAL, INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_AUTO, INBOX_PERMISSION_FULL, inboxPermissionSessionChoice(event, options.shownPath)?.label];
    return picked !== undefined && allows.includes(picked) ? { choice: "terminal", reason: null } : { choice: "deny", reason };
  }
  if (picked === INBOX_PERMISSION_TERMINAL && options.terminal) return { choice: "terminal", reason: null };
  if (options.onceOnly) return picked === INBOX_PERMISSION_ALLOW_ONCE ? { choice: "once", reason: null } : { choice: "deny", reason };
  if (picked === INBOX_PERMISSION_ALLOW_ONCE || (options.always !== undefined && picked === options.always)) return { choice: "once", reason: null };
  if (picked === INBOX_PERMISSION_AUTO) return { choice: options.full || options.modes === false ? "once" : "auto", reason: null };
  if (picked === INBOX_PERMISSION_FULL) return { choice: options.fullPermissions && options.modes !== false ? "full" : "once", reason: null };
  const session = inboxPermissionSessionChoice(event, options.shownPath);
  if (session && picked === session.label) return { choice: "session", reason: null };
  return { choice: "deny", reason };
}

/** Claude Code's `setMode` update, for this session only. */
const setMode = (mode: "auto" | "bypassPermissions") => ({ type: "setMode", mode, destination: "session" });

/**
 * The decision Claude Code reads, built by the hook from ITS OWN event: the
 * tool input unchanged, so no `updatedInput` (on Claude Code 2.1.332 an
 * allow that carries one is ignored where Claude's own check wants a person,
 * EnterWorktree into a worktree outside .claude/worktrees/ for one, and its
 * dialog waits in Terminal; the same allow without it counts); for "session"
 * the update Claude Code itself suggested (destination `session`); for "auto" Auto mode for this session; for "full"
 * Full permissions (`bypassPermissions`) for this session, only when the
 * hook's own launch allows them (`fullPermissions`). Null for "terminal" (the
 * person approves in Claude Code's own dialog) and when the answer cannot be
 * honoured (an unknown choice, "session" with no suggestion, "full" not
 * allowed): say nothing, and Claude Code's own dialog decides.
 */
export function inboxPermissionDecisionFor(
  event: InboxPermissionEvent,
  answer: { choice?: unknown; reason?: unknown },
  options: { fullPermissions?: boolean } = {},
): InboxPermissionDecision | null {
  if (answer.choice === "once") return { behavior: "allow" };
  if (answer.choice === "session") {
    const session = inboxPermissionSessionChoice(event);
    return session ? { behavior: "allow", updatedPermissions: [session.update] } : null;
  }
  if (answer.choice === "auto") return { behavior: "allow", updatedPermissions: [setMode("auto")] };
  if (answer.choice === "full") return options.fullPermissions ? { behavior: "allow", updatedPermissions: [setMode("bypassPermissions")] } : null;
  if (answer.choice === "deny") {
    const reason = typeof answer.reason === "string" ? answer.reason.slice(0, INBOX_PERMISSION_REASON_MAX) : null;
    return { behavior: "deny", message: inboxPermissionDenyMessage(reason) };
  }
  return null;
}

/** The hook's stdout for a decision. */
export function inboxPermissionHookOutput(decision: InboxPermissionDecision): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
}

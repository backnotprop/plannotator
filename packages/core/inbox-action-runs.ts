/**
 * Plannotator Inbox: the commands inside an action item (`:::action`), each a Run beside its Copy.
 *
 * Agents have long put the commands the person must run in an action item's why, one fenced code block each, so
 * each gets a copy button (INBOX_ACTION_GUIDE before 2026-12-08). Each such block that is a shell command gets the
 * Run card's own Run: the same route, the same checks, the same report back (inbox-run-routes.ts reads these with
 * the message's `:::run` blocks, `parseInboxMessageRuns`).
 *
 * A command, here: a ``` fenced block of the why tagged `bash`, `sh`, `shell` or `zsh`, or untagged (what the guide
 * told agents to write), and the item's one `Run:` line. Not another language (`json`, `ts`, `diff`, `console`…), not
 * a block with a prompt line (`$ npm login`), which shows a session (what runs must be the bytes shown, so the prompt
 * is never taken off: it stays copy-only), and not a command with a placeholder the person is meant to fill in first
 * (`<project-id>`, `YOUR_TOKEN`, `…`, `xxxx`, `you@example.com`): it stays copy-only too. A block is found with the
 * window's own reader (`parseMarkdownToBlocks`), so the block the window draws and the one that runs are the same
 * bytes. Run is offered, and the route runs it, only while the item is open (`inboxActionRunOpen`).
 *
 * Each has a run key (`r-` + hash8 of the item's key and the command; `-2`… for a repeat in one item), so the run
 * route, its journal and the phone read it as any run block. It runs in the project folder; it gets a saved secret
 * only when its command names it (`$NAME`), as a `:::run` does.
 *
 * Pure: no I/O. Never throws on any input.
 */

import { parseMarkdownToBlocks } from "./markdown-blocks";
import { parseInboxActionBlocks } from "./inbox-actions";
import { blockKeyHash8 } from "./question-block";
import { parseInboxRunBlocks, type ParsedInboxRun } from "./inbox-run-blocks";

/** The fence tags whose block is a shell command (an untagged fence counts too). */
export const INBOX_ACTION_RUN_LANGUAGES: ReadonlySet<string> = new Set(["bash", "sh", "shell", "zsh"]);

/** A line that starts with a shell prompt: the block shows a session (commands and what they print), not a command. */
const PROMPT_LINE_RE = /^[ \t]*[$%][ \t]/m;

/**
 * The marks of a placeholder the person must replace before the command can work: an angle-bracket word
 * (`<project-id>`, `<your token>`; not a redirect such as `< in.txt` or `<file.txt`), `YOUR_…`, an ellipsis (`…`, or
 * `...` standing alone: `main...HEAD` is a real range), a run of x's (`xxxx`, `ghp_XXXX`; a `mktemp` template is
 * real), and an example address (`you@example.com`).
 */
const PLACEHOLDER_RES: readonly RegExp[] = [
  /<[A-Za-z][A-Za-z0-9_-]*(?: [A-Za-z0-9_-]+)*>/,
  /\bYOUR_/,
  /…/,
  /(?:^|\s)\.\.\.(?=\s|$)/m,
  /[\w.+-]+@example\.(?:com|org|net)\b/i,
];
const XS_RE = /(?<![A-Za-z0-9])[xX]{3,}(?![A-Za-z0-9])/;

/** Whether a command carries a placeholder to fill in first: it is copied, never run as it stands. */
export function inboxCommandHasPlaceholder(command: string): boolean {
  if (PLACEHOLDER_RES.some((re) => re.test(command))) return true;
  return command.split("\n").some((line) => !/\bmktemp\b/.test(line) && XS_RE.test(line));
}

/** Whether a fenced block in an action item's why gets Run: a shell command, with no prompt line or placeholder, not empty. */
export function inboxActionCommandRunnable(language: string | null | undefined, command: string): boolean {
  const tag = (language ?? "").trim().toLowerCase();
  if (tag !== "" && !INBOX_ACTION_RUN_LANGUAGES.has(tag)) return false;
  return command.trim() !== "" && !PROMPT_LINE_RE.test(command) && !inboxCommandHasPlaceholder(command);
}

/**
 * Whether an action item's commands can run: it is still open (not done, can't-do, skipped, seen, closed by an
 * archive or replaced). The window draws Run only then; the route refuses a start otherwise. A Stop is never refused.
 */
export function inboxActionRunOpen(item: { state: string; action_result?: unknown }): boolean {
  return item.state !== "superseded" && item.state !== "closed" && !item.action_result;
}

/** One command of an action item, as the window draws it and the route runs it. */
export interface InboxActionCommand {
  key: string;
  command: string;
  /** 0-based line of the fence's opening in the why (as `parseMarkdownToBlocks` numbers it, 1-based, minus one), or null for the `Run:` line. */
  whyLine: number | null;
}

/** The run key of an action item's command: the item and the command, so a reworded item or command is a new run. */
const actionRunKey = (actionKey: string, command: string) => `r-${blockKeyHash8(`action-run\n${actionKey}\n${command}`)}`;

/**
 * An action item's commands, in order: each runnable fenced block of its why, then its one `Run:` line. Read from
 * the record the window has (`context` is the why) or from the body the server has (`parseInboxActionBlocks`).
 */
export function inboxActionCommands(item: { key: string; why: string | null | undefined; run: string | null | undefined }): InboxActionCommand[] {
  const out: InboxActionCommand[] = [];
  const seen = new Map<string, number>();
  const add = (command: string, whyLine: number | null) => {
    const base = actionRunKey(item.key, command);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    out.push({ key: count === 1 ? base : `${base}-${count}`, command, whyLine });
  };
  if (typeof item.why === "string" && item.why.includes("```")) {
    for (const block of parseMarkdownToBlocks(item.why, { frontmatter: false })) {
      if (block.type !== "code" || !inboxActionCommandRunnable(block.language, block.content)) continue;
      add(block.content, block.startLine - 1);
    }
  }
  if (typeof item.run === "string" && inboxActionCommandRunnable(null, item.run)) add(item.run, null);
  return out;
}

/** A command of an action item as a run block: its title is the item's task, and it names the item for the report. */
export interface ParsedInboxActionRun extends ParsedInboxRun {
  action: { key: string; position: number; prompt: string };
}

/** Every command of every action item of a message body, as run blocks (folder: the project's; no `Uses:`). */
export function parseInboxActionRuns(markdown: string): ParsedInboxActionRun[] {
  const out: ParsedInboxActionRun[] = [];
  for (const item of parseInboxActionBlocks(markdown)) {
    for (const command of inboxActionCommands({ key: item.key, why: item.why, run: item.action.run })) {
      out.push({
        key: command.key,
        title: item.prompt,
        why: null,
        folder: null,
        command: command.command,
        uses: [],
        uses_unusable: [],
        startLine: item.startLine,
        action: { key: item.key, position: item.position, prompt: item.prompt },
      });
    }
  }
  return out;
}

/** A message's runnable blocks: its `:::run` blocks, then its action items' commands. */
export function parseInboxMessageRuns(markdown: string): (ParsedInboxRun & { action?: ParsedInboxActionRun["action"] })[] {
  if (typeof markdown !== "string") return [];
  return [...parseInboxRunBlocks(markdown), ...parseInboxActionRuns(markdown)];
}

/**
 * Shared read-only command allowlist and ACP permission gate for Plannotator's
 * review agent (`packages/server/acp-review.ts`), Claude review jobs
 * (`packages/server/claude-review.ts`), and Antigravity Ask AI
 * (`packages/ai/providers/antigravity-acp.ts`).
 *
 * Node APIs only: vendored into the Pi build (`apps/pi-extension/vendor.sh`).
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";
import { realPathInside } from "./client";

/**
 * The Bash commands every Claude agent job (code review, Guided
 * Review and guide repair) may run without a prompt: exactly the read-only
 * commands the job prompts instruct (`packages/core/review-prompt.ts`, the
 * PR-mode messages in `agent-review-message.ts`, and the review/guide
 * system prompts), plus a few read-only lookups those prompts imply (history,
 * blame, file listings). One list for every builder so they cannot drift.
 *
 * Deliberately absent: `git -C` (it prefixes ANY git subcommand; workspace
 * reviews inline the combined diff instead), `git grep` / `git ls-remote`
 * (unused, and both take an option that runs another program), `gh api` /
 * `glab api` (unused, and they issue non-GET requests), open-ended
 * `git branch` / `git remote` (they create, rename and delete), and the
 * `gh`/`glab` list commands (the prompts forbid browsing issues).
 */
export const CLAUDE_JOB_ALLOWED_TOOLS: readonly string[] = [
  "Agent", "Read", "Glob", "Grep",
  // Git (read-only). `git ls-files` lists untracked files for since-base.
  "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)",
  "Bash(git blame:*)", "Bash(git merge-base:*)", "Bash(git rev-parse:*)",
  "Bash(git ls-files:*)", "Bash(git ls-tree:*)",
  "Bash(git branch)", "Bash(git branch --show-current)",
  "Bash(git remote)", "Bash(git remote -v)", "Bash(git remote get-url:*)",
  // JJ (read-only). `jj cat` is the pre-0.19 name of `jj file show`.
  "Bash(jj status:*)", "Bash(jj diff:*)", "Bash(jj log:*)", "Bash(jj show:*)",
  "Bash(jj file show:*)", "Bash(jj cat:*)", "Bash(jj bookmark list:*)",
  // PR/MR context in PR mode, and the issues a PR body links to.
  "Bash(gh pr view:*)", "Bash(gh pr diff:*)", "Bash(gh issue view:*)",
  "Bash(glab mr view:*)", "Bash(glab mr diff:*)", "Bash(glab issue view:*)",
  "Bash(wc:*)",
];

/**
 * Tools and command shapes every Claude agent job refuses. Deny rules win
 * over allow rules AND over Claude Code's built-in read-only command set, and
 * they match past a leading environment assignment, so these close options
 * that would turn an allowed read into a write or a program launch:
 * `--output` on git's diff family writes a file (the `--out*` pattern also
 * catches the harmless `--output-indicator-*` options; accepted); `git -c` / `--config-env`
 * and jj's `--config*` inject configuration (pagers, diff/merge tools);
 * jj's `--tool` runs an external diff program.
 *
 * Limitation, stated plainly: Claude Code matches rule TEXT, so these rules
 * cover the spellings a model normally writes, not every spelling a program
 * accepts (quoted option names, unusual abbreviations, a program reached by
 * absolute path). In a Claude job they narrow the model's reach; they are not
 * a containment boundary there. Claude Code's sandbox is that boundary where
 * it is enabled. Antigravity's review and Ask AI apply the same rules through
 * claudeJobAdmitsPlainCommand, which refuses every command whose text could
 * spell an option some other way (quotes, globs, escapes, variables), so for
 * those they are the gate on which commands may run.
 */
export const CLAUDE_JOB_DISALLOWED_TOOLS: readonly string[] = [
  "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch",
  "Bash(python:*)", "Bash(python3:*)", "Bash(node:*)", "Bash(npx:*)",
  "Bash(bun:*)", "Bash(bunx:*)", "Bash(sh:*)", "Bash(bash:*)", "Bash(zsh:*)",
  "Bash(curl:*)", "Bash(wget:*)",
  // git: file-writing output and config injection, in any subcommand position.
  "Bash(git * --out*)", "Bash(git -c *)", "Bash(git --config-env*)",
  "Bash(git * --config-env*)",
  // Commands no job needs whose options run programs or write remotely.
  "Bash(git grep *)", "Bash(git ls-remote *)", "Bash(gh api *)", "Bash(glab api *)",
  // jj: config injection (global flags, accepted anywhere) and external tools.
  "Bash(jj --config*)", "Bash(jj * --config*)", "Bash(jj * --tool*)",
  // Plannotator's Inbox MCP server, by name, as Ask AI does (claude-agent-sdk.ts).
  // `--strict-mcp-config` already loads no MCP server; this holds whatever the transport.
  "mcp__plannotator-inbox",
];

/** `Bash(<pattern>)` entries of an `--allowedTools` / `--disallowedTools`
 *  value, as matchers for one whole command. Claude Code's rule shapes:
 *  `git log:*` and `git log *` (a trailing ` *` that is the rule's only
 *  wildcard) are the prefix `git log` followed by nothing or whitespace;
 *  `*` elsewhere matches any run of characters; no `*` is an exact command. */
export function ruleMatchers(tools: string): RegExp[] {
  const out: RegExp[] = [];
  for (const m of tools.matchAll(/Bash\(([^)]*)\)/g)) {
    let pattern = m[1]!.trim();
    let prefixForm = false;
    if (pattern.endsWith(":*")) {
      prefixForm = true;
      pattern = pattern.slice(0, -2);
    } else if (pattern.endsWith(" *") && pattern.indexOf("*") === pattern.length - 1) {
      prefixForm = true;
      pattern = pattern.slice(0, -2);
    }
    if (!pattern) continue;
    const body = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    out.push(new RegExp(`^${body}${prefixForm ? "(\\s|$)" : "$"}`));
  }
  return out;
}

/**
 * Whether a single command's text is admitted by a job's rules: it matches a
 * `Bash(...)` allow entry and no deny entry. Rule text only; it does not model
 * compound-command splitting, wrapper stripping, or Claude Code's built-in
 * read-only set. `allowedTools` / `disallowedTools` are the comma-joined
 * `--allowedTools` / `--disallowedTools` values.
 */
export function claudeRulesAdmit(command: string, allowedTools: string, disallowedTools = ""): boolean {
  const cmd = command.trim();
  return ruleMatchers(allowedTools).some((re) => re.test(cmd)) && !ruleMatchers(disallowedTools).some((re) => re.test(cmd));
}

/** A command the job's allowlist admits outright: one invocation with no shell
 *  operators, substitutions, redirects or variables, matching a `Bash(...)`
 *  allow entry and no deny entry. */
export function isPlainAllowlistedCommand(command: unknown, allow: RegExp[], deny: RegExp[]): boolean {
  if (typeof command !== "string") return false;
  const cmd = command.trim();
  if (!cmd || /[|&;<>`$\n\\(){}]/.test(cmd)) return false;
  return allow.some((re) => re.test(cmd)) && !deny.some((re) => re.test(cmd));
}

const NOT_PLAIN_TEXT = /['"*?[\]]|[^\S ]|[\x00-\x1f\x7f]/;
const SINGLE_QUOTED_WORD = /'([\w./@~^:+=-]*)'/g;
const FORGE_READ = /^(gh (pr (view|diff)|issue view)|glab (mr (view|diff)|issue view))( [1-9]\d{0,9})?$/;
const GIT_REFUSED_OPTIONS = ["--no-index", "--contents", "--show-signature", "--ext-diff", "--textconv", "--output"];
const JJ_REFUSED_OPTIONS = ["--repository", "--config-file"];
const WC_OPTIONS = /^(-[lwcmL]+|--(lines|words|bytes|chars|max-line-length))$/;
const SHA_PARENT = /^[0-9a-f]{7,64}\^$/;

function longOptionRefused(word: string, refused: readonly string[]): boolean {
  if (!word.startsWith("--")) return false;
  const name = word.split("=")[0]!;
  return refused.some((r) => name.startsWith(r) || (name.length >= 3 && r.startsWith(name)));
}

function namesPathOutside(word: string): boolean {
  const parts = [word];
  const eq = word.indexOf("=");
  if (eq >= 0) parts.push(word.slice(eq + 1));
  const colon = word.indexOf(":");
  if (colon >= 0) parts.push(word.slice(colon + 1));
  if (/^-[A-Za-z]./.test(word)) parts.push(word.slice(2));
  return parts.some((p) => p.startsWith("/") || p.startsWith("~") || p.split("/").includes(".."));
}

function plainCommandStaysInFolder(words: string[]): boolean {
  const program = words[0];
  if (program === "gh" || program === "glab") return FORGE_READ.test(words.join(" "));
  for (const word of words) {
    if (word.includes("%")) return false;
    if (word.includes("^") && !SHA_PARENT.test(word)) return false;
    if (namesPathOutside(word)) return false;
  }
  const args = words.slice(1);
  if (program === "git") {
    const listsFiles = words[1] === "ls-files";
    return !args.some((w) => longOptionRefused(w, GIT_REFUSED_OPTIONS) || (!listsFiles && /^-o/.test(w)));
  }
  if (program === "jj") return !args.some((w) => /^-[A-Za-z]*R/.test(w) || longOptionRefused(w, JJ_REFUSED_OPTIONS));
  if (program === "wc") return args.every((w) => WC_OPTIONS.test(w) || !w.startsWith("-"));
  return true;
}

/**
 * Whether Claude's review-job rules admit this one plain command
 * (CLAUDE_JOB_ALLOWED_TOOLS, minus CLAUDE_JOB_DISALLOWED_TOOLS), staying
 * inside the reviewed folder's repository.
 */
export function claudeJobAdmitsPlainCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const unquoted = command.trim().replace(SINGLE_QUOTED_WORD, "$1");
  if (NOT_PLAIN_TEXT.test(unquoted)) return false;
  const text = unquoted.replace(/@\{[\w-]+\}/g, "@_");
  if (!isPlainAllowlistedCommand(text, ruleMatchers(CLAUDE_JOB_ALLOWED_TOOLS.join(",")), ruleMatchers(CLAUDE_JOB_DISALLOWED_TOOLS.join(",")))) return false;
  return plainCommandStaysInFolder(text.split(" ").filter(Boolean));
}

// ---------------------------------------------------------------------------
// ACP read-only permission gate
// ---------------------------------------------------------------------------

export interface AcpToolCallSeen {
  kind?: string | null;
  title?: string | null;
  rawInput?: unknown;
}

const PATH_KINDS: ReadonlySet<string> = new Set(["read", "search"]);
const COMMAND_FIELDS = ["command", "commandLine", "CommandLine", "cmd"] as const;
const ARGS_FIELDS = ["args", "argv", "arguments"] as const;
const CWD_FIELDS = ["cwd", "Cwd", "workingDirectory", "WorkingDirectory", "working_directory", "workdir", "dir", "directory", "path"] as const;
const PATH_FIELDS = ["path", "file", "filePath", "file_path", "AbsolutePath", "TargetFile", "DirectoryPath", "SearchPath", "SearchDirectory", "uri"] as const;

/**
 * Fields of a run request that cannot change what runs or where: words for
 * the person, how long to wait, the agent's own opinion of the command. Any
 * other field the review does not read refuses the request.
 */
export const ACP_IGNORED_REQUEST_FIELDS: readonly string[] = [
  "description", "Description", "explanation", "Explanation", "reason", "title", "Title",
  "timeout", "timeoutMs", "timeout_ms", "Timeout", "Blocking", "WaitMsBeforeAsync", "SafeToAutoRun",
];

const has = (list: readonly string[], key: string) => list.includes(key);
const carriesCommand = (input: Record<string, unknown> | null) => !!input && Object.keys(input).some((k) => has(COMMAND_FIELDS, k) || has(ARGS_FIELDS, k));
const isWord = (v: unknown): v is string => typeof v === "string" && v !== "" && !/\s/.test(v);

export interface AcpRunRequest {
  command: string | null;
  cwd?: string;
  unknownKeys: string[];
}

/**
 * Read an `execute` tool call's raw input. The command is null (so refused)
 * when it names none, more than one different command across its command
 * fields, an argument list that does not agree with the command, working
 * directories that differ, or a field of a type it cannot take.
 */
export function acpRunRequestOf(rawInput: unknown): AcpRunRequest {
  if (typeof rawInput === "string") return { command: rawInput.trim() || null, unknownKeys: [] };
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return { command: null, unknownKeys: [] };
  const input = rawInput as Record<string, unknown>;
  const refuse = (unknownKeys: string[] = []): AcpRunRequest => ({ command: null, unknownKeys });
  const unknownKeys = Object.keys(input).filter((k) => !has(COMMAND_FIELDS, k) && !has(ARGS_FIELDS, k) && !has(CWD_FIELDS, k) && !has(ACP_IGNORED_REQUEST_FIELDS, k));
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

function keyNames(keys: readonly string[]): string {
  const names = keys.slice(0, 20).map((k) => k.replace(/[^\w.-]/g, "?").slice(0, 40));
  return names.join(", ") + (keys.length > 20 ? ", …" : "");
}

function holdsOtherRepository(realRoot: string, dir: string): boolean {
  for (let at = dir; at !== realRoot && at.startsWith(realRoot + sep); at = dirname(at)) {
    if (existsSync(join(at, ".git")) || existsSync(join(at, ".jj"))) return true;
    if (existsSync(join(at, "HEAD")) && existsSync(join(at, "objects")) && existsSync(join(at, "refs"))) return true;
  }
  return false;
}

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
    if (/path|file|dir|folder|uri|url|root|cwd|location|target/i.test(key)) return { paths, refused: true };
    const values = Array.isArray(value) ? value : [value];
    if (values.some((v) => (v !== null && typeof v === "object") || (typeof v === "string" && v.includes("://")))) return { paths, refused: true };
  }
  return { paths, refused: false };
}

/** The local paths a `read` or `search` tool call's rawInput names (matching `acpReviewAllows`). */
export function acpRequestedPaths(rawInput: unknown): string[] {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return [];
  const { paths, refused } = requestedPath(rawInput as Record<string, unknown>);
  return refused ? [] : paths;
}

export interface AcpReviewGate {
  /** The reviewed folder: everything a request names must lie inside it. */
  root: string;
  /** One line on the job's log (key names only, never values). */
  log?: (line: string) => void;
}

/**
 * Whether a read-only ACP session (code review or Ask AI) lets this tool call
 * pass. Thinking, reads, and searches are refused when their input carries a
 * command/argument field; reads and searches must stay inside `gate.root`;
 * `execute` must be a single plain allowlisted read command inside `gate.root`.
 * Everything else (`edit`, `delete`, `move`, `switch_mode`, `fetch`, unknown)
 * is refused.
 */
export async function acpReviewAllows(call: AcpToolCallSeen, gate: AcpReviewGate): Promise<boolean> {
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
  if (!claudeJobAdmitsPlainCommand(run.command)) return false;
  let where = gate.root;
  if (run.cwd !== undefined) {
    if (run.cwd.startsWith("~")) return false;
    const realRoot = await realPathInside(gate.root, gate.root, true);
    const real = await realPathInside(gate.root, resolve(gate.root, run.cwd), true);
    if (realRoot === null || real === null || holdsOtherRepository(realRoot, real)) return false;
    where = real;
  }
  const words = run.command!.split(/ +/);
  if (words[0] === "wc") {
    for (const w of words.slice(1)) {
      if (!w.startsWith("-") && (await realPathInside(gate.root, resolve(where, w))) === null) return false;
    }
  }
  return true;
}

/**
 * Answer a permission request automatically under `acpReviewAllows`: `allow_once`
 * only when allowed, else a reject option (or `cancelled`).
 */
export async function acpReviewPermission(
  request: RequestPermissionRequest,
  seen: AcpToolCallSeen | undefined,
  gate: AcpReviewGate,
): Promise<{ response: RequestPermissionResponse; allowed: boolean; call: AcpToolCallSeen }> {
  const call: AcpToolCallSeen = {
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

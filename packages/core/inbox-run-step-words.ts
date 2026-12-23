export interface InboxToolCall {
  name?: string | null;
  input?: unknown;
  kind?: string | null;
  title?: string | null;
  path?: string | null;
}

export interface InboxStepWords {
  label: string;
  detail?: string;
  command?: string;
  description?: string;
  /** The whole path of the file it changed; never shown. */
  file?: string;
}

type Kind = "read" | "edit" | "write" | "command" | "search" | "list" | "fetch" | "websearch" | "agent" | "todo" | "think" | "other";

const NAMES: Record<string, Kind> = {
  read: "read", view: "read", read_file: "read", readfile: "read", view_file: "read", cat: "read", notebookread: "read",
  edit: "edit", multiedit: "edit", str_replace: "edit", apply_patch: "edit", patch: "edit", notebookedit: "edit", filechange: "edit", replace_file_content: "edit", multi_replace_file_content: "edit", search_replace: "edit",
  write: "write", write_file: "write", write_to_file: "write", create_file: "write",
  bash: "command", shell: "command", exec: "command", commandexecution: "command", run_command: "command", execute_command: "command", run_shell_command: "command", local_shell: "command",
  grep: "search", glob: "search", find: "search", search: "search", codebase_search: "search", grep_search: "search", find_by_name: "search", ripgrep: "search",
  ls: "list", list: "list", list_dir: "list", list_directory: "list",
  webfetch: "fetch", fetch: "fetch", read_url_content: "fetch", web_fetch: "fetch",
  websearch: "websearch", web_search: "websearch", search_web: "websearch",
  task: "agent", agent: "agent", subagent: "agent", spawn_agent: "agent",
  todowrite: "todo", todoread: "todo", update_plan: "todo", todo_write: "todo", update_steps: "todo",
  think: "think",
};
const KINDS: Record<string, Kind> = { read: "read", edit: "edit", delete: "edit", move: "edit", search: "search", execute: "command", fetch: "fetch", think: "think" };

const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const pick = (input: unknown, keys: readonly string[]): string | null => {
  if (!input || typeof input !== "object") return null;
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return str(value.join(" "));
    const one = str(value);
    if (one) return one;
  }
  return null;
};

export function inboxStepFile(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function inboxStepCommand(command: string): string {
  // Skip shell setup only at the start. Keep the original script for the open step.
  let rest = command.trim();
  const setup = /^(?:cd[ \t]+(?:'[^']*'|"[^"]*"|[^;&\n'"])+(?:&&|;|\n)|(?:export[ \t]+)?\w+=(?:'[^']*'|"[^"]*"|[^\s;&'"])+(?:\s+|&&|;)|(?:function\s+)?\w+\s*\(\s*\)\s*\{[^}]*\}\s*;?)/;
  while (rest) {
    const prefix = setup.exec(rest);
    if (!prefix) break;
    const next = rest.slice(prefix[0].length).trimStart();
    if (!next) break;
    rest = next;
  }
  return rest.split("\n", 1)[0]!.trim();
}

export function inboxDiffCounts(diff: string): string | null {
  let add = 0;
  let del = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) add += 1;
    else if (line.startsWith("-")) del += 1;
  }
  return add || del ? `+${add} −${del}` : null;
}

const PATH_KEYS = ["file_path", "filePath", "path", "notebook_path", "TargetFile", "AbsolutePath", "DirectoryPath", "target_file", "file"] as const;
const COMMAND_KEYS = ["command", "cmd", "CommandLine", "commandLine", "script"] as const;
const PATTERN_KEYS = ["pattern", "Pattern", "query", "Query", "regex", "glob", "SearchPath"] as const;

function kindOf(call: InboxToolCall): Kind {
  const name = (call.name ?? "").toLowerCase();
  const mcp = /^mcp__[^_]+(?:_[^_]+)*__/.test(name);
  if (!mcp && NAMES[name]) return NAMES[name]!;
  if (call.kind && KINDS[call.kind]) return KINDS[call.kind]!;
  return "other";
}

// Antigravity titles a call "Running <tool>", or "Run mcp_<server>_<tool>" from agy 1.5.8; a permission prompt's ends in "?".
const TITLED_TOOL = /^Run(?:ning)? ([^\s?]+)\??$/;

/** The tool a title such as "Running search_web" names, or "". */
export const inboxTitledTool = (title: string): string => TITLED_TOOL.exec(title.trim())?.[1] ?? "";

/** Whether a step's label is a command's (`inboxToolStepWords`). */
export const inboxStepIsCommand = (label: string): boolean => label.startsWith("Ran ");

export function inboxToolStepWords(call: InboxToolCall): InboxStepWords {
  const words = stepWords(call);
  // Antigravity says what each call is for (`toolSummary`), as Claude Code does for a command (`description`).
  const summary = words.description ? null : pick(call.input, ["toolSummary"]);
  return summary ? { ...words, description: summary } : words;
}

function stepWords(call: InboxToolCall): InboxStepWords {
  const input = call.input;
  const path = pick(input, PATH_KEYS) ?? str(call.path);
  const fileChanges = input && typeof input === "object" && Array.isArray((input as { changes?: unknown }).changes) ? ((input as { changes: { path?: unknown }[] }).changes.map((c) => str(c?.path)).filter(Boolean) as string[]) : [];
  switch (kindOf(call)) {
    case "read":
      if (path) return { label: `Read ${inboxStepFile(path)}` };
      break;
    case "edit": {
      const file = path ?? fileChanges[0] ?? null;
      if (file) return { label: `Edited ${inboxStepFile(file)}${fileChanges.length > 1 ? ` and ${fileChanges.length - 1} more` : ""}`, file };
      break;
    }
    case "write":
      if (path) return { label: `Wrote ${inboxStepFile(path)}`, file: path };
      break;
    case "command": {
      const command = pick(input, COMMAND_KEYS);
      if (command) return { label: `Ran ${inboxStepCommand(command)}`, command, description: pick(input, ["description"]) ?? undefined };
      break;
    }
    case "search": {
      const pattern = pick(input, PATTERN_KEYS);
      if (pattern) return { label: `Searched for “${pattern}”` };
      break;
    }
    case "list":
      return { label: path ? `Listed ${inboxStepFile(path)}` : "Listed files" };
    case "fetch": {
      const url = pick(input, ["url", "Url", "uri"]);
      if (url) {
        try {
          return { label: `Read ${new URL(url).host}` };
        } catch {
          return { label: `Read ${url}` };
        }
      }
      break;
    }
    case "websearch": {
      const query = pick(input, ["query", "Query", "q"]);
      return { label: query ? `Searched the web for “${query}”` : "Searched the web" };
    }
    case "agent": {
      const what = pick(input, ["description", "prompt", "task"]);
      return { label: "Started a subagent", ...(what ? { detail: what } : {}) };
    }
    case "todo":
      return { label: "Updated its checklist" };
    case "think":
      return { label: "Thinking" };
  }
  const title = str(call.title);
  if (title && !(call.name && inboxTitledTool(title) === call.name)) return { label: title };
  const name = str(call.name);
  if (!name) return { label: "Used a tool" };
  // How a Claude Code subagent ends: the tool that hands its answer to the agent that started it.
  if (name === "SubagentHandback") return { label: "Reported back" };
  // Claude Code's `mcp__<server>__<tool>`, Antigravity's `mcp_<server>_<tool>`.
  const mcp = /^mcp__.+?__(.+)$/.exec(name) ?? /^mcp_[^_]+_(.+)$/.exec(name);
  return { label: `Used ${mcp ? mcp[1] : name}` };
}

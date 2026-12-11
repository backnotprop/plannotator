/**
 * `plannotator inbox composio <run> list [--search "<words>"]`
 * `plannotator inbox composio <run> run <TOOL_SLUG> ['<json arguments>']`
 *
 * A scheduled watch's agent uses its app's tools through the Inbox (`POST /api/inbox/super/watch/composio`,
 * packages/server/inbox-super-watch-tools.ts): the Inbox holds the Composio key and runs the tool on the person's own
 * connection. Told only in the watch's own words, never in `plannotator inbox --help`. Inert while `experimental.super`
 * is off.
 */
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { hasHelpFlag } from "./cli";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 60_000;

export const INBOX_SUPER_COMPOSIO_USAGE = [
  "Usage:",
  '  plannotator inbox composio <run> list [--search "<words>"]',
  "  plannotator inbox composio <run> run <TOOL_SLUG> ['<json arguments>']",
  "",
  "A scheduled watch's app tools, run by the Inbox on the person's own connection. Only tools that look.",
].join("\n");

export type ParsedSuperComposioCommand =
  | { ok: true; body: { run: string; action: "list"; search?: string } }
  | { ok: true; body: { run: string; action: "run"; tool: string; arguments: Record<string, unknown> } }
  | { ok: false; error: string };

export function parseSuperComposioCommand(argv: readonly string[]): ParsedSuperComposioCommand {
  const [run, action, ...rest] = argv;
  if (!run || run.startsWith("-")) return { ok: false, error: "Expected the check's id: plannotator inbox composio <run> list" };
  if (action === "list") {
    let search: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--search" || arg.startsWith("--search=")) {
        const value = arg === "--search" ? rest[++i] : arg.slice("--search=".length);
        if (value === undefined || !value.trim()) return { ok: false, error: "--search requires words." };
        search = value.trim();
        continue;
      }
      return { ok: false, error: `Unexpected argument: ${arg}` };
    }
    return { ok: true, body: { run: run.trim(), action: "list", ...(search ? { search } : {}) } };
  }
  if (action === "run") {
    const [tool, json, extra] = rest;
    if (!tool || tool.startsWith("-")) return { ok: false, error: "Expected a tool's slug: plannotator inbox composio <run> run <TOOL_SLUG> '<json arguments>'" };
    if (extra !== undefined) return { ok: false, error: `Unexpected argument: ${extra}. Put every argument in one JSON object.` };
    let args: Record<string, unknown> = {};
    if (json !== undefined && json.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        return { ok: false, error: `The arguments are not JSON: ${json.slice(0, 80)}` };
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, error: "The arguments must be one JSON object, like '{\"limit\": 10}'." };
      args = parsed as Record<string, unknown>;
    }
    return { ok: true, body: { run: run.trim(), action: "run", tool: tool.trim(), arguments: args } };
  }
  return { ok: false, error: action ? `Unknown action: ${action}. Use list or run.` : "Expected list or run." };
}

export interface SuperComposioCommandDeps {
  ensureRunning: () => Promise<InboxRegistryEntry>;
  askAiChild?: boolean;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  timeoutMs?: number;
  fetchRoute?: InboxRouteFetch;
  superOn?: () => boolean;
}

const superOnHere = () => resolveExperimental(loadConfig({ quiet: true }), "super");

export async function runInboxSuperComposioCommand(argv: readonly string[], deps: SuperComposioCommandDeps): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const refused = (code: string, message: string) => {
    err(`${code}: ${message}\n`);
    return 1;
  };
  if (!(deps.superOn ?? superOnHere)()) return refused("super_threads_off", "Super threads are off on this computer.");
  if (argv.length === 0 || hasHelpFlag([...argv])) {
    await out(`${INBOX_SUPER_COMPOSIO_USAGE}\n`);
    return argv.length === 0 ? 2 : 0;
  }
  const parsed = parseSuperComposioCommand(argv);
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\n${INBOX_SUPER_COMPOSIO_USAGE}\n`);
    return 2;
  }
  if (deps.askAiChild) return refused("inbox_off", "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.");

  let route: InboxRouteFetch;
  if (deps.fetchRoute) {
    route = deps.fetchRoute;
  } else {
    let entry: InboxRegistryEntry;
    try {
      entry = await deps.ensureRunning();
    } catch (error) {
      return refused("inbox_not_running", inboxEnsureFailedWords(error));
    }
    route = localRouteFetch(entry.port, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  }

  let answer: { status: number; json: Record<string, unknown> | null };
  try {
    const response = await route("/api/inbox/super/watch/composio", { method: "POST", body: JSON.stringify(parsed.body) });
    answer = { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (error) {
    return refused("inbox_no_answer", `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (answer.status !== 200 || !answer.json || typeof answer.json.text !== "string") {
    return refused(
      typeof answer.json?.code === "string" ? answer.json.code : "inbox_error",
      typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}. Nothing was run.`,
    );
  }
  await out(`${answer.json.text}\n`);
  return 0;
}

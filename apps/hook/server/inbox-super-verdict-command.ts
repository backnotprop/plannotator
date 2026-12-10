/**
 * `plannotator inbox bring <event-id> --why "<one short line>" [--summary "<text>"] [--draft "<text>"]`
 * `plannotator inbox quiet <event-id> --why "<one short line>"`
 *
 * Thin CLI client over `POST /api/inbox/super/verdict`, used by reading agents curating
 * Super Threads (`reach: "needs_me"`). Hidden while `experimental.super` is off.
 */
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { hasHelpFlag } from "./cli";
import { inboxCallerOf } from "./inbox-call-command";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 30_000;

export const INBOX_SUPER_VERDICT_USAGE = [
  "Usage:",
  '  plannotator inbox bring <event-id> --why "<one short line>" [--summary "<text>"] [--draft "<text>"]',
  '  plannotator inbox quiet <event-id> --why "<one short line>"',
  "",
  "Decide a pending Super Thread event for the person.",
  "  --why <line>       One short line explaining the decision (required).",
  "  --summary <text>   Optional short summary to include in the brought thread (bring only).",
  "  --draft <text>     Optional draft reply for the person to review and send (bring only; never sent outward).",
  "  --session <id>     Your agent session id (optional).",
  "  --json             Print the raw JSON response.",
].join("\n");

export interface ParsedSuperVerdictCommand {
  ok: true;
  action: "bring" | "quiet";
  event_id: string;
  why: string;
  summary?: string;
  draft?: string;
  session: string | null;
  json: boolean;
}

export function parseSuperVerdictCommand(
  action: "bring" | "quiet",
  argv: readonly string[],
): ParsedSuperVerdictCommand | { ok: false; error: string } {
  let eventId = "";
  let why = "";
  let summary: string | undefined;
  let draft: string | undefined;
  let session: string | null = null;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--why" || arg.startsWith("--why=")) {
      const value = arg === "--why" ? argv[++i] : arg.slice("--why=".length);
      if (value === undefined) return { ok: false, error: "--why requires a short line." };
      why = value;
      continue;
    }
    if (arg === "--summary" || arg.startsWith("--summary=")) {
      if (action !== "bring") return { ok: false, error: "--summary is only valid with bring." };
      const value = arg === "--summary" ? argv[++i] : arg.slice("--summary=".length);
      if (value === undefined) return { ok: false, error: "--summary requires text." };
      summary = value;
      continue;
    }
    if (arg === "--draft" || arg.startsWith("--draft=")) {
      if (action !== "bring") return { ok: false, error: "--draft is only valid with bring." };
      const value = arg === "--draft" ? argv[++i] : arg.slice("--draft=".length);
      if (value === undefined) return { ok: false, error: "--draft requires text." };
      draft = value;
      continue;
    }
    if (arg === "--session" || arg.startsWith("--session=")) {
      const value = arg === "--session" ? argv[++i] : arg.slice("--session=".length);
      if (value === undefined) return { ok: false, error: "--session requires a session id." };
      session = value;
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, error: `Unknown option: ${arg}` };
    if (!eventId) eventId = arg.trim();
    else return { ok: false, error: `Unexpected argument: ${arg}` };
  }

  if (!eventId) return { ok: false, error: `Expected an event id (plannotator inbox ${action} <event-id> --why "...").` };
  if (!why.trim()) return { ok: false, error: '--why "<one short line>" is required.' };
  return { ok: true, action, event_id: eventId, why: why.trim(), summary, draft, session, json };
}

export interface SuperVerdictCommandDeps {
  cwd: string;
  env: Record<string, string | undefined>;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  askAiChild?: boolean;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  timeoutMs?: number;
  fetchRoute?: InboxRouteFetch;
  superOn?: () => boolean;
}

const superOnHere = () => resolveExperimental(loadConfig({ quiet: true }), "super");

export async function runInboxSuperVerdictCommand(
  action: "bring" | "quiet",
  argv: readonly string[],
  deps: SuperVerdictCommandDeps,
): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const refused = (code: string, message: string, exit = 1) => {
    err(`${code}: ${message}\n`);
    return exit;
  };
  const help = hasHelpFlag([...argv]) || argv.length === 0;
  // Stay completely inert when `experimental.super` is off: never start the Inbox or parse usage.
  if (!(deps.superOn ?? superOnHere)()) {
    return refused("super_threads_off", "Super threads are off on this computer.");
  }
  const parsed = help ? null : parseSuperVerdictCommand(action, argv);
  if (!parsed) {
    await out(`${INBOX_SUPER_VERDICT_USAGE}\n`);
    return argv.length === 0 ? 2 : 0;
  }
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\n${INBOX_SUPER_VERDICT_USAGE}\n`);
    return 2;
  }
  if (deps.askAiChild) {
    return refused("inbox_off", "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.");
  }

  const body: Record<string, unknown> = {
    action: parsed.action,
    event_id: parsed.event_id,
    why: parsed.why,
    ...(parsed.summary ? { summary: parsed.summary } : {}),
    ...(parsed.draft ? { draft: parsed.draft } : {}),
  };
  const caller = inboxCallerOf(parsed.session, deps.env);
  if (caller.ok && caller.caller) {
    body.by = { host: caller.caller.host, session: caller.caller.session, name: caller.caller.name };
  }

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
    const response = await route("/api/inbox/super/verdict", { method: "POST", body: JSON.stringify(body) });
    answer = { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (error) {
    return refused("inbox_no_answer", `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (answer.status !== 200 || !answer.json || typeof answer.json.text !== "string") {
    return refused(
      typeof answer.json?.code === "string" ? answer.json.code : "inbox_error",
      typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}. Nothing changed.`,
    );
  }
  await out(parsed.json ? `${JSON.stringify(answer.json)}\n` : `${answer.json.text}\n`);
  return 0;
}

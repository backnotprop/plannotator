/**
 * `plannotator inbox later …`: Send later from a shell (packages/server/inbox-later.ts), a thin client over the Inbox's
 * `/api/inbox/later` on this computer's listener, as `inbox capability` is. A command is never the person's press: a
 * message it schedules, or whose words it changes, waits for the person's OK in the Inbox before it can go.
 *
 * stdout: the answer as one JSON value; nothing on failure. Exit 0 ok, 1 refused or no Inbox, 2 bad usage.
 */
import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { hasHelpFlag } from "./cli";
import { inboxCallerOf, inboxShellAgentOf } from "./inbox-call-command";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 30_000;

export const INBOX_LATER_USAGE = [
  "Usage:",
  "  plannotator inbox later list [--thread <id>]",
  "  plannotator inbox later reply <message-id> --at <time> (--words <text> | --words -)",
  "  plannotator inbox later new --at <time> --to <agent> --folder <path> (--words <text> | --words -)",
  "  plannotator inbox later at <ltr_id> <time>",
  "  plannotator inbox later edit <ltr_id> (--words <text> | --words -)",
  "  plannotator inbox later send-now|cancel <ltr_id>",
  "",
  "Messages the person scheduled to go to an agent later (the Inbox's Send later). Schedule or change one only when",
  "the person asks you to: what you schedule or reword waits for their OK in the Inbox before it can go.",
  "<time>: an ISO moment (2026-12-18T09:00:00Z or with an offset). cancel prints the words it held.",
  "--session <id>: as for 'plannotator inbox call'.",
  "",
  "stdout is the answer as one JSON value, and nothing on failure. Exit 0 ok, 1 refused or no Inbox, 2 bad usage.",
].join("\n");

type Parsed = { ok: true; method: "GET" | "POST"; path: string; body?: Record<string, unknown>; stdinWords: boolean; session: string | null } | { ok: false; error: string };

export function parseLaterCommand(argv: readonly string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (["--thread", "--at", "--words", "--to", "--folder", "--session"].includes(arg)) {
      const value = argv[++i];
      if (value === undefined || (value.startsWith("--") && value !== "-")) return { ok: false, error: `${arg} takes a value.` };
      flags[arg.slice(2)] = value;
    } else if (arg.startsWith("--")) return { ok: false, error: `Unknown inbox later option: ${arg}.` };
    else positional.push(arg);
  }
  const session = flags.session ?? null;
  const stdinWords = flags.words === "-";
  const words = stdinWords ? "" : flags.words;
  const [verb, first, second] = positional;
  const one = (op: string, extra: Record<string, unknown> = {}): Parsed =>
    first && /^ltr_/.test(first) ? { ok: true, method: "POST", path: `/api/inbox/later/${first}`, body: { op, ...extra }, stdinWords, session } : { ok: false, error: `${verb} takes a scheduled message's ltr_ id.` };
  switch (verb) {
    case undefined:
    case "list":
      return { ok: true, method: "GET", path: `/api/inbox/later${flags.thread ? `?thread=${encodeURIComponent(flags.thread)}` : ""}`, stdinWords: false, session };
    case "reply":
      if (!first || !flags.at || words === undefined) return { ok: false, error: "later reply takes a message id, --at and --words." };
      return { ok: true, method: "POST", path: "/api/inbox/later", body: { kind: "reply", message_id: first, send_at: flags.at, request: { words, questions: [] } }, stdinWords, session };
    case "new":
      if (!flags.at || !flags.to || !flags.folder || words === undefined) return { ok: false, error: "later new takes --at, --to, --folder and --words." };
      return { ok: true, method: "POST", path: "/api/inbox/later", body: { kind: "new", send_at: flags.at, request: { body: words, to: { launch: { agent: flags.to, folder: flags.folder } } } }, stdinWords, session };
    case "at":
      return second ? one("edit", { send_at: second }) : { ok: false, error: "later at takes an ltr_ id and a time." };
    case "edit":
      return words === undefined ? { ok: false, error: "later edit takes --words." } : one("edit", { words });
    case "send-now":
      return one("send_now");
    case "cancel":
      return one("cancel");
    default:
      return { ok: false, error: `Unknown inbox later command: ${verb}.` };
  }
}

export interface LaterCommandDeps {
  env: Record<string, string | undefined>;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  readStdin?: () => Promise<string>;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  fetchRoute?: InboxRouteFetch;
}

export async function runInboxLaterCommand(argv: readonly string[], deps: LaterCommandDeps): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  if (hasHelpFlag([...argv])) {
    await out(`${INBOX_LATER_USAGE}\n`);
    return 0;
  }
  const parsed = parseLaterCommand(argv);
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\n${INBOX_LATER_USAGE}\n`);
    return 2;
  }
  const body = parsed.body ? { ...parsed.body } : undefined;
  if (body) {
    const caller = inboxCallerOf(parsed.session, deps.env);
    const name = caller.ok && caller.caller ? caller.caller.name : inboxShellAgentOf(deps.env)?.name;
    if (name) body.by = name;
    let words = parsed.stdinWords ? await (deps.readStdin ?? (() => Bun.stdin.text()))() : null;
    if (words !== null) words = words.replace(/\n$/, "");
    const request = body.request as Record<string, unknown> | undefined;
    if (request && words !== null) request[body.kind === "new" ? "body" : "words"] = words;
    if (body.op === "edit" && "words" in body && words !== null) body.words = words;
  }
  let route: InboxRouteFetch;
  if (deps.fetchRoute) route = deps.fetchRoute;
  else {
    try {
      route = localRouteFetch((await deps.ensureRunning()).port, REQUEST_TIMEOUT_MS);
    } catch (error) {
      err(`inbox_not_running: ${inboxEnsureFailedWords(error)}\n`);
      return 1;
    }
  }
  try {
    const response = await route(parsed.path, parsed.method === "POST" ? { method: "POST", body: JSON.stringify(body) } : undefined);
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status === 404 && (!json || json.code === "not_found")) {
      err("inbox_needs_update: This Plannotator Inbox has no Send later; update Plannotator for it.\n");
      return 1;
    }
    if (!response.ok || !json) {
      err(`${typeof json?.code === "string" ? json.code : "inbox_error"}: ${typeof json?.error === "string" ? json.error : `The Inbox answered ${response.status}.`}\n`);
      return 1;
    }
    await out(`${JSON.stringify(json)}\n`);
    return 0;
  } catch (error) {
    err(`inbox_no_answer: Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

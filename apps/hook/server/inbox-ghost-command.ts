/**
 * `plannotator inbox ghost --thread <id> [--to <name>] "<text>"`: an agent writes in a thread's ghost thread, the side
 * thread of the agents in a thread with two or more of them (packages/shared/inbox/ghost-thread.ts), or in a swarm's,
 * as `swarm say` does. Behind no switch. A thin client over the Inbox's `POST /api/inbox/ghost` on this computer's
 * listener; who is calling is what `inbox call` takes it to be (`inboxCallerOf`).
 *
 * stdout: the result's text (`--json`: the whole answer as one JSON value); nothing on failure. Exit 0 ok, 1 refused
 * or no Inbox (`<code>: <message>` on stderr), 2 bad usage.
 *
 * AGENT-FACING WORDS: `GHOST_WORDS` (ghost-thread.ts), DRAFT, the owner approves them before merge.
 */

import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { GHOST_WORDS } from "@plannotator/shared/inbox/ghost-thread";
import { hasHelpFlag } from "./cli";
import { inboxCallerOf, inboxShellAgentOf } from "./inbox-call-command";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 30_000;

export type ParsedGhostCommand = { ok: true; call: { thread: string; text: string; to?: string }; session: string | null; json: boolean } | { ok: false; error: string };

export function parseGhostCommand(argv: readonly string[]): ParsedGhostCommand {
  const words: string[] = [];
  const flags: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (["--thread", "--to", "--session"].includes(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) return { ok: false, error: `${arg} takes a value.` };
      flags[arg.slice(2)] = value;
      continue;
    }
    if (arg.startsWith("--")) return { ok: false, error: `Unknown inbox ghost option: ${arg}.` };
    words.push(arg);
  }
  if (!flags.thread) return { ok: false, error: "inbox ghost takes --thread <id>." };
  if (words.length !== 1 || words[0]!.trim() === "") return { ok: false, error: "inbox ghost takes its words, in quotes." };
  return { ok: true, call: { thread: flags.thread, text: words[0]!, ...(flags.to ? { to: flags.to } : {}) }, session: flags.session ?? null, json };
}

export interface GhostCommandDeps {
  env: Record<string, string | undefined>;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  askAiChild?: boolean;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  timeoutMs?: number;
  fetchRoute?: InboxRouteFetch;
}

/** Run `plannotator inbox ghost …`; resolves to the exit code. */
export async function runInboxGhostCommand(argv: readonly string[], deps: GhostCommandDeps): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const refused = (code: string, message: string, exit = 1) => {
    err(`${code}: ${message}\n`);
    return exit;
  };
  if (hasHelpFlag([...argv]) || argv.length === 0) {
    await out(`${GHOST_WORDS.usage}\n`);
    return argv.length === 0 ? 2 : 0;
  }
  const parsed = parseGhostCommand(argv);
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\n${GHOST_WORDS.usage}\n`);
    return 2;
  }
  if (deps.askAiChild) return refused("inbox_off", "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.");
  const caller = inboxCallerOf(parsed.session, deps.env);
  if (!caller.ok) return refused(caller.code, caller.message, caller.usage ? 2 : 1);
  // A shell that names no session sends its host: the Inbox takes the one agent of the thread with that host, and with
  // none or several answers `session_unknown` (GHOST_WORDS.nameYourself), naming no session.
  const shell = caller.caller ? null : inboxShellAgentOf(deps.env);
  const by = caller.caller ? { host: caller.caller.host, session: caller.caller.session, name: caller.caller.name } : shell ? { ...shell } : {};
  let route: InboxRouteFetch;
  if (deps.fetchRoute) route = deps.fetchRoute;
  else {
    let entry: InboxRegistryEntry;
    try {
      entry = await deps.ensureRunning();
    } catch (error) {
      return refused("inbox_not_running", inboxEnsureFailedWords(error));
    }
    route = localRouteFetch(entry.port, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
  }
  const body = { ...parsed.call, by };
  let answer: { status: number; json: Record<string, unknown> | null };
  try {
    const response = await route("/api/inbox/ghost", { method: "POST", body: JSON.stringify(body) });
    answer = { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (error) {
    return refused("inbox_no_answer", `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (answer.status === 404 && (typeof answer.json?.code !== "string" || answer.json.code === "not_found")) return refused("inbox_needs_update", "This Plannotator Inbox has no ghost command; update Plannotator for it.");
  if (answer.status !== 200 || !answer.json || typeof answer.json.text !== "string") {
    return refused(typeof answer.json?.code === "string" ? answer.json.code : "inbox_error", typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}. Nothing changed.`);
  }
  await out(parsed.json ? `${JSON.stringify(answer.json)}\n` : `${answer.json.text}\n`);
  return 0;
}

/**
 * `plannotator inbox projects …`: list, show, rename, archive, unarchive, read, unread, combine, separate and delete,
 * as the window's project menu and Settings → Storage do. The verbs are the command table's (inbox-cli/commands.ts),
 * run by its runner (inbox-cli/run.ts). Old forms keep working: `projects` alone lists, `projects undo` separates.
 *
 * A thin client over the window's own routes on this computer's listener, starting a stopped Inbox detached as
 * `plannotator card` does; a paired cloud agent reaches the person's Inbox through the agent door instead.
 */

import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { runInboxCommand } from "./inbox-cli/run";
import { inboxToolCall } from "./inbox-cli/tool";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

/** One request never waits longer: a wedged Inbox must not hang the agent. */
const REQUEST_TIMEOUT_MS = 90_000;

export interface ProjectsCommandDeps {
  json: boolean;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  /** This program as a shell line, for the commands the answers print. Default `plannotator`. */
  self?: string;
  /** Who runs it, from `--session` or the shell (inbox-call-command.ts `inboxCallerOf`). Default: no one named. */
  caller?: (session: string | null) => { ok: true; by: Record<string, string | true> | null } | { ok: false; code: string; message: string; usage?: boolean };
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  /** Tests: how long one request, and a list's wait for the repositories, may take. */
  timeoutMs?: number;
  tidyWaitMs?: number;
  /** Where an agent tool call runs from (its project and files), and the shell's environment. Default: this process's. */
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** A paired cloud agent's way to the person's Inbox (inbox-call-command.ts `inboxPairedRouteFetch`), in place of this computer's. */
  fetchRoute?: InboxRouteFetch;
}

/** Run `plannotator inbox projects …`; resolves to the exit code. */
export function runInboxProjectsCommand(argv: readonly string[], deps: ProjectsCommandDeps): Promise<number> {
  return runInboxTableCommand("projects", argv, deps);
}

/**
 * Run `plannotator inbox <noun> …` for a noun of the command table. Through a pairing only the routes the agent door
 * carries answer (inbox-agent-routes.ts): projects alone, so a paired cloud agent is told so for the others.
 */
export function runInboxTableCommand(noun: string, argv: readonly string[], deps: ProjectsCommandDeps): Promise<number> {
  if (noun !== "projects" && deps.fetchRoute && !argv.some((arg) => arg === "--help" || arg === "-h")) {
    const message = `plannotator inbox ${noun} runs on the person's own computers, not through a pairing.`;
    (deps.err ?? ((text: string) => void process.stderr.write(text)))(deps.json ? `${JSON.stringify({ error: { code: "not_paired", message } })}\n` : `not_paired: ${message}\n`);
    return Promise.resolve(1);
  }
  return runInboxCommand(noun, argv, {
    json: deps.json,
    self: deps.self ?? "plannotator",
    out: deps.out ?? writeWholeToStdout,
    err: deps.err ?? ((text: string) => void process.stderr.write(text)),
    caller: deps.caller ?? (() => ({ ok: true, by: null })),
    ...(deps.tidyWaitMs !== undefined ? { tidyWaitMs: deps.tidyWaitMs } : {}),
    machines: !deps.fetchRoute,
    ...(deps.fetchRoute ? {} : { tool: async (action: string, args: Record<string, unknown>, by: Record<string, string | true> | null) => inboxToolCall((await deps.ensureRunning()).port, deps.timeoutMs ?? REQUEST_TIMEOUT_MS, { cwd: deps.cwd ?? process.cwd(), env: deps.env ?? process.env }, action, args, by) }),
    route: async () => {
      if (deps.fetchRoute) return deps.fetchRoute;
      try {
        const entry = await deps.ensureRunning();
        return localRouteFetch(entry.port, deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
      } catch (error) {
        return inboxEnsureFailedWords(error);
      }
    },
  });
}

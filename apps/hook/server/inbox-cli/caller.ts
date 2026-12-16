/**
 * Who runs a `plannotator inbox projects|threads` change, as the Inbox records it (`by`):
 * - a session the shell names, or `--session`: that agent;
 * - a shell an agent marks without naming a session (CLAUDECODE, GEMINI_CLI, CURSOR_AGENT…, `inboxShellAgentOf`): that agent;
 * - no agent's mark, with a terminal on its input: the person typing. `{ person: true }`, so the Inbox writes it as
 *   the person's own change, here and on a linked computer ("You …"). Every other `by`, an empty one too, is an agent's;
 * - no agent's mark and no terminal (a script, cron, or an agent that marks its shells with nothing): `terminal`, which
 *   the thread says as "from the command line", never as the person.
 */
import { inboxCallerOf, inboxShellAgentOf } from "../inbox-call-command";

export type CommandCaller = { ok: true; by: Record<string, string | true> } | { ok: false; code: string; message: string; usage?: boolean };

export function commandCallerOf(session: string | null, env: Record<string, string | undefined>, interactive: boolean): CommandCaller {
  const found = inboxCallerOf(session, env);
  if (!found.ok) return found;
  const agent = found.caller ?? inboxShellAgentOf(env);
  if (agent) return { ok: true, by: Object.fromEntries(Object.entries({ host: agent.host, session: "session" in agent ? agent.session : undefined, name: agent.name }).filter((entry): entry is [string, string] => typeof entry[1] === "string")) };
  return { ok: true, by: interactive ? { person: true } : { terminal: true } };
}


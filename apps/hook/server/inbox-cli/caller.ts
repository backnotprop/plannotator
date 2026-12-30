/**
 * Who runs a `plannotator inbox projects|threads` change, as the Inbox records it (`by`):
 * - a session the shell names, or `--session`: that agent;
 * - a shell an agent marks without naming a session (CLAUDECODE, GEMINI_CLI, CURSOR_AGENT…, `inboxShellAgentOf`): that agent;
 * - no agent's mark: `terminal`, which the thread says as "from the command line". A change by command is never the
 *   person's (who types it cannot be told from an agent that marks its shells with nothing), here or on a linked computer.
 */
import { inboxCallerOf, inboxShellAgentOf } from "../inbox-call-command";

export type CommandCaller = { ok: true; by: Record<string, string | true> } | { ok: false; code: string; message: string; usage?: boolean };

export function commandCallerOf(session: string | null, env: Record<string, string | undefined>): CommandCaller {
  const found = inboxCallerOf(session, env);
  if (!found.ok) return found;
  const agent = found.caller ?? inboxShellAgentOf(env);
  if (agent) return { ok: true, by: Object.fromEntries(Object.entries({ host: agent.host, session: "session" in agent ? agent.session : undefined, name: agent.name }).filter((entry): entry is [string, string] => typeof entry[1] === "string")) };
  return { ok: true, by: { terminal: true } };
}


/**
 * Names the OpenCode session to a `plannotator inbox` or `plannotator card` command its agent runs in the shell, as the
 * Claude Code mod does (`PLANNOTATOR_SESSION_TAG=<host>:<session>`). OpenCode exports no session to its shells, so
 * `plannotator inbox coordinator …` there was refused (`session_unknown`) and OpenCode could not be a coordinator.
 *
 * OpenCode 2 says the two halves apart: `tool.execute.before` has the session and the command, `shell.create.before`
 * has the command and the new shell's env. They are matched by the command's text. One server runs many sessions at
 * once (the Inbox's shared server), so when two sessions wait to run the same command nothing is set: the command then
 * asks for `--session`, where a wrong name would act as another agent.
 *
 * Only these commands are touched: a tag in every shell would also reach an agent started from one, and name this
 * session as that agent's.
 */
import { OPENCODE_INBOX_HOST } from "./inbox";

/** `plannotator`, by name or path, then the part that reads who is calling. */
const NAMES_CALLER = /\bplannotator["']?\s+(?:inbox|card)\b/;
/** Commands kept while they wait for their shell (one whose end was never said goes as newer ones come). */
const KEPT = 200;

type Hook = (name: string, callback: (event: Record<string, unknown>) => Promise<void> | void) => Promise<unknown>;

/** The OpenCode 2 domains this needs, probed: older hosts lack them. */
export interface ShellSessionContext {
  tool?: { hook?: unknown };
  shell?: { hook?: unknown };
}

/** Registers both hooks; false, with nothing registered, on an OpenCode without them. */
export async function registerShellSession(ctx: ShellSessionContext, rootOf: (sessionID: string) => Promise<string>): Promise<boolean> {
  const { tool, shell } = ctx;
  if (typeof tool?.hook !== "function" || typeof shell?.hook !== "function") return false;
  const onTool = tool.hook.bind(tool) as Hook;
  const onShell = shell.hook.bind(shell) as Hook;
  /** Tool call id → the session that made it and its command, until its shell starts or the call ends. */
  const waiting = new Map<string, { session: string; command: string }>();

  await onTool("execute.before", ({ id, sessionID, input }) => {
    const command = input && typeof input === "object" ? Reflect.get(input, "command") : undefined;
    if (typeof id !== "string" || typeof sessionID !== "string" || typeof command !== "string" || !NAMES_CALLER.test(command)) return;
    waiting.set(id, { session: sessionID, command });
    if (waiting.size > KEPT) waiting.delete(waiting.keys().next().value!);
  });
  await onTool("execute.after", ({ id }) => {
    waiting.delete(id as string);
  });
  await onShell("create.before", async (event) => {
    const matches = [...waiting].filter(([, call]) => call.command === event.command);
    if (matches.length === 0) return;
    // A subagent's command is its root session's, as its tool calls are.
    const roots = new Set(await Promise.all(matches.map(([, call]) => rootOf(call.session))));
    if (roots.size !== 1) return;
    waiting.delete(matches[0]![0]);
    (event.env as Record<string, string | undefined>).PLANNOTATOR_SESSION_TAG = `${OPENCODE_INBOX_HOST}:${[...roots][0]}`;
  });
  return true;
}

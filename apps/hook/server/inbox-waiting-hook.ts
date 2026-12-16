/**
 * `plannotator inbox waiting-hook`: the Stop hook of a Claude Code session the Inbox launched (its own settings file
 * runs it, `async`, so it never holds a turn's end). Claude Code's Stop input says which background work the turn left
 * running (`background_tasks`); this hands the list to the Inbox once, with the launch's key, for "Waiting on …"
 * (docs/agent-guides/inbox-launch.md, "Waiting on background work").
 *
 * Not a hook of the Claude Code plugin: under an organization's guard plugin each classic hook there prints a "hook was
 * skipped" line in the session (#2243).
 *
 * Never any output, never a retry: the next turn's end says the whole list again.
 */
import { readInboxRegistry } from "@plannotator/shared/inbox/registry";

export const WAITING_HOOK_TIMEOUT_MS = 5_000;
/** A job's words as sent: the row shows fewer. Every job is sent, so the row's count is right. */
const WHAT_MAX = 300;

export interface WaitingHookDeps {
  stdin: string;
  env: Readonly<Record<string, string | undefined>>;
  dataDir: string;
  /** When Claude Code started this hook, as its turn ended: async hooks may post out of order, and the Inbox keeps the newest. */
  at: number;
  fetch?: typeof fetch;
  registry?: () => { port: number; token: string } | null;
}

/** Each job by its own description, else its command. Null when Claude Code does not say (an older one has no such field). */
export function waitingJobsOf(tasks: unknown): { id: string; what: string }[] | null {
  if (!Array.isArray(tasks)) return null;
  const said = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  return tasks
    .map((task) => ({ id: said(task?.id), what: (said(task?.description) || said(task?.command)).slice(0, WHAT_MAX) }))
    .filter((job) => job.id && job.what);
}

export async function sendWaiting(deps: WaitingHookDeps): Promise<void> {
  const launchId = deps.env.PLANNOTATOR_LAUNCH;
  const key = deps.env.PLANNOTATOR_LAUNCH_KEY;
  if (!launchId || !/^lch_[0-9A-HJKMNP-TV-Z]{26}$/.test(launchId) || !key) return;
  const event = JSON.parse(deps.stdin) as { background_tasks?: unknown } | null;
  const jobs = waitingJobsOf(event?.background_tasks);
  const entry = (deps.registry ?? (() => readInboxRegistry(deps.dataDir)))();
  if (!jobs || !entry) return;
  await (deps.fetch ?? fetch)(`http://127.0.0.1:${entry.port}/api/inbox/launch/${launchId}/waiting`, {
    method: "POST",
    headers: { authorization: `Bearer ${entry.token}`, "content-type": "application/json" },
    body: JSON.stringify({ key, jobs, at: deps.at }),
    signal: AbortSignal.timeout(WAITING_HOOK_TIMEOUT_MS),
  });
}

/** The subcommand: stdin in, nothing out, exit 0 always. */
export async function runWaitingHook(dataDir: string): Promise<never> {
  try {
    await sendWaiting({ stdin: await new Response(Bun.stdin.stream()).text(), env: process.env, dataDir, at: Math.floor(performance.timeOrigin) });
  } catch {
    // The Inbox is down or restarting: the next turn's end says it again.
  }
  process.exit(0);
}

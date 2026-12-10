/**
 * `plannotator inbox assistant <ticket> (--thread <id> | --session <id> | --agent <agent> --project <id>) --why "<line>"`
 * `plannotator inbox assistant <ticket> --done`
 *
 * The Inbox assistant's one decision (packages/server/inbox-assistant-router.ts): a thin client over
 * `POST /api/inbox/assistant/decide`. Only the agent the Inbox started as the assistant is told of it, in its prompt;
 * it is in no help text. Completely inert (never starts the Inbox) while the experimental switch `assistant` is off.
 */
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 60_000;
const USAGE = 'Usage: plannotator inbox assistant <ticket> (--thread <id> | --session <id> | --agent <agent> --project <id>) --why "<one short line>", or <ticket> --done';

export function parseAssistantCommand(argv: readonly string[]): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const body: Record<string, unknown> = {};
  const valued = new Set(["thread", "session", "agent", "project", "why"]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--done") {
      body.done = true;
      continue;
    }
    const m = /^--([a-z]+)(?:=(.*))?$/s.exec(arg);
    if (m && valued.has(m[1]!)) {
      const value = m[2] ?? argv[++i];
      if (value === undefined) return { ok: false, error: `--${m[1]} needs a value.` };
      body[m[1]!] = value;
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, error: `Unknown option: ${arg}` };
    if (body.ticket !== undefined) return { ok: false, error: `Unexpected argument: ${arg}` };
    body.ticket = arg.trim();
  }
  if (!body.ticket) return { ok: false, error: "Expected the ticket first." };
  if (body.done === true) return { ok: true, body: { ticket: body.ticket, done: true } };
  if (typeof body.why !== "string" || !body.why.trim()) return { ok: false, error: '--why "<one short line>" is required.' };
  const places = [body.thread !== undefined, body.session !== undefined, body.agent !== undefined || body.project !== undefined].filter(Boolean).length;
  if (places !== 1) return { ok: false, error: "Give exactly one place: --thread, --session, or --agent with --project." };
  if ((body.agent === undefined) !== (body.project === undefined)) return { ok: false, error: "--agent and --project go together." };
  return { ok: true, body };
}

export async function runInboxAssistantCommand(
  argv: readonly string[],
  deps: { ensureRunning: () => Promise<InboxRegistryEntry>; on?: () => boolean; fetchRoute?: InboxRouteFetch; out?: (text: string) => void | Promise<void>; err?: (text: string) => void },
): Promise<number> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  if (!(deps.on ?? (() => resolveExperimental(loadConfig({ quiet: true }), "assistant")))()) {
    err("assistant_off: The Inbox assistant is off on this computer.\n");
    return 1;
  }
  const parsed = parseAssistantCommand(argv);
  if (!parsed.ok) {
    err(`usage: ${parsed.error}\n${USAGE}\n`);
    return 2;
  }
  let route = deps.fetchRoute;
  if (!route) {
    try {
      route = localRouteFetch((await deps.ensureRunning()).port, REQUEST_TIMEOUT_MS);
    } catch (error) {
      err(`inbox_not_running: ${inboxEnsureFailedWords(error)}\n`);
      return 1;
    }
  }
  try {
    const response = await route("/api/inbox/assistant/decide", { method: "POST", body: JSON.stringify(parsed.body) });
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.status !== 200 || typeof json?.text !== "string") {
      err(`${typeof json?.code === "string" ? json.code : "inbox_error"}: ${typeof json?.error === "string" ? json.error : `The Inbox answered ${response.status}.`}\n`);
      return 1;
    }
    await out(`${json.text}\n`);
    // The pick did not work (the message went to the person instead): said, and not a success.
    return json.placed === false ? 1 : 0;
  } catch (error) {
    err(`inbox_no_answer: Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

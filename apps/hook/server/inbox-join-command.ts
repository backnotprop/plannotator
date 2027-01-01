/**
 * `plannotator inbox join [<name>]`: an agent joins another of the person's Inboxes, or lists them. A thin client over
 * `POST /api/inbox/join` (packages/server/inbox-agent-inboxes.ts) on this computer, or through the agent door for a
 * paired cloud agent. With one Inbox there is no such command (null): the caller goes on as for an unknown word.
 *
 * stdout: the answer's text (`--json`: the whole answer), nothing on failure. Exit 0 ok, 1 refused or no Inbox
 * (`<code>: <message>` on stderr), 2 bad usage.
 */
import { loadConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { CARD_INBOX_DESCRIPTION, INBOX_FIELD_DESCRIPTION, JOIN_DESCRIPTION } from "@plannotator/shared/inbox/agent-inbox-words";
import { inboxNamesIn } from "@plannotator/shared/inbox/inboxes";
import { inboxEnsureFailedWords, type InboxRegistryEntry } from "@plannotator/shared/inbox/registry";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { hasHelpFlag } from "./cli";
import { inboxCallerOf, inboxPairedRouteFetch, inboxShellAgentOf } from "./inbox-call-command";
import { inboxProjectFolderFor, inboxSessionProjectFromEnv, inboxShellSessionFromEnv } from "./inbox-mcp-shim";
import { localRouteFetch, type InboxRouteFetch } from "./inbox-route-fetch";
import { writeWholeToStdout } from "./write-whole-stdout";

const REQUEST_TIMEOUT_MS = 30_000;

/** Whether the person keeps several Inboxes on this computer, read from its files: asking starts no Inbox. */
export function severalInboxesHere(config: PlannotatorConfig = loadConfig({ quiet: true })): boolean {
  return config.inboxMultipleInboxes !== false && inboxNamesIn(inboxDir(getPlannotatorDataDir())).length > 1;
}

const USAGE = [
  "Usage:",
  "  plannotator inbox join [<name>] [--json] [--session <id>]",
  "",
  JOIN_DESCRIPTION,
  "",
  "--session <id>: as for 'plannotator inbox call'.",
].join("\n");

/** The section of `plannotator inbox --help`, while there are several. */
export const inboxJoinHelpSection = (self: string, board: boolean): readonly string[] => [
  "## The person's several Inboxes",
  "",
  "```text",
  `${self} inbox join [<name>]`,
  "```",
  "",
  JOIN_DESCRIPTION,
  "",
  `- \`send_message\` takes \`inbox\`: ${INBOX_FIELD_DESCRIPTION}`,
  ...(board ? [`- \`card\` create takes \`inbox\` (\`plannotator card create --inbox <name>\`): ${CARD_INBOX_DESCRIPTION}`] : []),
];

export interface JoinCommandDeps {
  cwd: string;
  env: Record<string, string | undefined>;
  ensureRunning: () => Promise<InboxRegistryEntry>;
  askAiChild?: boolean;
  out?: (text: string) => void | Promise<void>;
  err?: (text: string) => void;
  /** Tests: the paired call's route. */
  fetchRoute?: InboxRouteFetch;
}

type Parsed = { name?: string; session: string | null; json: boolean; error?: string };

function parse(argv: readonly string[]): Parsed {
  const parsed: Parsed = { session: null, json: false };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") parsed.json = true;
    else if (arg === "--session") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) return { ...parsed, error: "--session takes a value." };
      parsed.session = value;
    } else if (arg.startsWith("--")) return { ...parsed, error: `Unknown inbox join option: ${arg}.` };
    else words.push(arg);
  }
  if (words.length > 1) return { ...parsed, error: "inbox join takes one name (quote a name with spaces)." };
  return words[0]?.trim() ? { ...parsed, name: words[0] } : parsed;
}

/** Resolves to the exit code; null while there is one Inbox. */
export async function runInboxJoinCommand(argv: readonly string[], deps: JoinCommandDeps): Promise<number | null> {
  const out = deps.out ?? writeWholeToStdout;
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const refused = (code: string, message: string, exit = 1) => {
    err(`${code}: ${message}\n`);
    return exit;
  };
  const paired = !!deps.env.PLANNOTATOR_PAIRING;
  if (!paired && !severalInboxesHere()) return null;
  const help = hasHelpFlag([...argv]);
  const parsed = help ? parse([]) : parse(argv);
  if (deps.askAiChild) return refused("inbox_off", "The Plannotator Inbox is off in an agent that Plannotator's Ask AI started.");
  const body: Record<string, unknown> = parsed.name === undefined || parsed.error || (paired && parsed.session !== null) ? {} : { name: parsed.name };
  let route: InboxRouteFetch;
  if (paired) {
    const door = deps.fetchRoute ?? inboxPairedRouteFetch({ env: deps.env });
    if ("code" in door) return refused(String(door.code), String(door.message));
    route = door;
  } else {
    if (help) {
      await out(`${USAGE}\n`);
      return 0;
    }
    if (parsed.error) {
      err(`usage: ${parsed.error}\n${USAGE}\n`);
      return 2;
    }
    const caller = inboxCallerOf(parsed.session, deps.env);
    if (!caller.ok) return refused(caller.code, caller.message, caller.usage ? 2 : 1);
    if (!caller.caller) {
      const shell = inboxShellAgentOf(deps.env);
      return refused("session_unknown", `This shell names no agent session${shell ? ` of ${shell.name}` : ""}: pass --session <id> (your agent's session id).`);
    }
    const shellSession = inboxShellSessionFromEnv(deps.env);
    body.by = caller.caller;
    if (parsed.session !== null && caller.caller.session !== shellSession?.session) body.session_typed = true;
    body.folder = inboxProjectFolderFor(inboxSessionProjectFromEnv(deps.env), shellSession, deps.cwd);
    try {
      route = localRouteFetch((await deps.ensureRunning()).port, REQUEST_TIMEOUT_MS);
    } catch (error) {
      return refused("inbox_not_running", inboxEnsureFailedWords(error));
    }
  }
  let answer: { status: number; json: Record<string, unknown> | null };
  try {
    const response = await route("/api/inbox/join", { method: "POST", body: JSON.stringify(body) });
    answer = { status: response.status, json: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (error) {
    return refused("inbox_no_answer", `Plannotator Inbox did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  // One Inbox there, or a Plannotator from before this command.
  if ((answer.status === 404 && answer.json?.code !== "inbox_not_found") || (answer.status === 502 && String(answer.json?.error).startsWith("method, path:"))) return null;
  if (paired && (help || parsed.error || parsed.session !== null)) {
    if (help) await out(`${USAGE}\n`);
    else err(`usage: ${parsed.error ?? "--session is not taken with PLANNOTATOR_PAIRING: the pairing names the agent."}\n${USAGE}\n`);
    return help ? 0 : 2;
  }
  if (answer.status !== 200 || typeof answer.json?.text !== "string") {
    return refused(typeof answer.json?.code === "string" ? answer.json.code : "inbox_error", typeof answer.json?.error === "string" ? answer.json.error : `The Inbox answered ${answer.status}. Nothing changed.`);
  }
  await out(parsed.json ? `${JSON.stringify(answer.json)}\n` : `${answer.json.text}\n`);
  return 0;
}

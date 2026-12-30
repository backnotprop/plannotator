/**
 * The Antigravity wake: the person's reply, message or tag for an Antigravity
 * conversation goes into it through Antigravity's own agent API,
 * `agentapi send-message <conversation id> <text>` (agy CLI 1.5.9, App
 * 2.32.1). An idle conversation starts a turn with it at once; a running turn
 * reads it at its next step. It lands as a system message, never as the
 * person's typing, and nothing runs inside the conversation, so it never makes
 * the conversation busy.
 *
 * The conversation comes from its MCP calls (`_meta`, packages/core/
 * inbox-antigravity.ts). The language server that holds it and its token come
 * from:
 *  - the App's and the IDE's own hub file, `~/.gemini/antigravity/daemon/
 *    hub_<port>.json` and `~/.gemini/antigravity-ide/daemon/…` (pid, port,
 *    token; read at each send, so an App restart is followed);
 *  - the CLI's own server file, `~/.gemini/antigravity-cli/daemon/
 *    cli_<port>.json`, of the one agy that has the conversation open
 *    (inbox-antigravity-open.ts), with no step for the agent;
 *  - for an older agy, which writes no such file, the hand-over the agent wrote with
 *    `plannotator inbox antigravity` (inbox/antigravity/links/<id>.json, 0600;
 *    apps/hook/server/inbox-antigravity-command.ts). It lasts as long as that
 *    agy process. It is read at each lookup and send through the one checked
 *    reader (inbox-antigravity-link-file.ts: this user's private plain file,
 *    no link, named for its conversation, loopback, well-formed token); a
 *    file that fails is no hand-over. A valid hand-over also lists its
 *    conversation before any call (inbox-antigravity-handovers.ts:
 *    `noteHandover`, `ended`).
 * Before a send the server is asked for the conversation
 * (`get-conversation-metadata`): `send-message` answers 0 for any id, even one
 * no conversation has, so its exit says nothing on its own.
 *
 *  - every call is a new message (no dedupe), so each item is claimed once on
 *    disk (`inbox/antigravity-wake/<item id>.<conversation>/`, mkdir before the
 *    call) and never sent twice, across restarts too;
 *  - exit 0 after the conversation was found is delivered;
 *  - a call whose outcome is not known (it ran out of time, the Inbox stopped
 *    while it ran, an answer that is not one of the known refusals) is read
 *    back from the conversation's transcript, where each received message is
 *    a step with its text: found is delivered, else it stays claimed and the
 *    window says it is saved for the agent's next read;
 *  - a refusal that sent nothing (no server there, a token it no longer
 *    takes) is tried again on the next look; a CLI hand-over whose agy is gone
 *    is ended, and the conversation is alive again when it hands over again
 *    or calls the Inbox;
 *  - while a reply waits on a server that is not there (the App closed, a CLI
 *    conversation that has not handed over), the hub files and hand-overs are
 *    looked at again every few seconds, files only;
 *  - a conversation the servers answer they do not have is asked for again
 *    only after a wait that doubles (15 s up to 5 min), or at once when a hub
 *    file or a hand-over changes; its reply keeps waiting. A conversation's
 *    calls ask at most once per 15 s;
 *  - a hand-over whose agy is gone (its pid, else its port) is removed on each
 *    pass (packages/shared/inbox/antigravity-links.ts).
 *
 * The token never leaves this module but for the title's read
 * (inbox-antigravity-title.ts, its one request header): it is passed in the
 * environment of the one `agentapi` run, never in an argument, a log line, an
 * event or a store record.
 */

import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, win32 } from "node:path";
import { withoutAntigravityEnv } from "@plannotator/ai/providers/ask-ai-env";
import {
  INBOX_ANTIGRAVITY_DATA_DIRS,
  INBOX_ANTIGRAVITY_HOST,
  INBOX_ANTIGRAVITY_LINKS_FOLDER,
  antigravityCallNamesConversation,
  antigravityConversationOfCall,
  antigravityLoopbackAddress,
  antigravityPrintRun,
  isAntigravityConversationId,
  isAntigravityToken,
  type InboxAntigravityProduct,
  type InboxMessage,
} from "@plannotator/core/inbox-types";
import { readAntigravityLinkFile } from "./inbox-antigravity-link-file";
import type { AntigravityOpen } from "./inbox-antigravity-open";
import { antigravityPidAlive, pruneAntigravityLinks } from "@plannotator/shared/inbox/antigravity-links";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { agentHomeAllowed, type AgentEnvironment, type AgentRunResult } from "./inbox-agents";
import { codexQueueMessage } from "./inbox-codex-wake";
import { createAntigravityTitles, type AntigravityNames } from "./inbox-antigravity-title";
import { ghostTagUnsettled } from "./inbox-wake-claims";
import { createWakeWaits, nextWakeRetry, sendInOrder, stillOwed, type WakeRetry } from "./inbox-wake-order";
import { createWakeRetryClock } from "./inbox-wake-retry-clock";

/** One `agentapi` call may take this long. */
export const INBOX_ANTIGRAVITY_SEND_TIMEOUT_MS = 30_000;
/** How long an agent's send_message waits to learn whether its conversation can be reached. */
const LOOKUP_TIMEOUT_MS = 3_000;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** While a reply waits on a server that is not there, how often the hub files and hand-overs are looked at. */
const WAIT_CHECK_MS = 5_000;
/** How long a lookup's answer stands for a conversation's own calls (each Inbox tool call asks whether it is woken). */
const LOOKUP_FRESH_MS = 15_000;
/** A conversation the servers answer they do not have: asked for again after this, doubling up to the max. */
const MISSING_FIRST_MS = 15_000;
const MISSING_MAX_MS = 5 * 60_000;
/** The most of a transcript read back (its end): a received message is a recent step. */
const TRANSCRIPT_TAIL_BYTES = 16 * 1024 * 1024;

/** The App's own agent API client (macOS), used when no product wrote its `bin/agentapi`. */
export const INBOX_ANTIGRAVITY_APP_CLIENT = "/Applications/Antigravity.app/Contents/Resources/bin/language_server";

/** The folder of claims under `inbox/`. */
const WAKE_DIR = "antigravity-wake";

/** A server that holds conversations, with its token. */
interface Server {
  address: string;
  token: string;
  via: "hub" | "link" | "cli";
  product: InboxAntigravityProduct;
}

type Asked = "found" | "absent" | "refused" | "unreachable";

/** A refusal that sent nothing: no server there, or a token it does not take. */
export const ANTIGRAVITY_NOT_SENT = /connection refused|ANTIGRAVITY_LS_ADDRESS is not set|Unauthenticated|missing CSRF|invalid CSRF|no such host/i;
export const ANTIGRAVITY_NOT_FOUND = /NotFound|not_found|trajectory not found/i;

/** What `agentapi` printed: its JSON answer, or null. */
export function antigravityAgentApiAnswer(stdout: string): { response?: Record<string, unknown>; error?: unknown } | null {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { response?: Record<string, unknown>; error?: unknown })
      : null;
  } catch {
    return null;
  }
}

/**
 * Antigravity on Windows writes a two-line `bin/agentapi.bat` forwarding `%*` to
 * `"<install>\resources\bin\language_server.exe" agentapi %*`. Spawning a `.bat`/`.cmd`
 * through `cmd.exe` cannot carry multi-line `send-message` text (and `planAgentJobSpawn`
 * refuses it as unsafe). When the shim is a plain single-line wrapper around an existing
 * absolute `.exe`, return that native binary and its fixed leading subcommand directly so
 * `environment.run` spawns it without `cmd.exe`.
 */
export function unwrapWindowsAgentApiShim(
  shimPath: string,
  exists: (path: string) => boolean = existsSync,
  readText: (path: string) => string = (path) => readFileSync(path, "utf8"),
): string[] | null {
  if (!/\.(?:bat|cmd)$/i.test(shimPath)) return null;
  let text: string;
  try {
    text = readText(shimPath);
  } catch {
    return null;
  }
  if (text.length > 8192) return null;
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^@?echo\s+off$/i.test(line) && !/^rem(?:\s|$)/i.test(line) && !line.startsWith("::") && !/^@?(?:setlocal|endlocal)\b/i.test(line));
  if (lines.length !== 1) return null;
  const line = lines[0]!.replace(/^@/, "").replace(/^call\s+/i, "").trim();
  const match = /^(?:"([^"\r\n]+\.exe)"|([^\s"\r\n]+\.exe))(?:\s+(agentapi))?\s+%\*$/i.exec(line);
  if (!match) return null;
  const exe = match[1] ?? match[2];
  if (!exe || (!isAbsolute(exe) && !win32.isAbsolute(exe)) || !exists(exe)) return null;
  return match[3] ? [exe, match[3]] : [exe];
}

/** The end of a file, as text (at most `max` bytes); null when it cannot be read. */
export function readAntigravityFileTail(path: string, max: number): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, max);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, stat.size - length);
    return buffer.toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Default native App language-server locations, used when no product wrote `bin/agentapi`. */
function defaultAntigravityAppClients(environment: Pick<AgentEnvironment, "platform" | "homeDir" | "env">): string[] {
  if (process.env.PLANNOTATOR_TEST_SANDBOX) return [];
  if (environment.platform === "darwin") return [INBOX_ANTIGRAVITY_APP_CLIENT];
  if (environment.platform === "win32") {
    const localAppData =
      Object.entries(environment.env).find(([key, value]) => key.toLowerCase() === "localappdata" && value?.trim())?.[1]?.trim() ||
      join(environment.homeDir, "AppData", "Local");
    return [join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe")];
  }
  return [];
}

/**
 * Locate the `agentapi` argv prefix for an Antigravity installation: optional
 * `ANTIGRAVITY_AGENTAPI_EXE`, then product `bin/agentapi` shims (unwrapping
 * Windows `.bat`/`.cmd` wrappers), then `agy` on PATH / `~/.local/bin/agy`,
 * then the App's `language_server` binary.
 */
export function findAntigravityAgentApiClient(
  environment: Pick<AgentEnvironment, "platform" | "homeDir" | "env" | "which">,
  options: {
    product?: InboxAntigravityProduct | null;
    dataDir?: string;
    agentApiExe?: string;
    appClients?: readonly string[];
    exists?: (path: string) => boolean;
  } = {},
): string[] | null {
  const exists = options.exists ?? existsSync;
  const homeOk = agentHomeAllowed(environment);
  const gemini = join(environment.homeDir, ".gemini");
  const isWinBatch = (path: string) => environment.platform === "win32" && /\.(?:bat|cmd)$/i.test(path);

  if (options.agentApiExe && exists(options.agentApiExe)) {
    if (isWinBatch(options.agentApiExe)) {
      const unwrapped = unwrapWindowsAgentApiShim(options.agentApiExe, exists);
      if (unwrapped) return unwrapped;
    } else {
      const base = basename(options.agentApiExe).toLowerCase();
      return base === "agentapi" || base === "agentapi.exe"
        ? [options.agentApiExe]
        : [options.agentApiExe, "agentapi"];
    }
  }

  const shims = environment.platform === "win32" ? ["agentapi.exe", "agentapi.cmd", "agentapi.bat"] : ["agentapi"];
  const productOrder: InboxAntigravityProduct[] = options.product
    ? [options.product, ...(["cli", "app", "ide"] as const).filter((p) => p !== options.product)]
    : ["cli", "app", "ide"];
  const dirs = [
    ...(options.dataDir ? [options.dataDir] : []),
    ...(homeOk
      ? productOrder.map((p) => join(gemini, INBOX_ANTIGRAVITY_DATA_DIRS[p])).filter((d) => d !== options.dataDir)
      : []),
  ];
  let batchFallback: string[] | null = null;
  for (const dir of dirs) {
    for (const name of shims) {
      const path = join(dir, "bin", name);
      if (!exists(path)) continue;
      if (environment.platform === "win32") {
        if (isWinBatch(path)) {
          const unwrapped = unwrapWindowsAgentApiShim(path, exists);
          if (unwrapped) return unwrapped;
          batchFallback ??= [path];
          continue;
        }
        return [path];
      }
      return ["/bin/sh", path];
    }
  }

  const agy =
    environment.which("agy") ??
    (homeOk ? [join(environment.homeDir, ".local", "bin", "agy")].find((path) => exists(path)) ?? null : null);
  if (agy) {
    if (isWinBatch(agy)) {
      const unwrapped = unwrapWindowsAgentApiShim(agy, exists);
      if (unwrapped) {
        return unwrapped[unwrapped.length - 1]?.toLowerCase() === "agentapi" ? unwrapped : [...unwrapped, "agentapi"];
      }
      batchFallback ??= [agy, "agentapi"];
    } else {
      return [agy, "agentapi"];
    }
  }

  const apps = options.appClients ?? defaultAntigravityAppClients(environment);
  const app = apps.find((path) => exists(path));
  return app ? [app, "agentapi"] : batchFallback;
}

/**
 * Run an Antigravity `agentapi` subcommand against a loopback server, passing
 * the CSRF token only in the child environment. When `stripSessionEnv` is true,
 * strips inherited `ANTIGRAVITY_*` conversation variables so `send-message` is
 * never rejected as an invalid/foreign sender conversation.
 */
export function runAntigravityAgentApi(
  environment: Pick<AgentEnvironment, "platform" | "homeDir" | "env" | "which" | "run">,
  server: { address: string; token: string; product?: InboxAntigravityProduct | null; dataDir?: string; agentApiExe?: string },
  args: readonly string[],
  options: {
    timeoutMs: number;
    signal?: AbortSignal;
    appClients?: readonly string[];
    client?: readonly string[] | null;
    stripSessionEnv?: boolean;
  },
): Promise<AgentRunResult> {
  const client =
    options.client !== undefined
      ? options.client
      : findAntigravityAgentApiClient(environment, {
          product: server.product,
          dataDir: server.dataDir,
          agentApiExe: server.agentApiExe,
          appClients: options.appClients,
        });
  if (!client) return Promise.resolve({ exitCode: 127, timedOut: false, stdout: "", stderr: "no agentapi client" });
  const env: Record<string, string> = {};
  if (options.stripSessionEnv) {
    for (const [k, v] of Object.entries(withoutAntigravityEnv(environment.env))) {
      if (v !== undefined) env[k] = v;
    }
  }
  env.ANTIGRAVITY_LS_ADDRESS = server.address;
  env.ANTIGRAVITY_CSRF_TOKEN = server.token;
  return environment.run([...client, ...args], {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    cwd: environment.homeDir,
    env,
    ...(options.stripSessionEnv ? { cleanEnv: true } : {}),
  });
}

export interface InboxAntigravityWake {
  /** Whether a message from this host and session, sent by a call with this `_meta`, wakes it: a server that holds the conversation answers. */
  wakes(host: unknown, session: unknown, meta: unknown): Promise<boolean>;
  /** `alive` (a conversation a server holds), `dead` (its server is gone or no longer has it), null (not known). */
  status(session: string): "alive" | "dead" | null;
  /**
   * Why the last lookup of this conversation found no server: no agentapi client, its server does not have it, refused
   * the token, or did not answer in time. Null once a lookup found it (or none was made). For the hand-overs' debug log.
   */
  whyNotFound(session: string): "no_client" | "absent" | "refused" | "unreachable" | null;
  /** Whether the Inbox has heard of any conversation (it wrote, was written to, or called). */
  knowsAny(): boolean;
  /** Whether it has heard of this one, which is not a print run (`agy -p`) or one New message started. */
  knows(session: string): boolean;
  /** The conversation called an Inbox tool: it is there. */
  noteToolCall(session: string, meta: unknown): void;
  /**
   * An agy CLI conversation handed over (a valid hand-over file, inbox-antigravity-handovers.ts): its product is the
   * CLI (only agy hands over), so its lookup asks its hand-over's server. Nothing else: it is "there" (noteToolCall)
   * only once that lookup finds it.
   */
  noteHandover(session: string): void;
  /** Its hand-over ended (its agy exited, the file went or is no longer valid): ended until it hands over or calls again. */
  ended(session: string): void;
  /** A send whose outcome is not known and not found in the transcript: saved for the agent's next read. */
  uncertain(session: string, itemId: string): boolean;
  uncertainItems(session: string): string[];
  /**
   * Whether a reply waits only on this conversation's hand-over: its calls say it is an agy CLI conversation, not a
   * print run (`agy -p`), with no hand-over file and no server found for it. False again once it hands over. A
   * hand-over file that is there but cannot be reached now (no agent API client, a timeout) is not this: the person's
   * line is the plain saved one and the agent is not told to run the command again. The one rule for both: the
   * agent's results (`meta`: the call's own `_meta`, noted first) and the window's line.
   */
  linkNeeded(session: string, meta?: unknown): boolean;
  /** Whether this Inbox has an agent API client to run (the agents list's row). */
  canWake(): boolean;
  /**
   * The conversation's own title (inbox-antigravity-title.ts): from the server a lookup last found holding it, else
   * its product's files. Null when nothing could be read. Never throws.
   */
  title(session: string): Promise<AntigravityNames | null>;
  sweep(): Promise<void>;
  stop(): void;
}

export function createInboxAntigravityWake(options: {
  store: InboxStore;
  environment: AgentEnvironment;
  commandOf: (item: InboxMessage, session: string) => InboxReplyCommand;
  /** An item not to hand at all (a steps-only Tidy wake once steps are off: the server withdraws it). */
  skip?: (item: InboxMessage, session: string) => boolean;
  hold?: (session: string) => boolean;
  /** Sessions New message started (inbox-launch-antigravity.ts): their own host puts the person's items in, never agentapi. */
  startedHere?: (session: string) => boolean;
  now?: () => number;
  log?: (line: string) => void;
  sendTimeoutMs?: number;
  lookupTimeoutMs?: number;
  waitCheckMs?: number;
  /** The App's own client besides the products' `bin/agentapi`. Default: INBOX_ANTIGRAVITY_APP_CLIENT on macOS, never under the test sandbox. */
  appClients?: readonly string[];
  /** A lookup found a server holding the conversation (the Inbox reads its title then). */
  onFound?: (session: string) => void;
  /** How titles are read (tests: a stand-in fetch). */
  titles?: Parameters<typeof createAntigravityTitles>[0];
  /** This user's id, as the hand-over reader checks the file's owner against (tests). */
  uid?: number | null;
  /**
   * A CLI hand-over's server refused a lookup or a send: the hand-overs look again at once (inbox-antigravity-
   * handovers.ts re-checks each listed agy's pid and start time), so a reused pid drops its conversation.
   */
  linkRefused?: (session: string) => void;
  /** Which running agy has a CLI conversation open (inbox-antigravity-open.ts). Absent: only hand-overs reach the CLI. */
  open?: Pick<AntigravityOpen, "holds" | "serverOf" | "at">;
}): InboxAntigravityWake {
  const { store, environment } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => void process.stderr.write(`Inbox: ${line}\n`));
  const stopping = new AbortController();
  const claimRoot = join(store.dir, WAKE_DIR);
  const linksDir = join(store.dir, ...INBOX_ANTIGRAVITY_LINKS_FOLDER);
  const gemini = join(environment.homeDir, ".gemini");
  const dataDirOf = (product: InboxAntigravityProduct) => join(gemini, INBOX_ANTIGRAVITY_DATA_DIRS[product]);
  // A test run reads Antigravity's files only in a scratch home (never the person's real ~/.gemini).
  const homeOk = () => agentHomeAllowed(environment);
  const titles = createAntigravityTitles(options.titles);

  // ── The client ──
  const clientFor = (product: InboxAntigravityProduct | null): string[] | null =>
    findAntigravityAgentApiClient(environment, { product, appClients: options.appClients });
  const run = (server: Server, args: readonly string[], timeoutMs: number) =>
    runAntigravityAgentApi(environment, server, args, {
      timeoutMs,
      signal: stopping.signal,
      appClients: options.appClients,
    });

  // ── The servers ──
  const hubs = (product: "app" | "ide"): Server[] => {
    if (!homeOk()) return [];
    const dir = join(dataDirOf(product), "daemon");
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => /^hub_\d+\.json$/.test(name));
    } catch {
      return [];
    }
    const found: { server: Server; at: number }[] = [];
    for (const name of names) {
      try {
        const path = join(dir, name);
        const hub = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown; httpPort?: unknown; csrfToken?: unknown };
        const address = antigravityLoopbackAddress(`localhost:${hub.httpPort}`);
        // A file left by an earlier launch names a pid that is gone.
        if (!address || !isAntigravityToken(hub.csrfToken) || !antigravityPidAlive(hub.pid)) continue;
        found.push({ server: { address, token: hub.csrfToken, via: "hub", product }, at: statSync(path).mtimeMs });
      } catch {
        // Not a hub file this build reads.
      }
    }
    return found.sort((a, b) => b.at - a.at).map((one) => one.server);
  };
  const linkPath = (conversation: string) => join(linksDir, `${conversation.toLowerCase()}.json`);
  // Read afresh at every lookup and send, through the one checked reader (inbox-antigravity-link-file.ts): a file that
  // is not this user's private plain file, named for its conversation, with a loopback address and a well-formed
  // token, is no hand-over, so nothing is sent to the port and token it names.
  const linkOf = (conversation: string): Server | null => {
    const link = readAntigravityLinkFile(linksDir, `${conversation.toLowerCase()}.json`, { uid: options.uid });
    // Its agy has another conversation open now: a message there would run a turn nobody sees.
    if (!link || options.open?.at(conversation, link.handover.pid) === "elsewhere") return null;
    return { address: link.handover.address, token: link.token, via: "link", product: "cli" };
  };
  /** The files that say where servers are, as a value: a hand-over or an App launch changes it. */
  const serversMark = (): string => {
    const parts: string[] = [];
    try {
      for (const name of readdirSync(linksDir).sort()) parts.push(`${name}:${statSync(join(linksDir, name)).mtimeMs}`);
    } catch {
      // None yet.
    }
    if (homeOk()) {
      for (const product of ["cli", "app", "ide"] as const) {
        try {
          const daemon = join(dataDirOf(product), "daemon");
          for (const name of readdirSync(daemon).sort()) parts.push(`${product}/${name}:${statSync(join(daemon, name)).mtimeMs}`);
        } catch {
          // Not installed, or not running yet.
        }
      }
    }
    return parts.join("\n");
  };

  /** Conversations whose last call came from an agy print run: it ends after its turn, so no hand-over links it. */
  const printRuns = new Set<string>();
  /** What each conversation's calls said its product is. */
  const products = new Map<string, InboxAntigravityProduct>();
  /** The servers to ask. The agy that has it open is the only one when there is one, so a hand-over beside it is no second way in. */
  const candidates = async (conversation: string, again = false): Promise<{ servers: Server[]; unknown: boolean }> => {
    const product = products.get(conversation) ?? null;
    const open = (product === null || product === "cli") && !printRuns.has(conversation) ? ((await options.open?.serverOf(conversation, again)) ?? null) : null;
    if (open !== null && open !== "unknown") return { servers: [{ ...open, via: "cli", product: "cli" }], unknown: false };
    const link = product === null || product === "cli" ? linkOf(conversation) : null;
    const hubList = product === "cli" ? [] : product ? hubs(product) : [...hubs("app"), ...hubs("ide")];
    return { servers: [...(link ? [link] : []), ...hubList], unknown: open === "unknown" };
  };
  /** Why the last lookup found no server for a conversation (the hand-overs' debug-log line); gone once one is found. */
  const notFound = new Map<string, "no_client" | "absent" | "refused" | "unreachable">();
  const ask = async (server: Server, conversation: string, timeoutMs: number): Promise<Asked | "no_client"> => {
    // No agentapi client (no product `bin/agentapi`, no agy, no App): nothing was asked, as with a server not reached.
    if (!clientFor(server.product)) return "no_client";
    const said = await run(server, ["get-conversation-metadata", conversation], timeoutMs);
    if (said.timedOut) return "unreachable";
    const answer = antigravityAgentApiAnswer(said.stdout);
    if (said.exitCode === 0 && answer && !answer.error && answer.response && "conversationMetadata" in answer.response) return "found";
    const words = `${typeof answer?.error === "string" ? answer.error : ""} ${said.stderr}`;
    if (ANTIGRAVITY_NOT_FOUND.test(words)) return "absent";
    if (ANTIGRAVITY_NOT_SENT.test(words)) return "refused";
    return "unreachable";
  };
  /** The server that holds the conversation now, and whether a hand-over for it was refused (its agy is gone). */
  const find = async (conversation: string, timeoutMs: number): Promise<{ server: Server | null; linkGone: boolean; unreachable: boolean; unknown: boolean; asked: number }> => {
    let linkGone = false;
    const { servers, unknown } = await candidates(conversation);
    let unreachable = unknown;
    let count = 0;
    let why: "no_client" | "absent" | "refused" | "unreachable" = "unreachable";
    for (const server of servers) {
      count++;
      const asked = await ask(server, conversation, timeoutMs);
      if (asked === "found") {
        notFound.delete(conversation);
        return { server, linkGone: false, unreachable: false, unknown, asked: count };
      }
      if (server.via === "link" || count === 1) why = asked;
      if (asked === "no_client") {
        unreachable = true;
        continue;
      }
      if (server.via === "link" && asked !== "unreachable") linkGone = true;
      if (asked === "unreachable") unreachable = true;
    }
    notFound.set(conversation, why);
    while (notFound.size > 500) notFound.delete(notFound.keys().next().value as string);
    return { server: null, linkGone, unreachable, unknown, asked: count };
  };
  /** The server a lookup last found holding each conversation: its title is asked there. */
  const holder = new Map<string, Server>();
  /** The last lookup's answer per conversation, for its own calls (a short while, while the server files stay the same). */
  const recent = new Map<string, { at: number; mark: string; found: boolean; open: boolean }>();
  const openNow = (conversation: string) => options.open?.holds(conversation) === true;
  /** Conversations the servers answered they do not have: not asked again before `until` while the server files stay the same. */
  const missing = new Map<string, { until: number; wait: number; mark: string }>();
  const missingNow = (conversation: string): boolean => {
    const entry = missing.get(conversation);
    return !!entry && entry.until > now() && entry.mark === serversMark();
  };
  const lookup = async (conversation: string, timeoutMs: number) => {
    const where = await find(conversation, timeoutMs);
    const mark = serversMark();
    // A read that could not tell is no answer to go by for a while.
    if (!where.server && where.unknown) recent.delete(conversation);
    else recent.set(conversation, { at: now(), mark, found: !!where.server, open: openNow(conversation) });
    // Only the server this lookup found: an old port and token are never asked after a restart.
    holder.delete(conversation);
    if (where.server) {
      missing.delete(conversation);
      holder.set(conversation, where.server);
      while (holder.size > 500) holder.delete(holder.keys().next().value as string);
      try {
        options.onFound?.(conversation);
      } catch {}
    } else if (where.asked > 0 && !where.unreachable && !where.linkGone) {
      // Every server answered (no such conversation, or a token it does not take): back off until the files change.
      const before = missing.get(conversation);
      const wait = before && before.mark === mark ? Math.min(before.wait * 2, MISSING_MAX_MS) : MISSING_FIRST_MS;
      missing.set(conversation, { until: now() + wait, wait, mark });
    }
    return where;
  };

  // ── The sessions it wakes ──
  let swept: Set<string> | null = null;
  const sweptSessions = (): Set<string> =>
    (swept ??= new Set([...store.wakingSessionsOfHost(INBOX_ANTIGRAVITY_HOST), ...store.agentSessionsOfHost(INBOX_ANTIGRAVITY_HOST)].filter(isAntigravityConversationId)));
  const found = new Set<string>();
  const dead = new Set<string>();

  const wakesItem = (item: InboxMessage, session: string): boolean => {
    if (!store.isOwner(item, session)) return item.tags?.some((tag) => tag.session === session && tag.host === INBOX_ANTIGRAVITY_HOST && tag.wakes) ?? false;
    if (item.to) return item.to.host === INBOX_ANTIGRAVITY_HOST;
    const asked = item.reply_to ? store.message(item.reply_to) : null;
    // Only conversations the Inbox knows as Antigravity's are swept, so a message that names one but no host is its too.
    return asked?.author.kind === "agent" && (asked.author.host ?? INBOX_ANTIGRAVITY_HOST) === INBOX_ANTIGRAVITY_HOST && isAntigravityConversationId(asked.author.session);
  };

  // ── Claims: one folder per item and conversation, made before the call ──
  const keyOf = (itemId: string, session: string) => `${itemId}.${session}`;
  const claimDir = (key: string) => join(claimRoot, key);
  const claimed = new Set<string>();
  const inFlight = new Set<string>();
  /** Sent with an outcome not known, and not (yet) found in the transcript: never sent again. */
  const uncertain = new Map<string, InboxAntigravityProduct | null>();
  try {
    for (const name of readdirSync(claimRoot)) {
      const dot = name.indexOf(".");
      if (dot <= 0 || !isAntigravityConversationId(name.slice(dot + 1))) continue;
      claimed.add(name);
      // A claim left by an earlier run never finished its record: it may have gone, so it is read back, never sent again.
      let product: InboxAntigravityProduct | null = null;
      try {
        product = (JSON.parse(readFileSync(join(claimRoot, name, "state.json"), "utf8")) as { product?: InboxAntigravityProduct }).product ?? null;
      } catch {
        // Claimed before the server was known.
      }
      uncertain.set(name, product);
    }
  } catch {
    // No claims yet.
  }
  const dropClaim = (itemId: string, session: string) => {
    const key = keyOf(itemId, session);
    store.handover.giveBack(itemId, session);
    claimed.delete(key);
    uncertain.delete(key);
    rmSync(claimDir(key), { recursive: true, force: true });
  };
  const delivered = (itemId: string, session: string) => {
    try {
      store.recordDelivery(itemId, { host: INBOX_ANTIGRAVITY_HOST, session });
    } catch {
      // Gone, or no longer this session's.
    }
    dropClaim(itemId, session);
  };
  /** Whether the conversation's transcript holds a message naming this item (the wake text's first line names it). */
  const inTranscript = (itemId: string, session: string, product: InboxAntigravityProduct | null): boolean => {
    if (!homeOk()) return false;
    const productsToRead: InboxAntigravityProduct[] = product ? [product] : ["cli", "app", "ide"];
    for (const p of productsToRead) {
      const logs = join(dataDirOf(p), "brain", session, ".system_generated", "logs");
      for (const file of ["transcript_full.jsonl", "transcript.jsonl"]) {
        const text = readAntigravityFileTail(join(logs, file), TRANSCRIPT_TAIL_BYTES);
        if (text?.includes(`(${itemId})`)) return true;
      }
    }
    return false;
  };

  const linkRefused = (session: string) => {
    try {
      options.linkRefused?.(session);
    } catch {}
  };
  const retryAt = new Map<string, WakeRetry>();
  const waits = createWakeWaits(join(store.dir, "antigravity-wake-waits.json"));
  const failuresSaid = new Set<string>();
  const sayOnce = (line: string) => {
    if (failuresSaid.has(line)) return;
    failuresSaid.add(line);
    log(line);
  };
  const backOff = (key: string, reached = true) => {
    retryAt.set(key, nextWakeRetry(retryAt.get(key), now(), RETRY_FIRST_MS, RETRY_MAX_MS, reached));
  };
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const retryClock = createWakeRetryClock(now);
  const scheduleRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const delay = stopping.signal.aborted ? null : retryClock([...[...retryAt.values()].map((retry) => [retry, retry.at] as const), ...[...missing.values()].map((entry) => [entry, entry.until] as const)]);
    if (delay === null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void sweep();
    }, delay);
    (retryTimer as { unref?: () => void }).unref?.();
  };
  // A hand-over is written by another process and an App launch tells the Inbox nothing: while a reply waits on a
  // server that is not there, the files that name servers are looked at again, and a change sweeps.
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  const watchServers = (mark: string | null) => {
    if (waitTimer) clearTimeout(waitTimer);
    waitTimer = null;
    if (mark === null || stopping.signal.aborted) return;
    waitTimer = setTimeout(() => {
      waitTimer = null;
      if (serversMark() === mark) watchServers(mark);
      else void sweep();
    }, options.waitCheckMs ?? WAIT_CHECK_MS);
    (waitTimer as { unref?: () => void }).unref?.();
  };

  /**
   * One item: claimed, sent once, recorded. `done`: the session's next one may go; `waits`: this one goes later;
   * `absent`: so it does, once its server is there.
   */
  const deliverOne = async (item: InboxMessage, session: string): Promise<"done" | "waits" | "absent"> => {
    const id = store.deliveryIdOf(item, session);
    const key = keyOf(id, session);
    // Not there when last asked, and no server file has changed since: it waits (the files are watched meanwhile).
    if (missingNow(session)) return "absent";
    const where = await lookup(session, options.sendTimeoutMs ?? INBOX_ANTIGRAVITY_SEND_TIMEOUT_MS);
    if (!where.server) {
      if (where.unreachable) {
        backOff(key, false);
        return "waits";
      }
      if (where.linkGone) {
        // The agy that handed this conversation over is gone: ended until it hands over again (or calls the Inbox).
        if (!dead.has(session)) log(`Antigravity conversation ${session} is no longer running (its agy has exited); the reply waits in the Inbox.`);
        dead.add(session);
        found.delete(session);
        rmSync(linkPath(session), { force: true });
        linkRefused(session);
      }
      return "absent";
    }
    if (where.server.via !== "hub") {
      // The person may have switched that agy to another conversation since it was looked up.
      const still = await candidates(session, true);
      if (!still.servers.some((server) => server.address === where.server!.address)) {
        backOff(key, false);
        return "waits";
      }
    }
    found.add(session);
    dead.delete(session);
    if (id === item.id && !store.handover.hand(item, session, INBOX_ANTIGRAVITY_HOST)) return "done";
    try {
      mkdirSync(claimRoot, { recursive: true, mode: 0o700 });
      mkdirSync(claimDir(key));
    } catch {
      // Claimed already (another sweep, or before a restart).
      claimed.add(key);
      return "done";
    }
    claimed.add(key);
    inFlight.add(key);
    try {
      writeFileSync(join(claimDir(key), "state.json"), `${JSON.stringify({ product: where.server.product, at: new Date(now()).toISOString() })}\n`);
    } catch {
      // The claim folder alone still keeps it from a second send.
    }
    const text = codexQueueMessage(options.commandOf(item, session));
    const said = await run(where.server, ["send-message", session, text], options.sendTimeoutMs ?? INBOX_ANTIGRAVITY_SEND_TIMEOUT_MS);
    inFlight.delete(key);
    const answer = antigravityAgentApiAnswer(said.stdout);
    if (said.exitCode === 0 && answer && !answer.error && answer.response && "sendMessage" in answer.response) {
      retryAt.delete(key);
      delivered(id, session);
      return "done";
    }
    const words = `${typeof answer?.error === "string" ? answer.error : ""} ${said.stderr}`.split(where.server.token).join("…").trim().slice(0, 300);
    if (!said.timedOut && !stopping.signal.aborted && ANTIGRAVITY_NOT_SENT.test(words)) {
      // Nothing went: the server is not there or does not take the token now (a new launch). Looked at again later.
      dropClaim(id, session);
      backOff(key, false);
      if (where.server.via === "link") linkRefused(session);
      sayOnce(`Antigravity did not take a reply for conversation ${session} (${words.replace(/\s+/g, " ")}). Trying again later.`);
      return "waits";
    }
    if (!said.timedOut && !stopping.signal.aborted && ANTIGRAVITY_NOT_FOUND.test(words)) {
      dropClaim(id, session);
      dead.add(session);
      found.delete(session);
      log(`Antigravity no longer has conversation ${session}; the reply waits in the Inbox for the next agent.`);
      return "waits";
    }
    // Sent, and no answer that says what happened: read back, never sent again.
    if (inTranscript(id, session, where.server.product)) {
      delivered(id, session);
      return "done";
    }
    uncertain.set(key, where.server.product);
    log(`agentapi send-message for ${item.id} (conversation ${session}) ${said.timedOut ? "ran out of time" : "did not say it went"}; it is not sent again: the agent sees it when it reads the thread.`);
    return "done";
  };

  let sweeping: Promise<void> | null = null;
  let again = false;
  /** The conversations whose hand-over was found ended on this pass: ended here too. */
  const endLinks = async (): Promise<string[]> => {
    const ended = await pruneAntigravityLinks(linksDir);
    for (const session of ended) {
      recent.delete(session);
      if (!sweptSessions().has(session) || options.open?.holds(session)) continue;
      found.delete(session);
    }
    return ended;
  };
  const sweepOnce = async (): Promise<void> => {
    const ended = await endLinks();
    const sessions = sweptSessions();
    if (sessions.size === 0 && claimed.size === 0) return watchServers(null);
    const pending = store.pendingRepliesFor(sessions, { tags: true });
    const pendingKeys = new Set<string>();
    const work = new Map<string, InboxMessage[]>();
    for (const [session, items] of pending) {
      if (!isAntigravityConversationId(session) || options.startedHere?.(session)) continue;
      for (const item of items) {
        if (!wakesItem(item, session) || options.skip?.(item, session)) continue;
        const key = keyOf(store.deliveryIdOf(item, session), session);
        pendingKeys.add(key);
        if (options.hold?.(session)) {
          retryAt.delete(key);
          continue;
        }
        if (claimed.has(key)) continue;
        work.set(session, [...(work.get(session) ?? []), item]);
      }
    }
    // A claim whose item no longer waits (delivered, read, deleted) is done with; one in flight or transiently hidden is kept.
    for (const key of [...claimed]) {
      if (pendingKeys.has(key) || inFlight.has(key)) continue;
      const dot = key.indexOf(".");
      if (ghostTagUnsettled(store, key.slice(0, dot), key.slice(dot + 1))) continue;
      dropClaim(key.slice(0, dot), key.slice(dot + 1));
    }
    // An uncertain one that has since shown up in its transcript went.
    for (const [key, product] of [...uncertain]) {
      const dot = key.indexOf(".");
      if (inTranscript(key.slice(0, dot), key.slice(dot + 1), product)) delivered(key.slice(0, dot), key.slice(dot + 1));
    }
    for (const key of [...retryAt.keys()]) if (!pendingKeys.has(key)) retryAt.delete(key);
    waits.keep(pendingKeys);
    const waitingSessions = new Set(work.keys());
    for (const session of [...missing.keys()]) if (!waitingSessions.has(session)) missing.delete(session);
    for (const session of ended) {
      // An earlier launch's hand-over: the conversation is open in another agy now.
      if (!sessions.has(session) || options.open?.holds(session)) continue;
      if (waitingSessions.has(session) && !dead.has(session)) log(`Antigravity conversation ${session} is no longer running (its agy has exited); the reply waits in the Inbox.`);
      dead.add(session);
    }
    let waiting = false;
    for (const [session, items] of work) {
      const send = async (item: InboxMessage): Promise<boolean> => {
        const went = await deliverOne(item, session);
        if (went === "absent") waiting = true;
        return went === "done";
      };
      await sendInOrder(items, { session: true, retries: retryAt, waits, owed: stillOwed(store, session), keyOf: (item) => keyOf(store.deliveryIdOf(item, session), session), now, send, stopped: () => stopping.signal.aborted });
      if (stopping.signal.aborted) return;
    }
    scheduleRetry();
    watchServers(waiting ? serversMark() : null);
  };
  const sweep = (): Promise<void> => {
    if (stopping.signal.aborted) return Promise.resolve();
    if (sweeping) {
      again = true;
      return sweeping;
    }
    sweeping = (async () => {
      try {
        do {
          again = false;
          await sweepOnce();
        } while (again && !stopping.signal.aborted);
      } catch (error) {
        log(`the Antigravity wake could not run: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  };

  let sweepQueued = false;
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message") return;
    const message = line.record as InboxMessage;
    // An agent's words in a ghost thread (Swarm) are looked at as a person's tags are.
    if (message.author.kind === "agent" && !store.isGhostSay(message)) {
      if (message.author.host !== INBOX_ANTIGRAVITY_HOST || !isAntigravityConversationId(message.author.session)) return;
      sweptSessions().add(message.author.session);
    } else {
      if (message.to?.host === INBOX_ANTIGRAVITY_HOST) sweptSessions().add(message.to.session);
      for (const tag of message.tags ?? []) if (tag.host === INBOX_ANTIGRAVITY_HOST && tag.wakes) sweptSessions().add(tag.session);
    }
    if (sweptSessions().size === 0 || sweepQueued) return;
    sweepQueued = true;
    setTimeout(() => {
      sweepQueued = false;
      void sweep();
    }, 0);
  });
  void sweep();

  const remember = (session: string, meta: unknown) => {
    const call = antigravityConversationOfCall(meta);
    if (!call || call.conversation !== session) return;
    if (call.product) products.set(session, call.product);
    if (antigravityPrintRun(meta)) printRuns.add(session);
    else printRuns.delete(session);
  };

  const noteToolCall = (session: string, meta: unknown) => {
    if (!isAntigravityConversationId(session)) return;
    remember(session, meta);
    sweptSessions().add(session);
    dead.delete(session);
    // It called: a server holds it, so it is asked for again now.
    missing.delete(session);
    for (const key of [...retryAt.keys()]) if (key.endsWith(`.${session}`)) retryAt.delete(key);
    void sweep();
  };

  return {
    wakes: async (host, session, meta) => {
      if (host !== INBOX_ANTIGRAVITY_HOST || !isAntigravityConversationId(session) || options.startedHere?.(session)) return false;
      // A subagent's call, or a call that names another conversation, is not this conversation's own.
      if (antigravityCallNamesConversation(meta) && antigravityConversationOfCall(meta)?.conversation !== session) return false;
      remember(session, meta);
      // Asked a moment ago (its calls come in runs), or not there and not to be asked yet: that answer.
      const last = recent.get(session);
      if (last && now() - last.at < LOOKUP_FRESH_MS && last.mark === serversMark() && last.open === openNow(session)) return last.found && !dead.has(session);
      if (missingNow(session)) return false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), options.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS);
      });
      const looked = lookup(session, options.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS);
      looked.catch(() => {});
      const where = await Promise.race([looked, late]).finally(() => clearTimeout(timer));
      if (where === null) notFound.set(session, "unreachable");
      if (!where?.server) return false;
      found.add(session);
      dead.delete(session);
      return true;
    },
    status: (session) => (dead.has(session) ? "dead" : found.has(session) ? "alive" : null),
    whyNotFound: (session) => notFound.get(session) ?? null,
    noteToolCall,
    knowsAny: () => sweptSessions().size > 0,
    knows: (session) => sweptSessions().has(session) && !printRuns.has(session) && !options.startedHere?.(session),
    noteHandover: (session) => {
      // Only what the lookup needs: no dead, missing or retry state changes until the lookup finds it (then
      // antigravityHandoverAdmit calls noteToolCall).
      if (isAntigravityConversationId(session)) products.set(session, "cli");
    },
    ended: (session) => {
      if (!isAntigravityConversationId(session)) return;
      dead.add(session);
      found.delete(session);
      recent.delete(session);
    },
    uncertain: (session, itemId) => uncertain.has(keyOf(itemId, session)),
    uncertainItems: (session) => [...uncertain.keys()].filter((key) => key.endsWith(`.${session}`)).map((key) => key.slice(0, key.indexOf("."))),
    linkNeeded: (session, meta) => {
      if (meta !== undefined) remember(session, meta);
      // The hand-over file decides, not an earlier answer: another conversation's hand-over removes a dead one's file.
      return products.get(session) === "cli" && !printRuns.has(session) && !dead.has(session) && !options.open?.holds(session) && !existsSync(linkPath(session));
    },
    canWake: () => clientFor(null) !== null,
    title: async (session) => {
      if (!isAntigravityConversationId(session)) return null;
      const server = holder.get(session) ?? null;
      const product = products.get(session) ?? server?.product ?? null;
      const dirs = homeOk() ? (product ? [product] : (["cli", "app", "ide"] as const)).map(dataDirOf) : [];
      try {
        return await titles.titleOf(session, { server: server ? { address: server.address, token: server.token } : null, dataDirs: dirs });
      } catch {
        return null;
      }
    },
    sweep,
    stop: () => {
      stopping.abort();
      if (retryTimer) clearTimeout(retryTimer);
      if (waitTimer) clearTimeout(waitTimer);
      unsubscribe();
    },
  };
}

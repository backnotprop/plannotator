/**
 * `plannotator inbox antigravity`: an Antigravity CLI conversation hands its
 * agent API to the Inbox, so the person's replies start a turn in it.
 *
 * For an agy whose conversation the Inbox cannot see open by itself (packages/
 * server/inbox-antigravity-open.ts: Windows, or an older agy). There the agent
 * API (the language server's address and its CSRF token) is given only to the
 * commands its agent runs, not to its MCP servers or its hooks. So the agent runs this once per agy
 * launch, in its own shell. It writes `inbox/antigravity/links/<conversation
 * id>.json` in the Plannotator data folder (folder 0700, file 0600) and exits:
 * nothing keeps running in the conversation (packages/server/
 * inbox-antigravity-wake.ts reads the file). The file also names the folder it
 * ran in and, in a Rex pane, the pane (optional fields an older Inbox ignores),
 * and the running Inbox is told to look at it, so the conversation is listed
 * at once (packages/server/inbox-antigravity-handovers.ts).
 *
 * The token is a secret: it is written to that one file only, never printed.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { antigravityLoopbackAddress, INBOX_ANTIGRAVITY_DATA_DIRS, INBOX_ANTIGRAVITY_LINKS_FOLDER, isAntigravityConversationId, isAntigravityToken, type InboxAntigravityLink } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { pruneAntigravityLinks } from "@plannotator/shared/inbox/antigravity-links";
import { inboxPlaceFromEnv } from "@plannotator/shared/inbox/connection";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { notifyInboxOfAntigravityLink } from "./inbox-antigravity-notify";

export const INBOX_ANTIGRAVITY_USAGE = [
  "Usage: plannotator inbox antigravity",
  "",
  "Run inside an Antigravity CLI (agy) conversation, by its agent, once per agy launch.",
  "Hands this conversation's agent API to the Plannotator Inbox, so the person's replies start a turn here.",
  "The Antigravity App and IDE need no step: the Inbox reaches their conversations by itself.",
].join("\n");

/** Proposed words (agent-facing): the owner approves them word for word. */
export const INBOX_ANTIGRAVITY_LINKED_TEXT =
  "Done: the person's replies in the Plannotator Inbox now start a turn in this conversation while this agy runs. End your turn, or go on with other work; if a reply has not arrived when you next work, call read_thread with its thread_id.";
export const INBOX_ANTIGRAVITY_APP_TEXT =
  "Nothing to do: the Plannotator Inbox reaches this conversation by itself. The person's replies start a turn here.";
export const INBOX_ANTIGRAVITY_PRINT_TEXT =
  "This agy run (agy -p) ends after its turn, so the person's reply can't start a turn in it. Call read_thread with the thread_id later instead.";
export const INBOX_ANTIGRAVITY_OUTSIDE_TEXT =
  "Run this from a command your Antigravity agent runs: it needs the ANTIGRAVITY_* variables Antigravity gives those commands.";

/** A print-mode agy run among the arguments of an agy process (`-p`, `--print`, `--prompt`, with or without `=`). */
export function agyArgsPrint(args: readonly string[]): boolean {
  if (args.length === 0 || basename(args[0]!) !== "agy") return false;
  for (const arg of args.slice(1)) {
    if (arg === "--") return false;
    const flag = arg.split("=")[0]!;
    if (flag === "-p" || flag === "--print" || flag === "--prompt") return true;
  }
  return false;
}

/** A process above this one: its pid and its argv as `ps` gives it (split on spaces). */
export interface AgyAncestor {
  pid: number;
  args: string[];
}

/** The agy process this command runs under (the nearest `agy` above it), or null. */
export function agyPidOf(ancestors: readonly AgyAncestor[]): number | null {
  return ancestors.find((one) => one.args.length > 0 && basename(one.args[0]!) === "agy")?.pid ?? null;
}

/** One `ps` read of a process within `timeoutMs`: "<ppid> <command>", or null when `ps` failed or ran out of time. */
export type AgyPsRead = (pid: number, timeoutMs: number) => string | null;

/** Each `ps` call's time, and the whole walk's: the long-lived stdio shim asks while a tool call waits. */
export const AGY_PS_CALL_TIMEOUT_MS = 1000;
export const AGY_PS_WALK_MS = 2500;

const psRead: AgyPsRead = (pid, timeoutMs) => {
  // `-ww`: never cut the command to a width (procps cuts it to $COLUMNS when that is set and stdout is no tty).
  const run = spawnSync("ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8", timeout: timeoutMs, env: childEnv(), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  return run.error || run.status !== 0 ? null : run.stdout;
};

/**
 * The process tree above `startPid`, nearest first, up to 12 levels, each `ps` call and the whole walk bounded;
 * it stops early at the first one `stop` names. `failed`: a `ps` failed or ran out of time, or the walk did,
 * before it stopped.
 */
export function walkAgyAncestors(
  startPid: number,
  options: { read?: AgyPsRead; now?: () => number; stop?: (one: AgyAncestor) => boolean } = {},
): { ancestors: AgyAncestor[]; failed: boolean } {
  const read = options.read ?? psRead;
  const now = options.now ?? Date.now;
  const until = now() + AGY_PS_WALK_MS;
  const ancestors: AgyAncestor[] = [];
  let pid = startPid;
  for (let depth = 0; depth < 12 && pid > 1; depth++) {
    const left = until - now();
    if (left <= 0) return { ancestors, failed: true };
    const match = /^(\d+)\s+(.*)$/.exec(read(pid, Math.min(AGY_PS_CALL_TIMEOUT_MS, left))?.trim() ?? "");
    if (!match) return { ancestors, failed: true };
    const one = { pid, args: match[2]!.split(/\s+/) };
    ancestors.push(one);
    if (options.stop?.(one)) break;
    pid = Number(match[1]);
  }
  return { ancestors, failed: false };
}

/**
 * Whether an agy print run (`agy -p`) is above process `pid`, as this command refuses one: the stdio shim asks it
 * once (its MCP client is that agy) so a print run is never told to hand over. On any failure, and on Windows
 * (no `ps`): not a print run, so a print run may be told (harmless), never a normal agy left untold.
 */
export function agyPrintRunAbove(pid: number, options: { read?: AgyPsRead; now?: () => number } = {}): boolean {
  if (process.platform === "win32") return false;
  const walk = walkAgyAncestors(pid, { ...options, stop: (one) => agyArgsPrint(one.args) });
  return !walk.failed && walk.ancestors.some((one) => agyArgsPrint(one.args));
}

export async function runInboxAntigravityCommand(
  args: readonly string[],
  options: {
    env: Readonly<Record<string, string | undefined>>;
    dataDir: string;
    write?: (line: string) => void;
    writeError?: (line: string) => void;
    /** The processes above this one, nearest first (tests pass them). */
    ancestors?: () => AgyAncestor[];
    /** The folder the agent's shell runs in (default: this process's). */
    cwd?: string;
    /** Tells the running Inbox to look at the hand-over now (inbox-antigravity-notify.ts; tests pass a stand-in). */
    notify?: (conversation: string) => Promise<unknown>;
  },
): Promise<number> {
  const write = options.write ?? ((line: string) => void process.stdout.write(`${line}\n`));
  const writeError = options.writeError ?? ((line: string) => void process.stderr.write(`${line}\n`));
  if (args.includes("--help") || args.includes("-h")) {
    write(INBOX_ANTIGRAVITY_USAGE);
    return 0;
  }
  if (args.length > 0) {
    writeError(INBOX_ANTIGRAVITY_USAGE);
    return 2;
  }
  const { env } = options;
  const conversation = env.ANTIGRAVITY_CONVERSATION_ID;
  const address = antigravityLoopbackAddress(env.ANTIGRAVITY_LS_ADDRESS);
  const token = env.ANTIGRAVITY_CSRF_TOKEN;
  if (!isAntigravityConversationId(conversation) || !address || !isAntigravityToken(token)) {
    writeError(INBOX_ANTIGRAVITY_OUTSIDE_TEXT);
    return 1;
  }
  // The App and the IDE publish their agent API themselves: the Inbox reads it there, fresh at each send.
  const dataFolder = env.ANTIGRAVITY_APP_DATA_DIR ? basename(env.ANTIGRAVITY_APP_DATA_DIR.replace(/[\\/]+$/, "")) : INBOX_ANTIGRAVITY_DATA_DIRS.cli;
  if (dataFolder !== INBOX_ANTIGRAVITY_DATA_DIRS.cli) {
    write(INBOX_ANTIGRAVITY_APP_TEXT);
    return 0;
  }
  const ancestors = options.ancestors ?? (() => (process.platform === "win32" ? [] : walkAgyAncestors(process.ppid).ancestors));
  const above = ancestors();
  if (above.some((one) => agyArgsPrint(one.args))) {
    write(INBOX_ANTIGRAVITY_PRINT_TEXT);
    return 1;
  }
  const dir = join(inboxDir(options.dataDir), ...INBOX_ANTIGRAVITY_LINKS_FOLDER);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // Hand-overs from agy launches that have ended hold tokens for servers that are gone: removed now.
  await pruneAntigravityLinks(dir, conversation);
  const pid = agyPidOf(above);
  // Where it works and, in a Rex pane, where it lives: the Inbox lists the conversation there from this file alone.
  const cwd = options.cwd ?? process.cwd();
  const place = inboxPlaceFromEnv(env);
  const link: InboxAntigravityLink = {
    conversation: conversation.toLowerCase(),
    address,
    token,
    at: new Date().toISOString(),
    ...(pid ? { pid } : {}),
    ...(isAbsolute(cwd) ? { cwd } : {}),
    ...(place ? { place } : {}),
  };
  const path = join(dir, `${conversation.toLowerCase()}.json`);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(link)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  // The Inbox lists the conversation now; if it cannot be told, its own look at the folder finds the file.
  await (options.notify ?? ((id: string) => notifyInboxOfAntigravityLink(options.dataDir, id)))(conversation.toLowerCase()).catch(() => {});
  write(INBOX_ANTIGRAVITY_LINKED_TEXT);
  return 0;
}

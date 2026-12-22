/**
 * Pi as a `LaunchHost` (inbox-launch-host.ts): "New Pi session" in compose's To.
 *
 * Pi has no background host of its own (no `claude --bg`, no daemon), so the
 * Inbox owns the process: one `pi --mode rpc --session-id <uuid>` per launched
 * session, in its folder, with stdin held open by the Inbox. The uuid is the
 * Pi session's id, so it is both the launch's `session` and its `session_ref`.
 * Pi's RPC mode ends when its stdin closes, so **a Pi session lives only while
 * the Inbox runs**: Stop, Delete and an Inbox exit all end the process (Pi
 * writes its session file as it goes), and a reply starts it again with the
 * same `--session-id`, which reopens that file with the whole conversation;
 * the waiting reply is then delivered.
 *
 * Messages move as for any Pi session: Plannotator's own Pi extension runs in
 * the process (RPC mode reports `ctx.hasUI`), polls the launching Inbox's
 * bridge as host `pi` and session `<uuid>`, takes the root as its first turn
 * and answers through `plannotator_inbox`. The process gets the person's login
 * env through the launch filter, `PLANNOTATOR_DATA_DIR` when the Inbox's data
 * dir is not the default (so it reaches this Inbox), and
 * `PLANNOTATOR_INBOX_TOOL=1` (the Inbox tool is off for Pi by default; a
 * launched session is nothing without it). Nothing goes on argv but the mode,
 * the session id and the name.
 *
 * Pi has no permission prompts of its own. An extension's dialog
 * (`ctx.ui.select/confirm/input/editor`, an `extension_ui_request` on RPC) is
 * free-form: a title and the extension's own option strings, with no tool and
 * no allow or deny. The Inbox cannot put it on the permission card honestly,
 * so it answers `cancelled` at once (the extension gets what a dismissed
 * dialog gives it) and says so in the thread: one note from the session, "Pi
 * asked something the Inbox can't show yet (“<title>”); answered Cancel."
 *
 * A turn that ends in an error (the provider refused the model or the login: the run's last assistant
 * message has `stopReason: "error"`) answers nothing through the Inbox, so the host says it: once Pi
 * settles (no retry or compaction follows), one note from the session, "Pi's turn ended with an error:
 * <Pi's own error text>". The person's agent settings are theirs to fix; the Inbox changes nothing.
 *
 * One writer per session file, always. Open in Terminal hands the session
 * over: once the terminal shows, the Inbox's process ends (its turn aborted);
 * the Terminal command waits for it and runs Pi with the Inbox tool on (so it
 * takes the replies through the bridge); no process starts here, no second
 * terminal opens on it and no attach command is offered until the bridge saw
 * the Terminal's Pi and then lost it (or, when it never came, a minute after)
 * and no process runs the session any more. A restart under way is marked:
 * Stop, Delete and Open in Terminal cancel it, before its spawn or right after
 * it came up. And nothing starts while any other process runs the session:
 * one whose command line names it (`--session-id <uuid>`), or a Pi whose
 * extension claimed it (`inbox/pi-sessions/`; Pi sets `process.title = "pi"`,
 * so `ps` never lists its argv). That holds across an Inbox restart.
 */

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { InboxLaunchNotReady, InboxLaunchRecord, InboxMessage } from "@plannotator/core/inbox-types";
import { childEnv } from "@plannotator/shared/child-env";
import { piSessionClaimFileOf, readPiSessionClaims, type PiSessionClaim } from "@plannotator/shared/inbox/pi-session-claim";
import { agentVersionRun, createAgentEnvironmentFor } from "./inbox-agents";
import { closeChildInput, writeToChild, type ChildInput } from "./child-input";
import { inboxCommandBeforeName, inboxProcessStartedAt } from "./inbox-rex-resume";
import { launchChoiceArgs, parsePiChoices, type InboxLaunchChoices } from "@plannotator/core/inbox-launch-choice";
import { LAUNCH_CHOICES_RUN_MS, launchChoiceCache } from "./inbox-launch-choice";
import { shellQuote, versionAtLeast } from "./inbox-launch-claude";
import { launchShellSwitches, launchSpawnEnv, type LaunchEnv } from "./inbox-launch-env";
import { powerShellInFolder, powerShellLiteral, powerShellOnceEnded, powerShellQuote } from "./inbox-launch-windows";
import { killLaunchChild, launchCliArgv } from "./inbox-launch-windows-cli";
import { listWindowsPiProcesses, windowsPiSessionProcesses } from "./inbox-launch-windows-processes";
import { acpTurnProcessGone, clearAcpTurn, markAcpTurn, takeAcpTurn, type AcpTurnRecord } from "./inbox-launch-acp-cut";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { launchDataDirArg, launchNoteText, launchSettingStartOf, launchTurnErrorNote, launchTurnItem, writeLaunchNote, type LaunchAvailability, type LaunchHost, type LaunchHostContext, type LaunchHostResult, type LaunchLive, type LaunchHostPermissions, type LaunchPermissionContext, type LaunchTurnError } from "./inbox-launch-host";

export const PI = "pi" as const;
export const PI_NAME = "Pi";
/** The Plannotator Pi extension's floor (its peer dependency); `--session-id` came in 0.76. */
export const PI_LAUNCH_MIN_VERSION = "0.79.1";
/** The stopped line's words (`stoppedNote`) when this Inbox never ran the session (it was restarted): said plainly, as it is. */
export const PI_STOPPED_NOTE = "A Pi session runs only while the Inbox runs. Your reply continues it.";
/** The stopped line's words while Open in Terminal's hand-off holds. */
export const PI_HANDOFF_NOTE = "It is open in Terminal: that Pi takes your replies while it runs.";
/** The stopped line's words once the Terminal's Pi quit (or never came). */
export const PI_HANDED_BACK_NOTE = "It was opened in Terminal and is not running there now. Your reply continues it here.";
/** The line's cause when `--resume <id>` answered with a session that does not lead back to this thread's. */
const STRAY = (name: string) => `${name} opened another session in place of this one, so it can't continue it here. Start a new ${name} session.`;
/** The stopped line's words when an agent that picks its own ids never saved the session (Oh My Pi writes its file at its first answer). */
export const piUnsavedNote = (name: string) => `${name} had not saved this session yet, so there is nothing to continue. Start a new ${name} session.`;
/** How long a new process may take to answer its first RPC command. */
const READY_MS = 30_000;
/** How long Stop waits for the process to end after its stdin closed, before it signals it. */
const STOP_MS = 5_000;
/**
 * After Open in Terminal, until the bridge sees the Terminal's Pi: how long a reply still starts nothing here.
 * Once it was seen, the hand-off lasts until it is gone, however long that is.
 */
const HANDOFF_MS = 60_000;
/** After Open in Terminal: how long the Inbox's Pi waits for the terminal to show before it keeps the session after all. */
const TERMINAL_OPEN_MS = 30_000;
/** The longest dialog title the thread note quotes. */
const NOTE_TITLE_MAX = 80;
/**
 * A Pi before 0.80.4 sends no `agent_settled`: how long after a run's last `agent_end` its error is held for
 * one (or for a compaction or retry that may still follow) before the note goes anyway.
 */
const SETTLE_MS = 1_500;

/**
 * The dialogs answered Cancel: Pi's four, and Oh My Pi's `form` (one whole HTML form, sent with no opt-in: its `ask`
 * tool always asks this way in RPC mode, rpc-mode.ts requestRpcFormDialog) and `ask` (only once a client sent
 * `set_ask_dialog`, which the Inbox never does). Either untouched would leave the session waiting with no word.
 */
const DIALOGS = new Set(["select", "confirm", "input", "editor", "form", "ask"]);

/**
 * What tells Pi from an agent built on it that loads the same extension (Oh My Pi, inbox-launch-omp.ts): one
 * launcher, one flavor each. Everything else (the process, its RPC, Stop, the one writer per session, Open in
 * Terminal's hand-off, the dialogs, the notes) is the same code.
 */
export interface PiLaunchFlavor {
  /** The launch's agent (`InboxLaunchAgent`). Its sessions poll as host `pi` either way. */
  agent: "pi" | "oh-my-pi";
  /** "Pi": To's row, the line, the notes. */
  name: string;
  /** The command on PATH. */
  bin: string;
  minVersion: string;
  /** The login-shell names it keeps from each read: where it keeps its settings, plugins and sessions. */
  shellNames: readonly string[];
  /**
   * Who picks the session id: the Inbox (Pi's `--session-id <uuid>`, made when missing), or the agent (Oh My Pi
   * makes its own, read from `get_state`; `--resume <id>` continues it, which needs its session file on disk).
   */
  ids: "inbox" | "agent";
  /** The background process's argv: RPC mode, the session (null: a new one, ids "agent" only), its name, the menus' args. */
  argv(path: string, session: string | null, name: string, choice: readonly string[]): string[];
  /** The flag before a session id on a command line (a terminal's shell, a process that keeps its argv): a regex source. */
  sessionFlag: string;
  /** What runs the session interactively, in a terminal: the command, its flags (plain words) and the session last. */
  terminalArgs(session: string): string[];
  /** Its own folder, from the login shell's names (or the Inbox's own), else its default under home. */
  agentDir(env: (name: string) => string | undefined, home: string): string;
  /** Whether Plannotator's Pi extension is installed for it (read from its files, nothing run); the reason when not. */
  extension(env: (name: string) => string | undefined, home: string, agentDir: string): { ok: true } | { ok: false; reason: string; code?: InboxLaunchNotReady };
  /** Its default sessions folders for `cwd` (Delete of a scratch folder purges the session files there whose header names it). */
  sessionDirs(agentDir: string, cwd: string, home: string, env: (name: string) => string | undefined): string[];
  /** The model and effort menus (`--help`, `--list-models`). */
  choices: boolean;
  /**
   * Only an agent whose lists are not Pi's (Oh My Pi): what in its `--help` says it takes a thinking level, what lists
   * its models (after the command), how long that may take and how much of its output is kept (UTF-16 code units), and
   * the menus from both. Both run in the home folder; a models list that times out is no lists (asked again later).
   */
  lists?: { help: RegExp; models: readonly string[]; runMs: number; outputCap: number; parse(help: string, models: string | null): Omit<InboxLaunchChoices, "last"> };
  /**
   * Only an agent that asks before it acts (Oh My Pi): what goes on argv after `argv` for this launch (its own Inbox
   * tool allowed; full permissions when the launch has them), given the launch's own folder for any file it needs.
   * Its start is made again without them when the process ends before it answers (an older one that does not know
   * them), so they never cost a start. Pi asks nothing: no member, and Settings' full permissions does not apply.
   */
  launchArgs?(launch: InboxLaunchRecord, launchDir: string): string[];
  /**
   * Only an agent that asks before it acts (Oh My Pi): the answer to a dialog that is its approval prompt, for a
   * process of a launch recorded with full permissions (`full`) or not; null for any other dialog (answered Cancel).
   */
  approval?(event: Record<string, unknown>, full: boolean): string | null;
  /**
   * Only an agent that asks before it acts (Oh My Pi): its other approval prompts as cards in the launch's thread
   * (inbox-launch-omp-permission.ts), answered with `respond` (a label, or null: Cancel); `steer` gives the session a
   * message for its turn's next step (RPC `steer`: a Deny's reason). Without it they are Cancel.
   */
  cards?<T extends PiCardTarget>(
    context: LaunchPermissionContext,
    respond: (target: T, requestId: string, value: string | null) => boolean,
    steer: (target: T, text: string) => void,
  ): PiApprovalCards<T>;
}

/** The process a carded prompt came from. */
export interface PiCardTarget {
  readonly launchId: string;
  readonly session: string;
  readonly exited: boolean;
  readonly proc: { readonly pid: number };
}

/** A flavor's approval cards (`PiLaunchFlavor.cards`). */
export interface PiApprovalCards<T extends PiCardTarget> extends LaunchHostPermissions {
  /** True when the dialog is carded (the host sends nothing now); false: the host answers it as before. */
  asked(target: T, event: Record<string, unknown>): boolean;
  /** The agent closed the dialog itself (`extension_ui_request` `cancel` with its `targetId`). */
  cancelled(target: T, requestId: string): void;
  processEnded(target: T): void;
}

/** Pi's own settings file under its agent dir, or null. */
function piSettingsText(agentDir: string): string | null {
  try {
    return readFileSync(join(agentDir, "settings.json"), "utf8");
  } catch {
    return null;
  }
}

export const PI_FLAVOR: PiLaunchFlavor = {
  agent: "pi",
  name: "Pi",
  bin: "pi",
  minVersion: PI_LAUNCH_MIN_VERSION,
  shellNames: ["PI_CODING_AGENT_DIR"],
  ids: "inbox",
  argv: (path, session, name, choice) => piArgv(path, session!, name, choice),
  sessionFlag: "--session-id",
  terminalArgs: (session) => ["pi", "--session-id", session],
  /** `PI_CODING_AGENT_DIR` from the login shell or the Inbox, else `~/.pi/agent`. */
  agentDir: (env, home) => env("PI_CODING_AGENT_DIR") ?? join(home, ".pi", "agent"),
  extension: (_env, _home, agentDir) =>
    piExtensionListed(piSettingsText(agentDir)) ? { ok: true } : { ok: false, reason: "Plannotator's Pi extension is not installed (pi install npm:@plannotator/pi-extension)" },
  sessionDirs: (agentDir, cwd) => [piSessionDirOf(agentDir, cwd)],
  choices: true,
};

// ── Pure helpers (unit-tested) ──

/** A cause as the line shows it after "Pi didn't start.": one line, ending in a period. */
export function piCause(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return !line ? "" : /[.!?]$/.test(line) ? line : `${line}.`;
}

/** `pi --version` prints the version alone (`0.85.1`). */
export function parsePiVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? null;
}

/**
 * Whether Pi's settings load Plannotator's Pi extension: a `packages` entry (a string or `{ source }`) or an
 * `extensions` path naming it (`npm:@plannotator/pi-extension`, a git URL, a local checkout's path).
 */
export function piExtensionListed(settingsText: string | null): boolean {
  if (!settingsText) return false;
  let settings: unknown;
  try {
    settings = JSON.parse(settingsText);
  } catch {
    return false;
  }
  if (!settings || typeof settings !== "object") return false;
  const { packages, extensions } = settings as { packages?: unknown; extensions?: unknown };
  const names = [...(Array.isArray(packages) ? packages : []), ...(Array.isArray(extensions) ? extensions : [])].map((entry) =>
    typeof entry === "string" ? entry : entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string" ? (entry as { source: string }).source : "",
  );
  // The npm package, or a checkout or URL of Plannotator's pi-extension; not any name with "plannotator" in it.
  return names.some((name) => /@plannotator\/pi-extension/i.test(name) || (/plannotator/i.test(name) && /pi-extension/i.test(name)));
}

/** The argv of one Pi process for a session: RPC mode, its exact session id (made when missing), its name (Pi takes the next argument as it is). */
export function piArgv(pi: string, session: string, name: string, choice: readonly string[] = []): string[] {
  return [pi, "--mode", "rpc", "--session-id", session, "--name", name.trim() || "Inbox", ...choice];
}

/**
 * The process's env: the login env through the launch filter, the person's own Plannotator switches
 * (`LAUNCH_SHELL_SWITCHES`), the Inbox tool on, and this Inbox's data dir when not the default.
 */
export function piSpawnEnv(login: Readonly<LaunchEnv>, dataDir: string | null): LaunchEnv {
  return { ...launchSpawnEnv(login), ...launchShellSwitches(login), PLANNOTATOR_INBOX_TOOL: "1", ...(dataDir ? { PLANNOTATOR_DATA_DIR: dataDir } : {}) };
}

/**
 * Pi in a terminal on the session: the Inbox tool on (so the Terminal's Pi takes the replies through this
 * Inbox's bridge, and the Inbox sees it live), this Inbox's data dir when not the default, and the exact
 * session id (`--session-id` opens the session's file, or starts the session when Pi has written none yet).
 */
function piTerminalRun(session: string, dataDir: string | null, flavor: PiLaunchFlavor = PI_FLAVOR): string {
  // The command and its flags as they are (the process listing finds `--session-id <uuid>`), the session quoted.
  const words = flavor.terminalArgs(session);
  return `PLANNOTATOR_INBOX_TOOL=1 ${dataDir ? `PLANNOTATOR_DATA_DIR=${shellQuote(dataDir)} ` : ""}${words.slice(0, -1).join(" ")} ${shellQuote(words.at(-1)!)}`;
}

/**
 * Through `/bin/sh -c`, so it reads the same in whatever shell the person's terminal runs (fish has no
 * `while …; do …; done`, nor `NAME=value cmd` before 3.1). The shell's own argv then names the session too,
 * so the Inbox sees the terminal take it (`--session-id <uuid>`) before Pi itself is up.
 */
function shNeutral(command: string): string {
  return `/bin/sh -c ${shellQuote(command)}`;
}

/** What Copy attach command copies: the session, opened in Pi in its folder. */
export function piAttachCommand(folder: string, session: string, dataDir: string | null = null, flavor: PiLaunchFlavor = PI_FLAVOR, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    // An assignment needs a string expression, unlike the arguments of a command.
    const withDataDir = dataDir ? `$env:PLANNOTATOR_DATA_DIR = ${powerShellLiteral(dataDir)}; ` : "";
    const command = flavor.terminalArgs(session).map(powerShellQuote).join(" ");
    return powerShellInFolder(folder, `& { $oldInboxTool = $env:PLANNOTATOR_INBOX_TOOL; $oldDataDir = $env:PLANNOTATOR_DATA_DIR; try { $env:PLANNOTATOR_INBOX_TOOL = '1'; ${withDataDir}${command} } finally { $env:PLANNOTATOR_INBOX_TOOL = $oldInboxTool; $env:PLANNOTATOR_DATA_DIR = $oldDataDir } }`);
  }
  return shNeutral(`cd ${shellQuote(folder)} && ${piTerminalRun(session, dataDir, flavor)}`);
}

/** Open in Terminal while the Inbox's process `pid` runs: wait for it to end first, so one process writes the session. */
export function piHandoffCommand(folder: string, session: string, pid: number, dataDir: string | null = null, flavor: PiLaunchFlavor = PI_FLAVOR): string {
  // `|| exit 1`: no folder, no Pi (never one in the shell's own folder, before the Inbox's has ended).
  return shNeutral(`cd ${shellQuote(folder)} || exit 1; while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done; ${piTerminalRun(session, dataDir, flavor)}`);
}

/**
 * Every process that runs the Pi session `session`, from one `ps -A -o pid=,ppid=,command=` listing and the
 * claims Pi processes wrote (`readPiSessionClaims`): one whose command line names the session
 * (`--session-id <uuid>`: a terminal's shell about to start Pi, a Pi that keeps its argv), or one whose claim
 * names it while that pid is listed with the title it claimed under (Pi sets `process.title = "pi"`, so its own
 * argv is not listed). Never one of `exclude` or a process under one (a `pi` wrapper that does not exec, as
 * Volta's shim, runs Pi as its child).
 */
export function piSessionProcesses(listing: string, session: string, exclude: Iterable<number> = [], claims: readonly Pick<PiSessionClaim, "session" | "pid" | "rpc" | "title">[] = [], sessionFlag = PI_FLAVOR.sessionFlag): { pid: number; rpc: boolean }[] {
  const rows = new Map<number, string>();
  const parent = new Map<number, number>();
  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    parent.set(Number(match[1]), Number(match[2]));
    rows.set(Number(match[1]), match[3]!);
  }
  const skip = new Set(exclude);
  const under = (pid: number) => {
    for (let at: number | undefined = pid, hops = 0; at !== undefined && at > 1 && hops < 64; at = parent.get(at), hops++) if (skip.has(at)) return true;
    return false;
  };
  // Quoted (a terminal's `sh -c`) or not (Pi's own argv), and never a longer id that starts the same.
  const pattern = new RegExp(`(?:${sessionFlag})\\s+'?${session.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9a-f-])`, "i");
  const names = (command: string) => pattern.test(inboxCommandBeforeName(command));
  const found = new Map<number, boolean>();
  for (const [pid, command] of rows) {
    if (!under(pid) && names(command)) found.set(pid, /--mode\s+rpc\b/.test(command));
  }
  for (const claim of claims) {
    if (claim.session.toLowerCase() !== session.toLowerCase() || found.has(claim.pid) || under(claim.pid)) continue;
    const command = rows.get(claim.pid);
    // Listed, and still that Pi: its title, or its argv (a pid another program reused is neither).
    if (command === undefined || !((claim.title.trim() && command.trim() === claim.title.trim()) || names(command))) continue;
    found.set(claim.pid, claim.rpc);
  }
  return [...found].map(([pid, rpc]) => ({ pid, rpc }));
}

/**
 * A dialog's title as the thread note quotes it: one line, every control or invisible character dropped,
 * Markdown's marks escaped, at most 80 characters.
 */
export function piDialogTitle(title: unknown): string {
  return launchNoteText(title, NOTE_TITLE_MAX);
}

/** The thread note for a dialog the Inbox answered Cancel. */
export function piDialogNote(title: unknown, name = PI_FLAVOR.name): string {
  const shown = piDialogTitle(title);
  return shown ? `${name} asked something the Inbox can't show yet (“${shown}”); answered Cancel.` : `${name} asked something the Inbox can't show yet; answered Cancel.`;
}

/**
 * Pi's own error text when a run ended in an error (an `agent_end` whose last assistant message has
 * `stopReason: "error"`, as a provider refusing the model or the login); undefined when it did not, "" when Pi gave no text.
 */
export function piTurnError(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  const last = [...messages].reverse().find((message) => (message as { role?: unknown } | null)?.role === "assistant") as { stopReason?: unknown; errorMessage?: unknown } | undefined;
  if (last?.stopReason !== "error") return undefined;
  return typeof last.errorMessage === "string" ? last.errorMessage : "";
}

/** The thread note for a turn that ended in an error: Pi's own words, one line. */
export const piTurnErrorNote = (error: string, name = PI_FLAVOR.name): string => launchTurnErrorNote(name, error);

/** Pi's default sessions folder for `cwd` under `agentDir` (its `getDefaultSessionDirPath`). */
export function piSessionDirOf(agentDir: string, cwd: string): string {
  return join(resolve(agentDir), "sessions", `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
}

/** A session id as Pi and Oh My Pi make them (a UUID; Oh My Pi's a v7). Nothing else goes on argv, in a pattern or a path. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const piSessionIdOk = (id: unknown): id is string => typeof id === "string" && SESSION_ID.test(id);

/** "A Pi", "An Oh My Pi": the agent's name with the article it takes (`capital` false: mid-sentence). */
export function piArticled(name: string, capital = true): string {
  const article = /^[AEIOU]/i.test(name) ? "an" : "a";
  return `${capital ? article[0]!.toUpperCase() + article.slice(1) : article} ${name}`;
}

/** What a `get_state` answer says of the session: its id (a UUID, else nothing), its file, how many messages it holds. */
export interface PiState {
  id: string;
  file: string | null;
  messageCount: number | null;
}
export function piStateOf(answer: Record<string, unknown> | null): PiState | null {
  if (answer?.success !== true) return null;
  const data = answer.data as { sessionId?: unknown; sessionFile?: unknown; messageCount?: unknown } | undefined;
  const id = typeof data?.sessionId === "string" ? data.sessionId.trim() : "";
  if (!piSessionIdOk(id)) return null;
  return { id, file: typeof data!.sessionFile === "string" ? data!.sessionFile : null, messageCount: typeof data!.messageCount === "number" ? data!.messageCount : null };
}

/** A session file's header line (its first), read from at most `bytes` of it; null when it is not one. */
export function piSessionHeader(file: string, bytes = 4096): Record<string, unknown> | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const header = JSON.parse(buffer.subarray(0, read).toString("utf8").split("\n", 1)[0] ?? "") as Record<string, unknown> | null;
    return header && typeof header === "object" && header.type === "session" ? header : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The `cwd` of a Pi session file's header line, or null. */
export function piSessionCwd(file: string): string | null {
  const cwd = piSessionHeader(file)?.cwd;
  return typeof cwd === "string" ? cwd : null;
}

/**
 * Whether Oh My Pi's session file `file` (session `id`) carries on the session `of`: its header, or the header of each
 * copy it points back to, leads to `of` within 32 steps. Oh My Pi points a copy back with `continuationOf` (a sibling
 * file the conversation went on in, session-manager.ts `#moveOffSessionFile`) and `parentSession` (that, or a fork:
 * `forkFrom`, which `forkIfMovedAway` makes of a session that moved away); each copy is found by its id in `dirs`.
 */
export function piSessionContinues(file: string, id: string, of: string, dirs: readonly string[]): boolean {
  const target = of.toLowerCase();
  const seen = new Set<string>([id.toLowerCase()]);
  let at: string | null = file;
  for (let step = 0; at && step < 32; step++) {
    const header = piSessionHeader(at, 65_536);
    // The file must be the session it says (the first one, the id `get_state` gave).
    if (!header || (step === 0 && String(header.id ?? "").toLowerCase() !== id.toLowerCase())) return false;
    const back = piSessionIdOk(header.continuationOf) ? header.continuationOf : piSessionIdOk(header.parentSession) ? header.parentSession : null;
    if (!back || seen.has(back.toLowerCase())) return false;
    if (back.toLowerCase() === target) return true;
    seen.add(back.toLowerCase());
    at = piSessionFileOfId(back, dirs);
  }
  return false;
}

/** The session file of `id` in one of `dirs` (named `<stamp>_<id>.jsonl`), or null. */
export function piSessionFileOfId(id: string, dirs: readonly string[]): string | null {
  const end = `_${id.toLowerCase()}.jsonl`;
  for (const dir of dirs) {
    try {
      const name = readdirSync(dir).find((entry) => entry.toLowerCase().endsWith(end));
      if (name) return join(dir, name);
    } catch {}
  }
  return null;
}

// ── The process ──

/** Why the Inbox ended a process (null on the process: it ended on its own). */
type PiEnding = "stop" | "handoff" | "restart" | "close";

interface PiProcess {
  launchId: string;
  session: string;
  proc: ReturnType<typeof Bun.spawn>;
  exited: boolean;
  exitCode: number | null;
  busy: boolean;
  /** When it last wrote an RPC event other than an answer or a run's start (ms): `LaunchLive.lastOutputAt`. */
  outputAt?: number;
  /** This run's tools started and not yet ended (`tool_execution_start` / `_end`): `LaunchLive.callOpen`. */
  openTools: Set<string>;
  ending: PiEnding | null;
  waiters: Map<string, (event: Record<string, unknown>) => void>;
  stderr: string;
  ended: Promise<number>;
  /** The session's bridge poll count once it ended: a later poll is another Pi's (the bridge keeps this one live for 30 s). */
  pollsAtExit: number | null;
  /** The error a run just ended in, held until Pi settles (no retry, compaction or continuation follows). */
  turnError: { text: string; timer: ReturnType<typeof setTimeout> | null } | null;
  /** The last run's error once noted (its note is in the thread): null once a run starts. */
  failed?: LaunchTurnError | null;
  /**
   * Since when an item the session took is this process's next run's (`launchTurnItem`): its spawn, then each run's
   * end. The item the session took before a restart is never the new process's.
   */
  itemsSince: number;
  /** Notes said before the agent named its new session (an extension's dialog at its start): written once it has. */
  later?: (() => void)[];
  /** Its launch is recorded with full permissions: every approval prompt it sends is approved (`flavor.approval`). */
  full: boolean;
  /** It answered `get_state` (up as its session): an approval prompt from now on may wait on a card (`flavor.cards`). */
  ready?: true;
  /** When it was spawned (ms): the cut turn's record names the process by its pid and this. */
  startedAt: number;
  /** Its next run is the restart pickup's own ("Go on where you left off."). */
  pickup?: true;
}

/** A restart under way (`resume`): what cancelled it, if anything, and when it is over. */
interface PiSpawning {
  cancel: "stop" | "handoff" | null;
  done: Promise<void>;
}

/**
 * Open in Terminal's hand-off of a session: the Inbox's process the Terminal waits for (`pid`), the bridge's
 * poll count once that process was gone (`baseline`, null until then), and whether the Terminal's Pi polled since.
 */
interface PiHandoff {
  pid: number | null;
  since: number;
  baseline: number | null;
  sawLive: boolean;
}

/** `launch/<id>/pi-session.json`: the session file Pi named, and whether it was on disk when its last process ended. */
interface PiSessionRecord {
  file: string;
  written: boolean;
  /** `--resume` once answered with another session that does not lead back to this one: it is not started again. */
  stray?: true;
}

/**
 * Every process's pid, parent and whole command line (`ps -A -ww -o pid=,ppid=,command=`, the same on
 * macOS and Linux); null when ps could not run (then no one can tell what runs a session).
 */
function processListing(ps: string): string | null {
  try {
    const run = Bun.spawnSync([ps, "-A", "-ww", "-o", "pid=,ppid=,command="], { env: childEnv(), stdout: "pipe", stderr: "ignore", windowsHide: true });
    return run.exitCode === 0 ? run.stdout.toString() : null;
  } catch {
    return null;
  }
}

/** How long one process listing answers for every session (it runs only when a session is in question). */
const LISTING_MS = 1_500;
const WINDOWS_LISTING_MS = 10_000;

/** Pi (or an agent built on it, `flavor`) as a `LaunchHost`; `close` ends every process it owns. The options are for tests. */
export function createPiLaunchHost(ctx: LaunchHostContext, options: { handoffMs?: number; terminalOpenMs?: number; ps?: string; readyMs?: number; listsRunMs?: number } = {}, flavor: PiLaunchFlavor = PI_FLAVOR) {
  const { name: NAME, bin: BIN } = flavor;
  const windows = ctx.platform === "win32" && flavor === PI_FLAVOR;
  const handoffMs = options.handoffMs ?? HANDOFF_MS;
  const readyMs = options.readyMs ?? READY_MS;
  const terminalOpenMs = options.terminalOpenMs ?? TERMINAL_OPEN_MS;
  const ps = options.ps ?? (existsSync("/bin/ps") ? "/bin/ps" : "ps");
  /** A name from the last login-shell read, else the Inbox's own env (only the flavor's `shellNames` are kept). */
  const envOf = (name: string): string | undefined => ctx.shell()?.[name] ?? ctx.ownEnv()[name] ?? undefined;
  /** Its own folder (Pi: `PI_CODING_AGENT_DIR`, else `~/.pi/agent`). */
  const agentDir = () => flavor.agentDir(envOf, ctx.homeDir);
  /** This Inbox's data dir for a Pi it starts or a terminal runs; null when it is the default (Pi finds it alone). */
  const dataDirArg = launchDataDirArg(ctx);

  /** The running (or last) process of each session, by session id. */
  const procs = new Map<string, PiProcess>();
  /** Restarts under way, by session id. */
  const spawning = new Map<string, PiSpawning>();
  /** Sessions whose turn an earlier Inbox's exit cut short (`turnCut`), as inbox-launch-acp.ts keeps them. */
  const goOn = new Map<string, AcpTurnRecord & { dir: string }>();
  /** Open in Terminal's hand-offs that still hold, by session id. */
  const handoffs = new Map<string, PiHandoff>();
  /** The last Open in Terminal per session: its command and what it changed, so a Terminal that never opened undoes it. */
  const opening = new Map<string, { command: string; handoff: PiHandoff; cancels: PiSpawning | null; wasHandedBack: boolean }>();
  /** Sessions whose hand-off is over, with no process here since (the stopped line's cause). */
  const handedBack = new Set<string>();
  /** The engine's permission context, for the thread notes (set once by `permissions`). */
  let threads: LaunchPermissionContext | null = null;
  /** The flavor's approval cards (Oh My Pi), set with `threads`. */
  let cards: PiApprovalCards<PiProcess> | null = null;
  let rpcIds = 0;
  let errorNotes = 0;

  const running = (session: string): PiProcess | null => {
    const p = procs.get(session);
    return p && !p.exited ? p : null;
  };
  const recordFile = (launchId: string) => join(ctx.launchDir(launchId), "pi-session.json");
  const readRecord = (launchId: string): PiSessionRecord | null => {
    try {
      const record = JSON.parse(readFileSync(recordFile(launchId), "utf8")) as { file?: unknown; written?: unknown; stray?: unknown };
      return typeof record.file === "string" ? { file: record.file, written: record.written === true, ...(record.stray === true ? { stray: true as const } : {}) } : null;
    } catch {
      return null;
    }
  };
  /** Only into a launch folder that is still there (a Delete removes it). */
  const writeRecord = (launchId: string, record: PiSessionRecord) => {
    try {
      if (existsSync(ctx.launchDir(launchId))) writeFileSync(recordFile(launchId), JSON.stringify(record));
    } catch {}
  };
  /** Whether Pi has written the session file by now (a process ended, or the Inbox stops). */
  const noteWritten = (launchId: string) => {
    const record = readRecord(launchId);
    if (record && !record.written && existsSync(record.file)) writeRecord(launchId, { ...record, written: true });
  };

  /** The last process listing, shared by every session for `LISTING_MS`. */
  let listing: { at: number; text: string | null } | null = null;
  let psFailLogged = false;
  const list = () => {
    listing = { at: Date.now(), text: processListing(ps) };
    if (listing.text === null && !psFailLogged) {
      psFailLogged = true;
      ctx.log(`Inbox launch: ${ps} -A -ww -o pid=,ppid=,command= did not run; no ${NAME} restarts while it cannot`);
    }
    return listing.text;
  };
  /**
   * The processes that run `session` and are not this Inbox's own Pi or under it: a terminal's Pi (or the
   * shell about to run it), or an RPC Pi an earlier Inbox could not end, by their command line or their
   * extension's claim. `fresh`: list again now. null: ps could not run, so any process may hold the session.
   */
  type WinRows = Awaited<ReturnType<typeof listWindowsPiProcesses>>;
  let winList: { at: number; rows: WinRows } | null = null;
  let winReading: Promise<WinRows> | null = null;
  const readWindows = () => winReading ??= listWindowsPiProcesses().then((rows) => {
    winList = { at: Date.now(), rows };
    if (elsewhere.size > 0) threads?.onChange();
    return rows;
  }).finally(() => { winReading = null; });
  const ownPids = () => [process.pid, ...[...procs.values()].filter((p) => !p.exited).map((p) => p.proc.pid)];
  const windowsOthersOn = (rows: WinRows, session: string) => rows && windowsPiSessionProcesses(rows, ctx.dataDir, session, ownPids(), readPiSessionClaims(ctx.dataDir));
  const othersOn = (session: string, fresh = false): { pid: number; rpc: boolean }[] | null => {
    if (windows) {
      if (!winList || Date.now() - winList.at > WINDOWS_LISTING_MS) void readWindows();
      return windowsOthersOn(winList ? winList.rows : [], session);
    }
    const text = fresh || !listing || Date.now() - listing.at > LISTING_MS ? list() : listing.text;
    if (text === null) return null;
    return piSessionProcesses(text, session, ownPids().slice(1), readPiSessionClaims(ctx.dataDir), flavor.sessionFlag).filter((found) => found.pid !== process.pid);
  };
  /**
   * Sessions this Inbox found held by a process of no hand-off of its own (a Terminal's Pi the Inbox
   * knew before it was started again, a Pi started by hand): it starts nothing beside them while they run.
   */
  const elsewhere = new Set<string>();
  /** The first time any session is in question, the Pis that already run, listed or claimed (once per Inbox). */
  let looked = false;
  const lookOnce = () => {
    if (looked) return;
    looked = true;
    const text = windows ? "" : list() ?? "";
    // Each process's own session only: never an id inside a thread's name (`--name`, after it on the line).
    for (const line of text.split("\n")) {
      for (const match of inboxCommandBeforeName(line).matchAll(new RegExp(`(?:${flavor.sessionFlag})\\s+'?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`, "gi"))) elsewhere.add(match[1]!.toLowerCase());
    }
    for (const claim of readPiSessionClaims(ctx.dataDir)) elsewhere.add(claim.session.toLowerCase());
  };
  /** Whether a process of no hand-off of this Inbox's still runs `session` (checked again at most every `LISTING_MS`). */
  const heldElsewhere = (session: string): boolean => {
    lookOnce();
    if (!elsewhere.has(session)) return false;
    const others = othersOn(session);
    if (others === null || others.some((found) => !found.rpc)) return true;
    elsewhere.delete(session);
    return false;
  };

  /**
   * Whether Open in Terminal's hand-off still holds the session, moving it on: it holds while the Inbox's
   * process ends, then until the bridge saw the Terminal's Pi and lost it again (when that Pi never came,
   * until `handoffMs` after the Inbox's process was gone), and in either case while a process still runs the
   * session (a Terminal's Pi that never reached the bridge, or the shell about to start it).
   */
  const handingOff = (session: string): boolean => {
    const h = handoffs.get(session);
    if (!h) return false;
    const old = procs.get(session);
    if (h.pid !== null && old && !old.exited && old.proc.pid === h.pid) return true;
    const live = ctx.bridge.runStateOf(session);
    if (h.baseline === null) {
      h.baseline = live?.polls ?? 0;
      h.since = Date.now();
    } else if (live && live.polls > h.baseline) h.sawLive = true;
    if (h.sawLive ? live : Date.now() - h.since < handoffMs) return true;
    // Unknown (ps could not run): over, and a reply's restart refuses for want of a listing, with a line that says so.
    if ((othersOn(session)?.length ?? 0) > 0) return true;
    handoffs.delete(session);
    handedBack.add(session);
    ctx.log(`Inbox launch: ${NAME} session ${session} is back from Terminal (${h.sawLive ? `its ${NAME} quit` : `its ${NAME} never connected`})`);
    threads?.onChange();
    return false;
  };

  // A failed write is Pi gone: its exit is recorded by `ended`, which also answers a waiting request null.
  const send = (p: PiProcess, command: Record<string, unknown>) => void writeToChild(p.proc.stdin as ChildInput, `${JSON.stringify(command)}\n`);
  const request = (p: PiProcess, command: Record<string, unknown>, ms: number): Promise<Record<string, unknown> | null> =>
    new Promise((done) => {
      const id = `inbox-${++rpcIds}`;
      const timer = setTimeout(() => {
        p.waiters.delete(id);
        done(null);
      }, ms);
      p.waiters.set(id, (event) => {
        clearTimeout(timer);
        done(event);
      });
      void p.ended.then(() => {
        clearTimeout(timer);
        p.waiters.delete(id);
        done(null);
      });
      send(p, { ...command, id });
    });

  /** One note from the session in the launch's thread (a dialog answered Cancel, a session file that is gone). */
  const note = (launchId: string, session: string, body: string, key: string, turnError = false) => {
    const root = threads?.rootOf(launchId);
    if (!threads || !root) return;
    // Its sessions poll as host `pi` (Oh My Pi's too), under the agent's own name.
    writeLaunchNote(threads, root, { author: { host: PI, session, name: NAME }, body, key, turnError }, ctx.log);
  };

  /** A dialog: approved for the agent (`flavor.approval`), carded (`flavor.cards`), else Cancel at once with one note in the launch's thread. */
  const dialog = (p: PiProcess, event: Record<string, unknown>) => {
    // Oh My Pi asking leave for one call it may make here (the Inbox's own tool; any, on a full launch): approved once.
    const approve = flavor.approval?.(event, p.full) ?? null;
    if (approve !== null) {
      send(p, { type: "extension_ui_response", id: event.id, value: approve });
      ctx.startLog(p.launchId, `${BIN} approval answered ${approve}: ${String(event.title ?? "").split("\n", 1)[0]!.slice(0, 200)}`);
      return;
    }
    // Any other approval prompt once it is up (never one that holds its start): a card in the thread, answered from there.
    if (p.ready && cards?.asked(p, event)) {
      ctx.startLog(p.launchId, `${BIN} approval ${String(event.id)} asked in the thread: ${String(event.title ?? "").split("\n", 1)[0]!.slice(0, 200)}`);
      return;
    }
    send(p, { type: "extension_ui_response", id: event.id, cancelled: true });
    ctx.startLog(p.launchId, `extension dialog ${String(event.method)} answered cancelled: ${String(event.title ?? "").slice(0, 200)}`);
    ctx.log(`Inbox launch ${p.launchId}: a Pi extension dialog (${String(event.method)}) answered Cancel`);
    const write = () => note(p.launchId, p.session, piDialogNote(event.title, NAME), `pi-dialog-${p.launchId}-${String(event.id)}`);
    // Oh My Pi asks before it says its session id (the extension's session start runs first): the note waits for it.
    if (p.session.startsWith("launch:")) (p.later ??= []).push(write);
    else write();
  };

  const onLine = (p: PiProcess, line: string) => {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (event.type === "response" && typeof event.id === "string") {
      const waiter = p.waiters.get(event.id);
      if (waiter) {
        p.waiters.delete(event.id);
        waiter(event);
      }
      return;
    }
    ctx.steps?.pi(p.launchId, event);
    if (event.type !== "agent_start") p.outputAt = Date.now();
    if (typeof event.toolCallId === "string" && event.type === "tool_execution_start") p.openTools.add(event.toolCallId);
    else if (typeof event.toolCallId === "string" && event.type === "tool_execution_end") p.openTools.delete(event.toolCallId);
    else if (event.type === "agent_start" || event.type === "agent_settled") p.openTools.clear();
    if (event.type === "agent_start") {
      if (!p.busy) markAcpTurn(ctx.launchDir(p.launchId), { ref: p.session, pid: p.proc.pid, startedAt: p.startedAt, ...(p.pickup ? { goOn: true } : {}) });
      delete p.pickup;
      p.busy = true;
      // A retry or continuation: its own end decides.
      holdError(p, null);
      p.failed = null;
    } else if (event.type === "agent_settled" || (event.type === "agent_end" && event.willRetry !== true)) p.busy = false;
    else if (event.type === "extension_ui_request" && DIALOGS.has(String(event.method))) dialog(p, event);
    // Oh My Pi closed a dialog itself (aborted, timed out): its card goes.
    else if (event.type === "extension_ui_request" && event.method === "cancel" && typeof event.targetId === "string") cards?.cancelled(p, event.targetId);
    // A run the Inbox's close aborted stays on record: the next Inbox tells the session to go on.
    const aborted = Array.isArray(event.messages) && (event.messages.at(-1) as { stopReason?: unknown } | undefined)?.stopReason === "aborted";
    if ((event.type === "agent_end" && event.willRetry !== true && !(p.ending === "close" && aborted)) || (event.type === "agent_settled" && p.ending !== "close")) clearAcpTurn(ctx.launchDir(p.launchId));
    if (event.type === "agent_end" && event.willRetry !== true) {
      const error = piTurnError(event.messages);
      holdError(p, error === undefined ? null : error);
      if (error === undefined) p.itemsSince = Date.now();
    } else if (event.type === "agent_settled") {
      turnErrorNote(p);
      p.itemsSince = Date.now();
    }
    // A compaction may continue the run (an overflow): the held error waits for it.
    else if (event.type === "compaction_start" && p.turnError?.timer) {
      clearTimeout(p.turnError.timer);
      p.turnError.timer = null;
    } else if (event.type === "compaction_end" && p.turnError && !p.turnError.timer) holdError(p, p.turnError.text);
  };

  /** Hold a run's error (null: none) until Pi settles, or `SETTLE_MS` for a Pi that never says so. */
  const holdError = (p: PiProcess, text: string | null) => {
    if (p.turnError?.timer) clearTimeout(p.turnError.timer);
    p.turnError = null;
    if (text === null || p.exited) return;
    const timer = setTimeout(() => turnErrorNote(p), SETTLE_MS);
    (timer as { unref?: () => void }).unref?.();
    p.turnError = { text, timer };
  };
  /** The run ended in an error and nothing follows: one note in the thread with Pi's own words (and the logs). */
  const turnErrorNote = (p: PiProcess) => {
    const held = p.turnError;
    if (!held) return;
    if (held.timer) clearTimeout(held.timer);
    p.turnError = null;
    // Never into a launch folder a Delete removed meanwhile.
    if (existsSync(ctx.launchDir(p.launchId))) ctx.startLog(p.launchId, `${BIN} ${p.session}: the turn ended with an error: ${held.text.slice(0, 2000)}`);
    ctx.log(`Inbox launch ${p.launchId}: ${piArticled(NAME, false)} turn ended with an error: ${held.text.slice(0, 200)}`);
    const at = Date.now();
    const key = `${at}-${++errorNotes}`;
    note(p.launchId, p.session, piTurnErrorNote(held.text, NAME), `pi-error-${p.launchId}-${key}`, true);
    // The run line's "couldn't answer" (`turnError`), until the next run starts; Try again sends the item the
    // extension handed it for this run (`delivered`), if it took one since the run before on this process.
    p.failed = { key, text: held.text, at, noted: true, item: launchTurnItem(ctx.bridge.runStateOf(p.session), p.itemsSince) };
    p.itemsSince = Date.now();
  };

  /** `bare`: it came up only without the launch's own flags (`launchArgs`). */
  type SpawnResult = { ok: true; session: string; bare?: true } | { ok: false; cancelled: boolean; missing: boolean; text: string; output: string; stray?: true };

  /** The ids this Inbox knows for its launches' sessions (any thread), and the ones its processes ran. */
  const knownIds = (except: PiProcess): Set<string> => {
    const out = new Set<string>();
    for (const [id, p] of procs) if (p !== except) out.add(id.toLowerCase());
    for (const root of threads?.roots() ?? []) {
      for (const id of [root.launch?.session, root.launch?.session_ref, root.to?.session]) if (id) out.add(id.toLowerCase());
    }
    return out;
  };
  /**
   * A new session, as a start must have: no conversation in it, an id no thread here has, and (`unsaved`, before a
   * `new_session`) no file on disk yet (Oh My Pi writes a new session's file only at its first answer).
   */
  const freshSession = (got: PiState, p: PiProcess, unsaved = true): boolean =>
    (got.messageCount ?? 0) === 0 && !knownIds(p).has(got.id.toLowerCase()) && !(unsaved && got.file && existsSync(got.file));
  /**
   * One process for `session` in the launch's folder; resolves once it answered (or could not). Nothing is spawned
   * once `cancelled()`. `session` null (an agent that picks its own id): a new session, whose id its `get_state` says.
   */
  const spawnPi = async (launch: InboxLaunchRecord, session: string | null, name: string, login: Readonly<LaunchEnv>, cancelled: () => boolean, withLaunchArgs = true, first: () => string | null = () => null): Promise<SpawnResult> => {
    const env = piSpawnEnv(login.PATH ? login : (await ctx.environment()).env as LaunchEnv, dataDirArg());
    // A new session of an agent that picks its own id: should Auto Resume open an earlier one, the extension polls
    // nothing as that one before the `new_session` below (apps/pi-extension/inbox.ts `reopened`).
    if (session === null) env.PLANNOTATOR_INBOX_NEW_SESSION = "1";
    const e = createAgentEnvironmentFor({ platform: ctx.platform, homeDir: ctx.homeDir, env });
    const path = e.which(BIN) ?? (await ctx.environment()).which(BIN);
    if (!path) return { ok: false, cancelled: false, missing: true, text: `${BIN} is not on the login PATH.`, output: `${BIN} not found` };
    // The last moment a Stop, Delete or Open in Terminal can keep the process from being made at all.
    if (cancelled()) return { ok: false, cancelled: true, missing: false, text: "", output: "" };
    const extra = withLaunchArgs ? (flavor.launchArgs?.(launch, ctx.launchDir(launch.id)) ?? []) : [];
    const argv = [...flavor.argv(path, session, name, flavor.choices ? launchChoiceArgs(flavor.agent, { model: launch.model, effort: launch.effort }) : []), ...extra];
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      const cli = windows ? launchCliArgv(argv, ctx.platform, e.which) : argv;
      proc = Bun.spawn(cli, { cwd: launch.folder, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, cancelled: false, missing: false, text: piCause(text), output: text };
    }
    // A new session of an agent that picks its own id is kept under the launch until it says which.
    // Full as its record says: a new session that came up only without its flags is recorded not full (`start`), a
    // resume keeps the record as it is, so its approvals are answered as that record says.
    const full = launch.full_permissions === true && (withLaunchArgs || session !== null);
    const p: PiProcess = { launchId: launch.id, session: session ?? `launch:${launch.id}`, proc, exited: false, exitCode: null, busy: false, openTools: new Set(), ending: null, waiters: new Map(), stderr: "", ended: null as never, pollsAtExit: null, turnError: null, itemsSince: Date.now(), full, startedAt: Date.now() };
    p.ended = proc.exited.then((code) => {
      p.exited = true;
      p.exitCode = code;
      p.busy = false;
      if (p.ending !== "close") clearAcpTurn(ctx.launchDir(launch.id));
      ctx.steps?.turnEnd(p.launchId);
      p.pollsAtExit = ctx.bridge.runStateOf(p.session)?.polls ?? 0;
      noteWritten(launch.id);
      cards?.processEnded(p);
      // A hand-off waiting for this process counts the bridge's polls from now: any later one is the Terminal's Pi.
      if (handoffs.get(p.session)?.pid === proc.pid) handingOff(p.session);
      // Never into a launch folder a Delete removed meanwhile.
      if (existsSync(ctx.launchDir(launch.id))) {
        ctx.startLog(launch.id, `${BIN} ${p.session}: exited ${code}${p.ending ? ` (${p.ending})` : ""}${p.stderr.trim() ? `\n[stderr]\n${p.stderr.trim().slice(-2000)}` : ""}`);
      }
      threads?.onChange();
      return code;
    });
    procs.set(p.session, p);
    handedBack.delete(p.session);
    // Asked as it is sent: Open in Terminal meanwhile takes the go-on back, even when the Terminal then fails.
    const words = cancelled() ? null : first();
    if (words) {
      p.pickup = true;
      send(p, { type: "prompt", message: words, streamingBehavior: "followUp", id: `inbox-${++rpcIds}` });
    }
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          // Strict JSONL: LF only (U+2028 is valid inside a JSON string).
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at).replace(/\r$/, "");
            buffer = buffer.slice(at + 1);
            if (line.trim()) onLine(p, line);
          }
        }
      } catch {
        // The pipe closed with the process.
      }
    })();
    void (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) p.stderr = `${p.stderr}${decoder.decode(chunk, { stream: true })}`.slice(-8000);
      } catch {
        // Closed.
      }
    })();
    let state = await request(p, { type: "get_state" }, readyMs);
    let got = piStateOf(state);
    /** Why it is refused though it answered (null: not for one of these reasons). */
    let refusal: { text: string; stray?: true } | null = null;
    if (got && session === null && flavor.ids === "agent" && !freshSession(got, p)) {
      // Not a new session: Oh My Pi's Auto Resume reopened the newest one in this folder (main.ts createSessionManager,
      // `continueRecent`), in RPC mode too. A new one is asked for; nothing is sent to the one it reopened.
      const reopened = got.id;
      ctx.startLog(launch.id, `${BIN} ${argv.slice(1).join(" ")}: it opened session ${reopened} (${got.messageCount ?? "?"} messages${got.file ? `, ${got.file}` : ""}), not a new one; asking for a new session`);
      const fresh = await request(p, { type: "new_session" }, readyMs);
      state = fresh?.success === true ? await request(p, { type: "get_state" }, readyMs) : null;
      got = piStateOf(state);
      // New now: its id another, no conversation in it (its file is on disk already, with its header alone).
      if (!got || got.id === reopened || !freshSession(got, p, false)) {
        got = null;
        refusal = { text: `${NAME} reopened an earlier session instead of starting a new one, so nothing was sent. Turn off Auto Resume in ${NAME}'s settings, then try again.` };
      }
    } else if (got && session !== null && got.id.toLowerCase() !== session.toLowerCase()) {
      // `--resume <id>` may open the conversation's newer copy (a sibling file that continues it) or a fork of it
      // (a session that moved away): another id. Taken for this thread only when its header leads back to ours.
      const record = readRecord(launch.id);
      const dirs = [...new Set([got.file ? dirname(got.file) : null, record ? dirname(record.file) : null].filter((dir): dir is string => !!dir))];
      // Never an id another thread here has (or another process of the Inbox's runs): that is that thread's conversation.
      if (flavor.ids === "agent" && got.file && !knownIds(p).has(got.id.toLowerCase()) && piSessionContinues(got.file, got.id, session, dirs)) {
        ctx.startLog(launch.id, `${BIN} ${argv.slice(1).join(" ")}: session ${session} continues as ${got.id} (${got.file})`);
      } else {
        got = null;
        refusal = flavor.ids === "agent" ? { text: STRAY(NAME), stray: true } : null;
      }
    }
    if (state?.success === true && got) {
      p.ready = true;
      const id = got.id;
      if (id !== p.session) {
        procs.delete(p.session);
        procs.set(id, p);
        handedBack.delete(id);
        p.session = id;
      }
      if (session === null) {
        for (const write of p.later?.splice(0) ?? []) write();
        // Oh My Pi takes no name on argv: the thread's name, as Pi's `--name` gives it.
        if (name.trim()) await request(p, { type: "set_session_name", name: name.trim() }, 5_000);
      }
      if (got.file) writeRecord(launch.id, { file: got.file, written: existsSync(got.file) });
      ctx.startLog(launch.id, `${BIN} ${argv.slice(1).join(" ")}\nready: session ${id}${got.file ? `, ${got.file}` : ""}`);
      return { ok: true, session: id };
    }
    // Whether it ended by itself: then its stderr says why. Still running, it did not answer in time, and its
    // stderr is only what Pi prints on the way up (a new session's "No project session found…").
    const endedItself = p.exited;
    // Never leave a process running that did not come up as the session asked for.
    if (!p.exited) {
      closeChildInput(p.proc.stdin as ChildInput);
      killLaunchChild(p.proc, ctx.platform, "SIGTERM");
    }
    await Promise.race([p.ended, Bun.sleep(2_000)]);
    // Ended before it answered with the launch's own flags on argv (an older one that refuses them): once more without.
    if (endedItself && state === null && extra.length > 0 && !cancelled()) {
      ctx.startLog(launch.id, `${BIN} ended before it answered with ${extra.filter((arg) => arg.startsWith("--")).join(" ")}: again without them`);
      const again = await spawnPi(launch, session, name, login, cancelled, false, first);
      return again.ok ? { ...again, bare: true } : again;
    }
    const said = endedItself ? p.stderr.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200) : undefined;
    const why = refusal?.text ?? said ?? (state ? String(state.error ?? "It answered something else") : endedItself ? "It exited before it answered" : `It did not answer within ${Math.round(readyMs / 1000)} s`);
    return { ok: false, cancelled: false, missing: false, text: piCause(why), output: `${BIN} ${argv.slice(1).join(" ")}\n${p.stderr.trim().slice(-2000)}`, ...(refusal?.stray ? { stray: true as const } : {}) };
  };

  /** End a process: abort its turn, close its stdin (Pi then shuts down), and signal it only if it lingers. */
  const end = async (p: PiProcess, why: PiEnding): Promise<number | null> => {
    if (p.exited) return p.exitCode;
    p.ending ??= why;
    await request(p, { type: "abort" }, 2_000);
    closeChildInput(p.proc.stdin as ChildInput);
    const code = await Promise.race([p.ended, Bun.sleep(STOP_MS).then(() => null)]);
    if (code !== null) return code;
    if (!p.exited) killLaunchChild(p.proc, ctx.platform, "SIGTERM");
    return Promise.race([p.ended, Bun.sleep(2_000).then(() => {
      if (!p.exited) killLaunchChild(p.proc, ctx.platform, "SIGKILL");
      return null;
    })]);
  };

  /** The Inbox stops: every process gets abort, then the end of its stdin; a restart under way starts nothing. */
  const close = () => {
    for (const mark of spawning.values()) mark.cancel = "stop";
    for (const p of procs.values()) {
      if (p.exited) continue;
      p.ending ??= "close";
      send(p, { type: "abort", id: `inbox-${++rpcIds}` });
      closeChildInput(p.proc.stdin as ChildInput);
      // The next Inbox reads it: a file Pi wrote in this run counts as written.
      noteWritten(p.launchId);
      // Fires only while the Inbox still runs; past its exit, the next Inbox starts nothing beside a Pi that lingers (`othersOn`).
      const timer = setTimeout(() => {
        if (!p.exited) killLaunchChild(p.proc, ctx.platform, "SIGTERM");
      }, 2_000);
      (timer as { unref?: () => void }).unref?.();
    }
  };

  const nameOf = (launch: InboxLaunchRecord) => {
    const root = threads?.rootOf(launch.id);
    // A reply's launch takes its thread's name.
    const head = root ? (threads!.store.message(root.thread_id) ?? root) : null;
    return head?.thread_name ?? head?.subject ?? "Inbox";
  };

  type ResumeResult = LaunchHostResult & { failure: { code: "untrusted" | "failed"; text: string } | null; session?: string };
  const nothing = (text: string): ResumeResult => ({ exitCode: 0, text, failure: null });
  const say = (words: string) => `echo ${shellQuote(words)}`;

  /**
   * Open in Terminal with the Inbox's process running: it ends only once the terminal shows (its shell names
   * the session), so a Terminal that did not open stops nothing. None within `TERMINAL_OPEN_MS`: the hand-off
   * is withdrawn and the Inbox's Pi keeps the session. With no listing (ps could not run) it ends at once.
   */
  const openedMark = (launchId: string) => join(ctx.launchDir(launchId), "terminal-opened");
  const handOver = async (p: PiProcess, session: string) => {
    const until = Date.now() + terminalOpenMs;
    while (!p.exited && Date.now() < until) {
      // Withdrawn (Terminal did not open): the Inbox's Pi keeps the session.
      if (handoffs.get(session)?.pid !== p.proc.pid) return;
      if (windows ? existsSync(openedMark(p.launchId)) : (othersOn(session, true) ?? [p]).length > 0) {
        await end(p, "handoff");
        return;
      }
      await Bun.sleep(300);
    }
    if (!p.exited && handoffs.get(session)?.pid === p.proc.pid) {
      handoffs.delete(session);
      ctx.log(`Inbox launch ${p.launchId}: no terminal took ${NAME} session ${session}; the Inbox's ${NAME} keeps it`);
      threads?.onChange();
    }
  };

  /** The highest bridge poll count seen per session: a session held elsewhere reads one above it (Stop waits for a higher one). */
  const pollsSeen = new Map<string, number>();

  let choiceKey: string | null = null;
  const choiceLists = launchChoiceCache(async () => {
    if (!flavor.choices) return null;
    const e = await ctx.environment();
    const path = e.which(BIN);
    if (!path) return null;
    const own = flavor.lists;
    const cwd = own ? { cwd: ctx.homeDir } : {};
    // Help with no `--thinking` (an older Pi) means no menu.
    const argv = (...args: string[]) => windows ? launchCliArgv([path, ...args], ctx.platform, e.which) : [path, ...args];
    const help = await e.run(argv("--help"), { timeoutMs: LAUNCH_CHOICES_RUN_MS, ...cwd });
    if (help.exitCode !== 0 || help.timedOut || !(own?.help ?? /--thinking <level>/).test(help.stdout)) return null;
    if (own) {
      const models = await e.run([path, ...own.models], { timeoutMs: options.listsRunMs ?? own.runMs, outputCap: own.outputCap, ...cwd });
      return models.timedOut ? null : own.parse(help.stdout, models.exitCode === 0 ? models.stdout : null);
    }
    const models = await e.run(argv("--list-models"), { timeoutMs: LAUNCH_CHOICES_RUN_MS });
    return parsePiChoices(help.stdout, models.exitCode === 0 && !models.timedOut ? models.stdout : null);
  });

  /** The Pis that run `session` now by `listing` (argv or claim), not one this Inbox runs in the background. */
  const piRexPids = (session: string, listing: string): number[] => {
    const own = [...procs.values()].filter((p) => !p.exited).map((p) => p.proc.pid);
    return piSessionProcesses(listing, session, own, readPiSessionClaims(ctx.dataDir), flavor.sessionFlag).flatMap((found) => (found.pid !== process.pid ? [found.pid] : []));
  };

  const host = {
    agent: flavor.agent,
    name: NAME,
    connector: "extension",
    // Of a login-shell read: where it keeps its settings (plugins) and sessions.
    shellNames: flavor.shellNames,

    /** The command on the plain env's PATH, new enough, and Plannotator's Pi extension installed for it (it is what connects the session). */
    async available(): Promise<LaunchAvailability> {
      const e = await ctx.environment();
      const path = e.which(BIN);
      // Pi has said nothing more since remote launch came; Oh My Pi says it is not installed, as Codex does.
      if (!path) return { ok: false, missing: true, reason: `${BIN} is not on the Inbox's PATH`, ...(flavor === PI_FLAVOR ? {} : { code: "missing" as const }) };
      // The files read first: no start at all while the extension is not there.
      const extension = flavor.extension(envOf, ctx.homeDir, agentDir());
      if (!extension.ok) return { ok: false, missing: false, reason: extension.reason, ...(extension.code ? { code: extension.code } : {}) };
      let reported: string;
      try {
        reported = (await (windows
          ? e.run(launchCliArgv([path, "--version"], ctx.platform, e.which), { timeoutMs: 10_000 })
          : agentVersionRun(e, path, { timeoutMs: 10_000 }))).stdout;
      } catch (error) {
        return { ok: false, missing: false, reason: error instanceof Error ? error.message : String(error) };
      }
      const version = parsePiVersion(reported);
      // Oh My Pi says it is too old, as Claude Code, Codex and OpenCode do: a linked computer's window names it too old;
      // on this computer the row is simply absent, as for the others.
      if (!version || !versionAtLeast(version, flavor.minVersion)) return { ok: false, missing: false, reason: `${NAME} ${version ?? "?"} is older than ${flavor.minVersion}`, ...(flavor === PI_FLAVOR ? {} : { code: "too_old" as const }) };
      choiceKey = `${path}@${version}`;
      return { ok: true, version };
    },

    choices: () => choiceLists(choiceKey),

    /** Pi has no permission modes: nothing to fix on the record. */
    // Settings → Agents' full permissions, once turned on, for an agent that asks (Oh My Pi); Pi never asks.
    startOf: () => (flavor.launchArgs ? launchSettingStartOf(ctx) : { full: false, ownMode: false, bypass: false }),
    /** Pi never refuses a folder: in RPC mode its project trust only decides which project resources load. */
    trusts: () => true,

    /** Pi on the id the Inbox picks now; Oh My Pi on its own, as its `get_state` says it. */
    async start(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv }) {
      const result = await spawnPi(launch, flavor.ids === "inbox" ? randomUUID() : null, input.name, input.login, () => false);
      if (!result.ok) {
        ctx.startLog(launch.id, result.output);
        return { ok: false as const, code: result.missing ? ("missing" as const) : ("failed" as const), text: result.text };
      }
      // Up only without its flags: full permissions did not reach it, and the record says so.
      return { ok: true as const, session: result.session, ref: result.session, ...(result.bare && launch.full_permissions ? { notFull: true as const } : {}) };
    },

    /**
     * Start in Rex: interactive Pi in the folder on the session id the Inbox picks now (or the same one again), with
     * the Inbox tool on and this Inbox's data dir, as Open in Terminal runs it. The extension connects it at its
     * start, as that id, and takes the root as its first turn: the message is never on the command line.
     */
    /** Start in Rex: a Pi lists as `pi` alone, so the claim its extension wrote (this Inbox's data dir) says which session it runs. */
    runsSession(session: string, listing: string) {
      return piRexPids(session, listing).length > 0;
    },

    /**
     * The Pis Stop signals: one whose argv names the session, or one by its claim only while that claim is from this
     * process's own life (written after it started). A pid another Pi reused, under a claim a Pi that died left, never.
     */
    async sessionPids(session: string, listing: string) {
      const own = [...procs.values()].filter((p) => !p.exited).map((p) => p.proc.pid);
      const byArgv = new Set(piSessionProcesses(listing, session, own, []).map((found) => found.pid));
      const claims = readPiSessionClaims(ctx.dataDir);
      const out: number[] = [];
      for (const pid of piRexPids(session, listing)) {
        if (byArgv.has(pid)) {
          out.push(pid);
          continue;
        }
        const claim = claims.find((c) => c.pid === pid && c.session.toLowerCase() === session.toLowerCase());
        let written: number | null = null;
        try {
          written = claim ? statSync(piSessionClaimFileOf(ctx.dataDir, claim.session, claim.pid)).mtimeMs : null;
        } catch {
          written = null;
        }
        const started = written === null ? null : await inboxProcessStartedAt(pid);
        if (written !== null && started !== null && started <= written + 1000) out.push(pid);
      }
      return out;
    },

    async rexCommand(launch: InboxLaunchRecord, input: { name: string; login: LaunchEnv; resume: boolean; fresh?: boolean }) {
      const session = input.resume && launch.session ? launch.session : randomUUID();
      const dataDir = dataDirArg();
      const choice = launchChoiceArgs(PI, { model: launch.model, effort: launch.effort });
      const env = ["PLANNOTATOR_INBOX_TOOL=1", ...(dataDir ? [`PLANNOTATOR_DATA_DIR=${dataDir}`] : [])];
      // Named for its thread, as a background start is (`piArgv`): without it Pi names the session itself, and the list's
      // row reads that name. A session started again keeps the name it has (the person may have renamed it), as Claude's.
      // One that never took a turn (`fresh`) is named as a first start is.
      const named = input.resume && !input.fresh ? [] : ["--name", input.name.trim() || "Inbox"];
      const command = windows
        ? powerShellInFolder(launch.folder, `${env.map((one) => `$env:${one.slice(0, one.indexOf("="))} = ${powerShellLiteral(one.slice(one.indexOf("=") + 1))}; `).join("")}pi ${["--session-id", session, ...named, ...choice].map((arg) => powerShellQuote(arg.replace(/"/g, "'"))).join(" ")}`)
        : `cd ${shellQuote(launch.folder)} && exec env ${[...env, "pi", "--session-id", session, ...named, ...choice].map(shellQuote).join(" ")}`;
      return { ok: true as const, session, ref: session, command };
    },

    /** What this Inbox's processes say: running (busy or idle), stopped once one ended, absent when none ran here. */
    async sessions() {
      return (ref: string) => {
        const p = procs.get(ref);
        if (!p) return "absent" as const;
        return p.exited ? { status: null, state: "stopped", waitingFor: null } : { status: p.busy ? "busy" : "idle", state: "running", waitingFor: null };
      };
    },

    /**
     * The extension's bridge poll (as any Pi session's): the Terminal's Pi counts too. While the session is
     * open in a terminal and that Pi is not on the bridge (yet, or again after an Inbox restart), it reads as
     * held: the reply waits for that Pi, and the engine starts nothing beside it.
     */
    live(session: string): LaunchLive | null {
      const real = ctx.bridge.runStateOf(session);
      if (real) {
        pollsSeen.set(session, Math.max(pollsSeen.get(session) ?? 0, real.polls));
        // Its output is known only on the Inbox's own process: a Pi open in a terminal can't tell.
        const p = running(session);
        return p ? { ...real, lastOutputAt: p.outputAt ?? null, callOpen: p.openTools.size > 0 } : real;
      }
      if (handingOff(session) || heldElsewhere(session)) return { busy: null, busySince: null, polls: (pollsSeen.get(session) ?? 0) + 1 };
      return null;
    },

    /** The error its last run ended in, once noted (its note is already in the thread), on this Inbox's process. */
    turnError(_launch: InboxLaunchRecord, session: string): LaunchTurnError | null {
      return running(session)?.failed ?? null;
    },

    /**
     * A new process on the same `--session-id`: Pi reopens the session file, and the waiting reply is delivered.
     * Nothing starts while one runs and is connected, while Open in Terminal's hand-off holds, or once a Stop,
     * Delete or Open in Terminal came during the restart; a process that runs but never connected is ended first.
     */
    async resume(launch: InboxLaunchRecord): Promise<ResumeResult> {
      const session = launch.session_ref!;
      // Never an id that is not one on argv (`--resume <id>`): a record from elsewhere could hold anything.
      if (!piSessionIdOk(session)) return { exitCode: 1, text: `not a session id: ${JSON.stringify(session).slice(0, 80)}`, failure: { code: "failed", text: `${NAME} did not start again.` } };
      if (spawning.has(session)) return nothing("starting already");
      if (handingOff(session) || heldElsewhere(session)) return nothing(`open in a terminal: that ${NAME} takes the reply; nothing started here`);
      const old = running(session);
      if (old && ctx.bridge.runStateOf(session)) return nothing("already running here");
      // Marked before the first await: a Stop, Delete or Open in Terminal from now on cancels this restart.
      let finish!: () => void;
      const mark: PiSpawning = { cancel: null, done: new Promise<void>((done) => (finish = done)) };
      spawning.set(session, mark);
      const cancelledText = () => (mark.cancel === "stop" ? "stopped during the restart" : "opened in Terminal during the restart");
      try {
        // Running but never connected (Try again): that one ends, a new one starts.
        if (old) await end(old, "restart");
        // A cut turn's process (the last Inbox's) is gone before the session reopens: never two writers on it.
        const cut = goOn.get(session);
        if (cut) await acpTurnProcessGone(cut, () => mark.cancel !== null, (line) => ctx.startLog(launch.id, line));
        const login = await ctx.loginEnv().catch((): LaunchEnv => ({}));
        if (mark.cancel) return nothing(`${cancelledText()}: nothing started`);
        // Never a second writer: any other process on this session (a terminal's Pi, or the shell about to start
        // it; an RPC Pi an earlier Inbox could not end) keeps this restart off.
        const others = windows ? windowsOthersOn(await readWindows(), session) : othersOn(session, true);
        if (mark.cancel) return nothing(`${cancelledText()}: nothing started`);
        if (others === null) {
          const lookup = windows ? "Windows process lookup" : "ps";
          const why = windows ? "the Windows process lookup failed" : `${ps} -A -ww -o pid=,ppid=,command= did not run`;
          ctx.startLog(launch.id, `${BIN} ${session}: ${why}, so no one can tell whether another ${NAME} runs this session; nothing started`);
          return { exitCode: 1, text: windows ? why : `${ps} did not run`, failure: { code: "failed", text: `The Inbox could not list processes (${lookup}), so it cannot tell whether another ${NAME} runs this session. ${NAME} did not start again.` } };
        }
        const terminal = others.find((found) => !found.rpc);
        if (terminal) {
          elsewhere.add(session);
          ctx.log(`Inbox launch ${launch.id}: pid ${terminal.pid} runs ${NAME} session ${session} in a terminal; nothing started`);
          return nothing(`pid ${terminal.pid} runs this session in a terminal: the reply waits for that ${NAME}; nothing started`);
        }
        if (others.length > 0) {
          const pid = others[0]!.pid;
          ctx.log(`Inbox launch ${launch.id}: pid ${pid} still runs ${NAME} session ${session}; not started again`);
          return { exitCode: 1, text: `pid ${pid} still runs ${BIN} --mode rpc ${flavor.sessionFlag} ${session}`, failure: { code: "failed", text: `${piArticled(NAME)} process from before (pid ${pid}) still runs this session, so it did not start again.` } };
        }
        const record = readRecord(launch.id);
        // It once answered `--resume` with a session that is not this one: said again, and nothing started (no loop of starts).
        if (record?.stray) return { exitCode: 1, text: `${BIN} ${session}: it answered with another session before; nothing started`, failure: { code: "failed", text: STRAY(NAME) } };
        const gone = record?.written === true && !existsSync(record.file);
        // An agent that picks its own ids continues a session only from its file (`--resume`): with none on disk there
        // is nothing to continue (it never saved one: stopped before its first answer; or the file was removed).
        if (flavor.ids === "agent" && record && !existsSync(record.file)) {
          const text = gone ? `${NAME}'s session file for this thread is gone (${ctx.displayFolder(record.file)}), so it can't continue it.` : `${NAME} had not saved this session yet, so there is nothing to continue.`;
          ctx.startLog(launch.id, `${BIN} ${session}: no session file at ${record.file}; nothing started`);
          return { exitCode: 1, text: `no session file at ${record.file}`, failure: { code: "failed", text: `${text} Start a new ${NAME} session.` } };
        }
        // Its turn was cut short by the Inbox's exit: it goes on once (a waiting reply the extension hands may run first).
        const result = await spawnPi(launch, session, nameOf(launch), login, () => mark.cancel !== null, true, () => (goOn.has(session) ? RESTART_WORDS : null));
        if (result.ok) goOn.delete(session);
        // (Oh My Pi's `--resume` reopens its file; Pi's `--session-id` makes the session when it has none.)
        if (mark.cancel) {
          const p = running(result.ok ? result.session : session);
          if (p) await end(p, mark.cancel);
          return nothing(`${cancelledText()}: ${p ? "ended as it came up" : "nothing started"}`);
        }
        if (!result.ok) {
          if (result.stray && record) writeRecord(launch.id, { ...record, stray: true });
          return { exitCode: 1, text: result.output, failure: { code: "failed", text: result.text } };
        }
        // Oh My Pi went on in a newer copy of this conversation (another id that leads back to this one): the thread takes it.
        if (result.session !== session) return { exitCode: 0, text: `${BIN} ${flavor.sessionFlag} ${session}: ready as ${result.session}`, failure: null, session: result.session };
        if (gone) {
          ctx.startLog(launch.id, `${BIN} ${session}: its session file ${record!.file} is gone; ${NAME} started the session again empty`);
          note(launch.id, session, `${NAME}'s session file for this thread is gone (${ctx.displayFolder(record!.file)}), so ${NAME} continues with no memory of what came before.`, `pi-gone-${launch.id}-${Date.now()}`);
        }
        return nothing(`${BIN} ${flavor.sessionFlag} ${session}: ready`);
      } catch (error) {
        // Never a go-on that fails every later start: the reply and Try again then start the session as usual.
        goOn.delete(session);
        throw error;
      } finally {
        // Stopped or opened in Terminal meanwhile: the cut turn is the person's now.
        if (mark.cancel) goOn.delete(session);
        spawning.delete(session);
        finish();
      }
    },

    /** The process ends (abort, then its stdin); a restart under way is cancelled and waited for. */
    async stop(ref: string): Promise<LaunchHostResult> {
      const cut = goOn.get(ref);
      if (cut) clearAcpTurn(cut.dir);
      goOn.delete(ref);
      const mark = spawning.get(ref);
      if (mark) mark.cancel = "stop";
      const p = running(ref);
      const code = p ? await end(p, "stop") : null;
      if (mark) {
        await mark.done;
        return { exitCode: 0, text: "stopped during a restart: nothing left running" };
      }
      if (!p) return { exitCode: 0, text: "not running in this Inbox" };
      return { exitCode: code ?? 1, text: code === null ? "did not end; killed" : `ended ${code}` };
    },
    /** Pi keeps no list of sessions: nothing to remove (its session file stays, as a transcript does). */
    remove: async (): Promise<LaunchHostResult> => ({ exitCode: 0, text: `${NAME} keeps no session list` }),
    /**
     * Delete of a scratch folder: the Pi session files whose header names that folder exactly, in Pi's default
     * sessions folder for it, and that folder once empty. Nothing else, never through a link.
     */
    async purge(folder: string): Promise<LaunchHostResult & { skipped?: string }> {
      // Pi names the folder as resolved; one reached through a link may be named either way.
      const names = new Set([resolve(folder)]);
      try {
        names.add(realpathSync(folder));
      } catch {}
      const removed: string[] = [];
      let dirs = 0;
      for (const dir of new Set([...names].flatMap((cwd) => flavor.sessionDirs(agentDir(), cwd, ctx.homeDir, envOf)))) {
        try {
          if (!lstatSync(dir).isDirectory()) continue;
        } catch {
          continue;
        }
        dirs += 1;
        let entries: string[];
        try {
          entries = readdirSync(dir);
        } catch (error) {
          // Unreadable (permissions): Delete goes on, and keeps that folder's files.
          ctx.log(`Inbox launch: ${NAME} sessions folder ${dir} could not be read (${error instanceof Error ? error.message : String(error)}); kept`);
          continue;
        }
        for (const name of entries) {
          const file = join(dir, name);
          try {
            const header = name.endsWith(".jsonl") && lstatSync(file).isFile() ? piSessionCwd(file) : null;
            if (!header || !names.has(header)) continue;
            rmSync(file, { force: true });
            removed.push(name);
          } catch {
            // One file that can't be read or removed stays; the rest go.
          }
        }
        try {
          if (readdirSync(dir).length === 0) rmdirSync(dir);
        } catch {}
      }
      if (dirs === 0) return { exitCode: 0, text: "", skipped: `no ${NAME} sessions folder for it` };
      return { exitCode: 0, text: `removed ${removed.length} ${NAME} session file(s)` };
    },

    /**
     * Only while nothing else has the session: no process of the Inbox's, no restart, no hand-off, no
     * terminal's Pi on it, and no Pi on the bridge as it (one the person started from this command: a poll
     * after the Inbox's own process ended).
     */
    attach(launch: InboxLaunchRecord): string | null {
      const session = launch.session_ref;
      if (!session || running(session) || spawning.has(session) || handingOff(session) || heldElsewhere(session)) return null;
      const live = ctx.bridge.runStateOf(session);
      if (live && live.polls > (procs.get(session)?.pollsAtExit ?? -1)) return null;
      return piAttachCommand(launch.folder, session, dataDirArg(), flavor, ctx.platform);
    },
    /**
     * Open in Terminal: hand the session over. The Inbox's process ends once the terminal shows (its turn
     * aborted), and the command waits for it; a restart under way is cancelled; nothing starts here until the
     * hand-off is over. While a hand-off holds, or another process runs the session, only words.
     */
    // `untrusted` never holds: Pi trusts every folder.
    terminal(launch: InboxLaunchRecord, _untrusted?: boolean): string {
      // The session is the person's in Terminal now: no turn of it goes on by itself, now or after a restart.
      clearAcpTurn(ctx.launchDir(launch.id));
      if (!launch.session_ref) return windows ? powerShellInFolder(launch.folder, BIN) : shNeutral(`cd ${shellQuote(launch.folder)} && ${BIN}`);
      const session = launch.session_ref;
      goOn.delete(session);
      // Never a second Pi on the session: the first terminal's may still be starting.
      if (handingOff(session)) {
        return say(handoffs.get(session)?.sawLive ? `This ${NAME} session is open in another terminal. Quit ${NAME} there first.` : `This ${NAME} session is opening in another terminal. If you closed it, try again in a minute.`);
      }
      if ((othersOn(session, true)?.length ?? 0) > 0) return say(`This ${NAME} session is open in another process. Quit ${NAME} there first.`);
      const mark = spawning.get(session);
      const cancels = mark && mark.cancel === null ? mark : null;
      if (cancels) cancels.cancel = "handoff";
      const p = running(session);
      const wasHandedBack = handedBack.delete(session);
      const handoff: PiHandoff = { pid: p?.proc.pid ?? null, since: Date.now(), baseline: null, sawLive: false };
      handoffs.set(session, handoff);
      const attach = piAttachCommand(launch.folder, session, dataDirArg(), flavor, ctx.platform);
      const opened = openedMark(launch.id);
      if (windows) rmSync(opened, { force: true });
      const command = !p ? attach : windows ? powerShellOnceEnded(p.proc.pid, attach, opened) : piHandoffCommand(launch.folder, session, p.proc.pid, dataDirArg(), flavor);
      opening.set(session, { command, handoff, cancels, wasHandedBack });
      if (!p) handingOff(session);
      else void handOver(p, session);
      return command;
    },

    /** Terminal never opened: the hand-off this command made is withdrawn, and a restart it called off goes on. */
    terminalFailed(launch: InboxLaunchRecord, command: string) {
      const session = launch.session_ref;
      const opened = session ? opening.get(session) : undefined;
      if (!session || !opened || opened.command !== command) return;
      opening.delete(session);
      if (handoffs.get(session) !== opened.handoff) return;
      handoffs.delete(session);
      if (opened.wasHandedBack) handedBack.add(session);
      if (opened.cancels && opened.cancels.cancel === "handoff" && spawning.get(session) === opened.cancels) opened.cancels.cancel = null;
      ctx.log(`Inbox launch: Terminal did not open for ${NAME} session ${session}; the hand-off is withdrawn`);
      threads?.onChange();
    },

    /** An earlier Inbox closed (or died) during a turn of the session: its next `resume` tells it to go on (as `turnCut` in inbox-launch-acp.ts). */
    turnCut(launch: InboxLaunchRecord): boolean {
      const ref = launch.session_ref;
      const dir = ctx.launchDir(launch.id);
      const record = ref ? takeAcpTurn(dir, ref) : null;
      if (!ref || !record || record.goOn) return false;
      goOn.set(ref, { ...record, dir });
      return true;
    },

    /** No process of this Inbox's runs the session (it ended, or never ran here), and no restart is under way. */
    processEnded(ref: string): boolean {
      return !running(ref) && !spawning.has(ref);
    },

    /**
     * The context is kept for the thread notes; each sweep moves the hand-offs on. Pi asks nothing; Oh My Pi's approval
     * prompts are its flavor's cards (`flavor.cards`), answered over RPC here.
     */
    permissions(context: LaunchPermissionContext) {
      threads = context;
      cards =
        flavor.cards?.<PiProcess>(
          context,
          (p, requestId, value) => {
            if (p.exited) return false;
            send(p, value === null ? { type: "extension_ui_response", id: requestId, cancelled: true } : { type: "extension_ui_response", id: requestId, value });
            if (existsSync(ctx.launchDir(p.launchId))) ctx.startLog(p.launchId, `${BIN} approval ${requestId} answered ${value ?? "cancelled"} from the Inbox`);
            return true;
          },
          // Queued by Oh My Pi for the turn's next step (a turn that has ended starts again for it), after the answer above.
          (p, text) => {
            if (!p.exited) send(p, { type: "steer", message: text, id: `inbox-${++rpcIds}` });
          },
        ) ?? null;
      return {
        sweep() {
          for (const session of [...handoffs.keys()]) handingOff(session);
          cards?.sweep();
        },
        withdrawAll(root: InboxMessage) {
          cards?.withdrawAll(root);
        },
        forget(launchId: string) {
          cards?.forget?.(launchId);
        },
      };
    },

    /** The words after "Pi stopped." when the person did not press Stop: why this session is not running. */
    stoppedNote(launch: InboxLaunchRecord): string | null {
      const session = launch.session_ref;
      if (!session) return null;
      if (handoffs.has(session)) return flavor === PI_FLAVOR ? PI_HANDOFF_NOTE : `It is open in Terminal: that ${NAME} takes your replies while it runs.`;
      // An agent that continues a session only from its file, which it never wrote: a reply has nothing to continue.
      if (flavor.ids === "agent") {
        const record = readRecord(launch.id);
        // `--resume` once answered with a session that is not this one: a reply is refused with these words, so the line says them.
        if (record?.stray) return STRAY(NAME);
        if (record && !record.written && !existsSync(record.file)) return piUnsavedNote(NAME);
      }
      if (handedBack.has(session)) return PI_HANDED_BACK_NOTE;
      const p = procs.get(session);
      // It ended on its own (a crash, or Pi quit): not the Inbox's doing.
      if (p?.exited && p.ending === null) return `${NAME} ended on its own (exit ${p.exitCode ?? "unknown"}). Your reply continues it.`;
      return flavor === PI_FLAVOR ? PI_STOPPED_NOTE : piStoppedNote(NAME);
    },

    close,
  } satisfies LaunchHost;
  return host;
}

/** The stopped line after an Inbox restart, for an agent built on Pi: "An Oh My Pi session runs only while the Inbox runs. Your reply continues it." */
export function piStoppedNote(name: string): string {
  return `${piArticled(name)} session runs only while the Inbox runs. Your reply continues it.`;
}

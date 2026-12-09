/**
 * "Your own start command" (issue #4209): a place under New message's "Starts in" that the person adds in config.json
 * (`inboxStarts`). On Send the Inbox runs their command with the message, the thread and a one-time pairing; the agent
 * that command starts (anywhere: another machine, a container) answers in the thread as a paired cloud agent does.
 * The Inbox knows nothing about where it runs. Server side: packages/server/inbox-own-start.ts.
 */

/** A Send's `to.launch.start_in` for a configured entry: `own:<its name>`. */
export type InboxStartInOwn = `own:${string}`;

/** At most this many entries are read from config.json; the rest are left out with a log line. */
export const INBOX_OWN_STARTS_MAX = 8;
/** An entry's name: what New message shows. */
export const INBOX_OWN_START_NAME_MAX = 40;
/** A command: at most this many arguments, each at most this long. */
export const INBOX_OWN_START_ARGS_MAX = 32;
export const INBOX_OWN_START_ARG_MAX = 1024;
/** A start that has not exited by then is stopped and failed. */
export const INBOX_OWN_START_TIMEOUT_MS = 600_000;

/** A name New message can show and a Send can name: letters, digits, spaces and `. _ -`, not blank. */
export const inboxOwnStartNameOk = (value: unknown): value is string =>
  typeof value === "string" && value.length <= INBOX_OWN_START_NAME_MAX && /^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(value) && value.trim() === value;

export const isInboxStartInOwn = (value: unknown): value is InboxStartInOwn => typeof value === "string" && value.startsWith("own:") && inboxOwnStartNameOk(value.slice(4));

/** The entry's name in a Send's `start_in`. */
export const inboxOwnStartName = (id: InboxStartInOwn): string => id.slice(4);

/** Where a start is: `starting` (its command runs), `waiting` (it exited 0, the agent has not called in), `connected`, `failed`, `stopped`. */
export type InboxOwnRunLink = "starting" | "waiting" | "connected" | "failed" | "stopped";

/** The run line's words (`InboxRun.own`): `cause` is the failed command's last stderr line. */
export function inboxOwnRunWords(name: string, link: InboxOwnRunLink, cause: string | null, stopCommand: boolean): string {
  if (link === "starting") return `Starting on ${name}…`;
  if (link === "waiting") return `Started on ${name}. Waiting for it to connect.`;
  if (link === "connected") return `Connected on ${name}`;
  if (link === "failed") return cause ? `Did not start on ${name}: ${cause}` : `Did not start on ${name}.`;
  return stopCommand ? `Stopped on ${name}.` : `Stopped. Its pairing ended; ${name} has no stop command, so its machine may still run.`;
}

/** Stop's tip. */
export const inboxOwnStopTip = (name: string, stopCommand: boolean): string =>
  stopCommand ? `Runs ${name}'s stop command and ends its pairing.` : `Ends its pairing. ${name} has no stop command.`;

/** New message's right column for an entry: nothing to pick there. */
export const inboxOwnStartNothing = (name: string): string => `Nothing to pick. Send runs ${name}'s start command from config.json.`;

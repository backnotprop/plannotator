/**
 * Herdr (herdr.dev: Herdr Core, the `hc` runtime, and the Herdr app that shows its terminals as spaces and tabs) as a
 * place new agents start (Settings → Agents' "Start new agents in" Herdr, as Rex is). Only modern Herdr: the old
 * terminal multiplexer (`herdr`, Herdr 1) counts as not on this computer. The Inbox talks to Herdr Core's documented
 * JSON-RPC socket only (`hello`, `terminal.run`, `terminal.get`, `terminal.kill`, `terminal.list`), never the app's own
 * files.
 *
 * Every sentence here is Rex's (or Orca's, where Rex has none), with Herdr's name.
 */

export const INBOX_HERDR_NAME = "Herdr";

/**
 * The oldest Herdr Core the Inbox starts agents in: 0.1.17. `outlive_parent` came in 0.1.13; from 0.1.17 on a Mac the
 * core runs apart from the app (its own launchd job), so quitting Herdr no longer stops the agents in it
 * (herdr-core CHANGELOG 0.1.17, herdr-app#294). An agent the Inbox starts has to outlive both the Inbox and the window.
 */
export const INBOX_HERDR_MIN_VERSION = "0.1.17";

/** Settings → Agents, Herdr chosen while Herdr Core doesn't answer (Rex's and Orca's sentence with Herdr's name). */
export const INBOX_HERDR_NOT_HERE_SETTINGS = "Herdr isn't open on this computer now, so new agents start in the background until it is.";
/** Settings → Agents, Herdr chosen while it is not on this computer (Orca's sentence with Herdr's name). */
export const INBOX_HERDR_MISSING_SETTINGS = "Herdr isn't on this computer, so new agents start in the background.";
/** Settings → Agents, Herdr chosen while its core is older than INBOX_HERDR_MIN_VERSION (Orca's "Update Orca to …" with Herdr's reason). */
export const INBOX_HERDR_TOO_OLD = `Update Herdr to ${INBOX_HERDR_MIN_VERSION} or later so it can start agents from the Inbox.`;

/** The run line, while Herdr is asked for the tab, and once it made it (Rex's "Started in <where>"). */
export const inboxHerdrStartingWords = (agent: string): string => `Starting ${agent} in Herdr…`;
export const INBOX_HERDR_STARTED = "Started in Herdr";

/** A start in Herdr whose session never connected: the failed line opens with these in place of "… didn't start." (Rex's). */
export const inboxHerdrNotConnectedWords = (agent: string): string => `${agent} opened in Herdr but hasn't connected to the Inbox.`;

/** The run line of an agent Herdr couldn't take, started in the background instead (Rex's and Orca's words). */
export const INBOX_HERDR_AWAY = "Herdr isn't open on this computer, so it started in the background.";
export const INBOX_HERDR_MISSING = "Herdr isn't on this computer, so it started in the background.";
export const INBOX_HERDR_REFUSED = "Herdr didn't open a tab for it, so it started in the background.";

/** The run line's words for a launch that asked for Herdr and started in the background instead; null otherwise. */
export function inboxHerdrFallbackWords(herdr: { unavailable?: true; refused?: true; missing?: true } | null | undefined): string | null {
  return herdr?.missing ? INBOX_HERDR_MISSING : herdr?.unavailable ? INBOX_HERDR_AWAY : herdr?.refused ? INBOX_HERDR_REFUSED : null;
}

/** A reply to an agent that ran in Herdr while it may still run (Rex's held lines with Herdr's name). */
export const inboxHerdrMayRunWords = (agent: string): string => `${agent} may still be running in Herdr. Your reply waits for it to connect, or starts it again in a minute or two.`;
/** Try again on an agent in Herdr the Inbox may not have heard from since it started (Rex's). */
export const INBOX_HERDR_MAY_RUN = "It may still be running in Herdr. Try again in a minute.";

/**
 * Stop, Open in Terminal, and a reply's restart of an agent in Herdr (Rex's words with Herdr's name). Herdr's Stop ends
 * the program and leaves its tab (it shows that it ended), so a refused Stop says Herdr didn't stop it.
 */
export const INBOX_RUN_IN_HERDR_STOP = "Herdr didn't stop it. Stop it in its tab there.";
export const INBOX_RUN_IN_HERDR_NO_ANSWER = "Herdr didn't answer. Stop it in its tab there.";
export const INBOX_RUN_IN_HERDR_NO_TAB = "The Inbox doesn't know its tab in Herdr. Stop it in its tab there.";
export const INBOX_RUN_IN_HERDR_OPEN = "This agent runs in Herdr. Open its tab there.";
export const INBOX_HERDR_NOT_HERE_AGAIN = "Herdr isn't open on this computer.";
export const INBOX_HERDR_REFUSED_AGAIN = "Herdr didn't open a tab for it.";

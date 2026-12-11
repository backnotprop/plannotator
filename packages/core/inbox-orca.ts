/**
 * Orca (orca.dev, github.com/stablyai/orca), the desktop app that hosts coding agents as chats in its own window, as a
 * place new agents start (Settings → Agents' "Start new agents in" Orca, as T3 Code is). Only Orca's documented
 * command line is used (`orca agent launch`, `orca repo list` / `repo add`, `orca status`), never its internals.
 */

/** The host an Orca chat's launch record is settled on (`to.host`), and the host name the Inbox already shows for it. */
export const INBOX_ORCA_HOST = "orca";
export const INBOX_ORCA_NAME = "Orca";

/**
 * The Inbox's agents that can start as an Orca chat, by the id Orca's `--agent` takes (Orca 1.4.281,
 * src/shared/agent-launch/catalog/tui-agent-config.ts). A Claude in an Orca chat reaches the Inbox through
 * Plannotator's Claude Code mod (CLAUDE_CODE_ENTRYPOINT=orca, #3325). A Codex there reaches it through the Inbox
 * tools in the person's own Codex config, the way a Codex started in the background does: its first prompt names
 * the message to read. OpenCode 2 and Pi start in the background: their Inbox tool is off unless the person turned
 * it on, and the background start turns it on for its own process, which Orca's CLI can't do for a chat.
 */
export const INBOX_ORCA_AGENTS: Readonly<Record<string, string>> = { "claude-code": "claude", codex: "codex" };

/** Settings → Agents, with Orca chosen while it is closed (T3 Code's sentence with Orca's name). */
export const INBOX_ORCA_NOT_HERE_SETTINGS = "Orca isn't open on this computer now, so new agents start in the background until it is.";
/** Settings → Agents, with Orca chosen while its command is not on this computer (new words: for the owner). */
export const INBOX_ORCA_MISSING_SETTINGS = "Orca isn't on this computer, so new agents start in the background.";

/** The oldest Orca whose command line has `agent show` and `orchestration send --body-file` (1.4.265, stablyai/orca). */
export const INBOX_ORCA_MIN_VERSION = "1.4.265";

/**
 * Settings → Agents with Orca chosen, and the run line of a chat whose first prompt Orca left for the Inbox to send,
 * while this computer's Orca is too old for those commands (new words: for the owner). Starting a chat works on it.
 */
export const INBOX_ORCA_TOO_OLD = `Update Orca to ${INBOX_ORCA_MIN_VERSION} or later so it can take messages from the Inbox.`;

/** Stop, Open in Terminal and Try again of an agent Orca runs: Orca has no public command for these (T3 Code's words). */
export const INBOX_RUN_IN_ORCA_STOP = "This agent runs in Orca. Stop it in its chat there.";
export const INBOX_RUN_IN_ORCA_OPEN = "This agent runs in Orca. Open its chat there.";
export const INBOX_RUN_IN_ORCA_AGAIN = "This agent runs in Orca. Look at its chat there.";

/** The run line, while Orca is asked and once it started the chat. */
export const inboxOrcaStartingWords = (agent: string): string => `Starting ${agent} in Orca…`;
export const INBOX_ORCA_STARTED = "Started in Orca";

/**
 * The failed run line of a start Orca ran in a terminal, not a chat: the launch's cause, and the words the line opens
 * with in place of "<agent> didn't start." (new words: for the owner).
 */
export const INBOX_ORCA_IN_TERMINAL = "Look at Orca.";
export const inboxOrcaInTerminalWords = (agent: string): string => `Orca opened ${agent} in a terminal, not a chat, so the Inbox can't reach it.`;
/** The failed run line of a chat whose first prompt Orca left undelivered on an Orca too old to send it (cause: INBOX_ORCA_TOO_OLD). */
export const inboxOrcaNotPassedWords = (agent: string): string => `Orca didn't pass your message to ${agent}.`;

/** The run line of an agent Orca couldn't take, started in the background instead (T3 Code's words with Orca's name). */
export const INBOX_ORCA_AWAY = "Orca isn't open on this computer, so it started in the background.";
export const INBOX_ORCA_REFUSED = "Orca didn't start a chat for it, so it started in the background.";
/** Orca was the choice, but its command is not on this computer: Orca was never asked (new words: for the owner). */
export const INBOX_ORCA_MISSING = "Orca isn't on this computer, so it started in the background.";

/** The run line's words for a launch that asked for Orca and started in the background instead; null otherwise. */
export function inboxOrcaFallbackWords(orca: { unavailable?: true; refused?: true; missing?: true } | null | undefined): string | null {
  return orca?.unavailable ? INBOX_ORCA_AWAY : orca?.missing ? INBOX_ORCA_MISSING : orca?.refused ? INBOX_ORCA_REFUSED : null;
}

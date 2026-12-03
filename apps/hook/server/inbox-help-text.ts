/**
 * `plannotator inbox --help [<topic>]` as text, from one place: the CLI prints it (index.ts), and the Inbox's MCP
 * `inbox_help` tool returns it (packages/server/inbox-mcp-help.ts, wired by inbox-command.ts), so an agent with no
 * shell reads the same guide, never a second copy. The settings it depends on are read from config.json at each call,
 * as the CLI reads them at each run.
 */
import { INBOX_CARD_ACTION_ON } from "@plannotator/core/inbox-types";
import { loadConfig, resolveExperimental } from "@plannotator/shared/config";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { inboxAgentWords } from "@plannotator/shared/inbox/connection";
import type { AgentEnvironment } from "@plannotator/server/inbox-agents";
import { formatInboxHelp } from "./inbox-help";
import { INBOX_HELP_TOPICS } from "./inbox-help-before-after";

/** The topics `plannotator inbox --help <topic>` prints alone, by name. */
export const INBOX_HELP_TOPIC_NAMES: readonly string[] = Object.keys(INBOX_HELP_TOPICS);

/**
 * The guide `plannotator inbox --help` prints, or with `topic` the one topic `--help <topic>` prints (null for a
 * topic there is none of). `command`: the argv that runs this CLI (`selfCommand()`), which the guide names. `quiet`:
 * a broken config.json is not warned about on stderr (the Inbox's tool; the CLI warns, as it always did).
 * `agentEnvironment`: where the agents' instructions files are (tests: a scratch home). Default: this process's.
 */
export function inboxHelpText(command: readonly string[], topic?: string | null, options: { quiet?: boolean; agentEnvironment?: AgentEnvironment } = {}): string | null {
  if (topic) return INBOX_HELP_TOPICS[topic] ?? null;
  const config = loadConfig({ quiet: options.quiet === true });
  const codeReview = config.inboxCodeReview === true;
  return formatInboxHelp({
    command,
    dataDir: getPlannotatorDataDir(),
    board: INBOX_CARD_ACTION_ON && config.inboxBoard === true,
    steps: config.inboxSteps === true,
    // Never on Windows, where there are no routines.
    scheduled: process.platform !== "win32" && config.inboxScheduledThreads === true,
    codeReview,
    branchReviews: codeReview && config.inboxBranchReviews === true,
    words: inboxAgentWords(config),
    // Sent comments stay in view (experimental "persistent-comments"): only then does the guide name send_message's `comment_replies`.
    comments: resolveExperimental(config, "persistent-comments"),
    agentEnvironment: options.agentEnvironment,
  });
}

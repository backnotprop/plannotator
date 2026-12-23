import { splitPullThreadDetails, type InboxMessage, type InboxSlashOutcome } from "@plannotator/core/inbox-types";
import { splitInboxSkillsBlock, withoutInboxSkill, withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { inboxWakeCommand, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { listsInboxSkill } from "./inbox-routine-grants";

/** `/name args`: the name, then everything after it (later lines included). */
const SLASH_RE = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:\s+([\s\S]*))?$/;

/** What a session says became of the command (`InboxDelivery.slash`), in a `delivered` report; undefined when it says none. */
export function slashOutcome(value: unknown): InboxSlashOutcome | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { name, ran } = value as Record<string, unknown>;
  return typeof name === "string" && name.length <= 200 && SLASH_RE.test(`/${name}`) && !/\s/.test(name) && typeof ran === "boolean" ? { name, ran } : undefined;
}

/** The Inbox's own commands (thread/shipCommand.ts, ask/sideCommand.tsx), read in any case as the window reads them. */
const INBOX_COMMANDS = ["ship", "side", "btw"];

/** The person's own words, apart from everything the Send and the Inbox add; "" when they did not send them by a press of their own. */
function personWords(reply: InboxMessage, command: InboxReplyCommand): string {
  if (!reply.pressed) return "";
  if (reply.author.kind !== "person" || reply.coordinator_note || reply.ship_note) return "";
  if (command.ack_of || command.moved || command.tidy || command.handed_away || command.notice || command.note) return "";
  // Worded as something else than the person's words to this session: never run there.
  if (command.reask || command.handoff || command.subagent) return "";
  // A reply keeps them apart (`own_words`); a New message is its words and the skills block, a PR's thread also its details.
  const sent = reply.own_words ?? (reply.reply_to ? "" : withoutInboxSkillsBlock(reply.body));
  return (splitPullThreadDetails(sent)?.words ?? sent).trim();
}

/**
 * The finished wake with `slash` (connection.ts) when the person's own words are a slash command: its name and
 * arguments read from those words alone, and `body`, what of the wake still goes to the agent once the command runs
 * (their answers, files, a quote, where they wrote it, the other skills they picked).
 */
export function withSlash(reply: InboxMessage, command: InboxReplyCommand): InboxReplyCommand {
  const words = personWords(reply, command);
  const [, name, args = ""] = SLASH_RE.exec(words) ?? [];
  if (!name) return command;
  // The Inbox's own names win over a skill that shares them.
  if (INBOX_COMMANDS.includes(name.toLowerCase()) || listsInboxSkill(splitInboxSkillsBlock(reply.body)?.block ?? "", name)) return command;
  // Without the still-open sentence, as the wake leaves it out. The words are paragraphs of their own there.
  const wake = `\n\n${inboxWakeCommand(command).body}\n\n`;
  const at = wake.indexOf(`\n\n${words}\n\n`);
  if (at < 0) return command;
  const before = wake.slice(0, at).trim();
  const after = withoutInboxSkill(wake.slice(at + words.length + 2).trim(), name);
  return { ...command, slash: { name, args, body: [before, after].filter(Boolean).join("\n\n") } };
}

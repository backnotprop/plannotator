import { inboxCardMessageNotes, splitPullThreadDetails, type InboxMessage, type InboxSlashOutcome } from "@plannotator/core/inbox-types";
import { INBOX_WALKTHROUGH_ASK } from "@plannotator/core/inbox-pull-handoff";
import { inboxSlashOf } from "@plannotator/core/inbox-slash";
import { INBOX_THREAD_MENTION_WORDS, splitInboxThreadMentions } from "@plannotator/core/inbox-thread-mention";
import { splitInboxSkillsBlock, withoutInboxSkill, withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { inboxWakeCommand, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { listsInboxSkill } from "./inbox-routine-grants";

/** What a session says became of the command (`InboxDelivery.slash`), in a `delivered` report; undefined when it says none. */
export function slashOutcome(value: unknown): InboxSlashOutcome | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { name, ran } = value as Record<string, unknown>;
  return typeof name === "string" && name.length <= 200 && inboxSlashOf(`/${name}`)?.name === name && typeof ran === "boolean" ? { name, ran } : undefined;
}

/**
 * What became of a message's command, from a session's `delivered` report. A Claude Code session on a Plannotator from
 * before commands (it does not say `commands`) got the words: its command did not run.
 */
export function slashOutcomeOf(body: Record<string, unknown>, host: string | null, command: InboxReplyCommand): InboxSlashOutcome | undefined {
  return slashOutcome(body.slash) ?? (command.slash && body.commands !== true && host === "claude-code" ? { name: command.slash.name, ran: false } : undefined);
}

/** `//name …`, also after a message they quote: the person's way to write `/name …` to the agent as words. */
const ESCAPED_RE = /^((?:>[^\n]*\n)*\n?)\/(?=\/[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\s|$))/;

/** `text` up to what the window put under the words they typed: New review's walkthrough ask, the list of the threads they mention. */
function typedWords(text: string): string {
  const cuts = [INBOX_WALKTHROUGH_ASK, ...(splitInboxThreadMentions(text) ? [`${INBOX_THREAD_MENTION_WORDS.heading}\n`] : [])];
  return cuts.reduce((left, cut) => (left.includes(`\n\n${cut}`) ? left.slice(0, left.lastIndexOf(`\n\n${cut}`)) : left), text);
}

/** The person's own words, apart from everything the Send and the Inbox add; "" when they did not send them by a press of their own. */
function personWords(reply: InboxMessage, command: InboxReplyCommand): string {
  if (!reply.pressed) return "";
  if (reply.author.kind !== "person" || reply.coordinator_note || reply.ship_note || inboxCardMessageNotes(reply.body) !== null) return "";
  if (command.ack_of || command.moved || command.tidy || command.handed_away || command.notice || command.note) return "";
  // Worded as something else than the person's words to this session: never run there.
  if (command.reask || command.handoff || command.subagent) return "";
  // A reply keeps them apart (`own_words`); a New message is its words and the skills block, a PR's thread also its details.
  const sent = reply.own_words ?? (reply.reply_to ? "" : withoutInboxSkillsBlock(reply.body));
  return typedWords(splitPullThreadDetails(sent)?.words ?? sent).trim();
}

/**
 * The finished wake with `slash` (connection.ts) when the person's own words are a slash command: its name and
 * arguments read from those words alone, and `body`, what of the wake still goes to the agent once the command runs
 * (their answers, files, a quote, where they wrote it, the other skills they picked).
 */
export function withSlash(reply: InboxMessage, command: InboxReplyCommand): InboxReplyCommand {
  const words = personWords(reply, command);
  if (ESCAPED_RE.test(words)) {
    const body = `\n\n${command.body}\n\n`.replace(`\n\n${words}\n\n`, () => `\n\n${words.replace(ESCAPED_RE, "$1")}\n\n`);
    return { ...command, body: body.slice(2, -2) };
  }
  const slash = inboxSlashOf(words);
  // An Inbox skill the message lists wins over a command that shares its name.
  if (!slash || listsInboxSkill(splitInboxSkillsBlock(reply.body)?.block ?? "", slash.name)) return command;
  const { name, args } = slash;
  // Without the still-open sentence, as the wake leaves it out. The words are paragraphs of their own there.
  const wake = `\n\n${inboxWakeCommand(command).body}\n\n`;
  const at = wake.indexOf(`\n\n${words}\n\n`);
  if (at < 0) return command;
  const before = wake.slice(0, at).trim();
  const after = withoutInboxSkill(wake.slice(at + words.length + 2).trim(), name);
  return { ...command, slash: { name, args, body: [before, after].filter(Boolean).join("\n\n") } };
}

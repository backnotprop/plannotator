import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";

/**
 * `words_length` (connection.ts): how much of the finished wake's body, from its start, is the person's own words.
 * Undefined unless the person wrote it (not an agent, a coordinator, Ship, or one of the Inbox's own notes), with words,
 * and the body starts with them. Decided once on the finished wake (inbox.ts `replyCommandWorded`): the Inbox only adds
 * its own lines AFTER the person's words (where they wrote it, files, a quoted review, a swarm's join line, a step
 * notice), so whatever it added, the words are still the body's start.
 */
export function personWordsLength(reply: InboxMessage, command: InboxReplyCommand): number | undefined {
  if (reply.author.kind !== "person" || reply.coordinator_note || reply.ship_note) return undefined;
  if (command.ack_of || command.moved || command.tidy || command.handed_away || command.notice || command.note) return undefined;
  if (reply.body.trim() === "" || !command.body.startsWith(reply.body)) return undefined;
  return reply.body.length;
}

/** The finished wake with `words_length` when the person's words start its body (`personWordsLength`). */
export function withPersonWords(reply: InboxMessage, command: InboxReplyCommand): InboxReplyCommand {
  const words = personWordsLength(reply, command);
  return words === undefined ? command : { ...command, words_length: words };
}

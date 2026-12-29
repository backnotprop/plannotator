/**
 * Swarm's ONE rule for "this message makes its thread a swarm" (docs/agent-guides/inbox-swarm.md): a person's message
 * whose skills block names the built-in `/swarm` skill (@plannotator/core/swarm-skill). The Swarm badge only puts
 * `/swarm` in the words; the window pastes the skill's text into the body at Send, so the agents read what to do in
 * the message itself. The server reads this on every person message its store writes (inbox-swarm-route.ts), so a
 * message from this window, the phone, or a linked computer's forward to the computer holding the thread starts it.
 */

import { splitInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { isInboxAssistantRelay, isPersonAuthor, type InboxMessage } from "@plannotator/core/inbox-types";

/** send_message into a swarm's ghost thread (DRAFT, with SWARM_WORDS): refused, nothing written; `swarm say` writes there. */
export const SWARM_GHOST_SEND_REFUSED = "That is a swarm's ghost thread: nothing was sent. Write there with plannotator inbox swarm say.";

export function inboxMessageStartsSwarm(message: { author: { kind: string }; body: string; thread_id?: string; ghost_of?: string }): boolean {
  if (!isPersonAuthor(message.author) || !message.thread_id || message.ghost_of) return false;
  return splitInboxSkillsBlock(message.body)?.skills.some((skill) => skill.name === SWARM_SKILL.name) ?? false;
}

/**
 * The rule the server applies to a message as its store writes it (inbox.ts): as `inboxMessageStartsSwarm`, except
 * words the person's assistant passed on (inbox-assistant-relay.ts) that name `/swarm` start nothing. Every other
 * message, a coordinator's tell included, starts one as before.
 */
export function inboxWrittenMessageStartsSwarm(message: Parameters<typeof isInboxAssistantRelay>[0] & Parameters<typeof inboxMessageStartsSwarm>[0]): boolean {
  return !isInboxAssistantRelay(message) && inboxMessageStartsSwarm(message);
}

/** A message that starts an agent, taken back or called off before the agent had it: that agent never comes. */
export const inboxStartCalledOff = (message: InboxMessage): boolean => !!message.launch && !message.delivery && (!!message.taken_back_at || !!message.launch.deleted_at);

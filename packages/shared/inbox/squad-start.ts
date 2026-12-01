/**
 * Squad's ONE rule for "this message makes its thread a squad" (docs/agent-guides/inbox-squad.md): a person's message
 * whose skills block names the built-in `/squad` skill (@plannotator/core/squad-skill). The Squad badge only puts
 * `/squad` in the words; the window pastes the skill's text into the body at Send, so the agents read what to do in
 * the message itself. The server reads this on every person message its store writes (inbox-squad-route.ts), so a
 * message from this window, the phone, or a linked computer's forward to the computer holding the thread starts it.
 */

import { splitInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import { SQUAD_SKILL } from "@plannotator/core/squad-skill";
import { LEGACY_SWARM_NAME } from "./squad-legacy";

/** send_message into a squad's ghost thread (DRAFT, with SQUAD_WORDS): refused, nothing written; `squad say` writes there. */
export const SQUAD_GHOST_SEND_REFUSED = "That is a squad's ghost thread: nothing was sent. Write there with plannotator inbox squad say.";

export function inboxMessageStartsSquad(message: { author: { kind: string }; body: string; thread_id?: string; ghost_of?: string }): boolean {
  if (message.author.kind !== "person" || !message.thread_id || message.ghost_of) return false;
  // LEGACY SWARM COMPAT (squad-legacy.ts): a trial build's root names the skill `swarm`; it still starts its squad.
  return splitInboxSkillsBlock(message.body)?.skills.some((skill) => skill.name === SQUAD_SKILL.name || skill.name === LEGACY_SWARM_NAME) ?? false;
}

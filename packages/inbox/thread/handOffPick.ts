/**
 * "Hand off" on a row of the reply's "to" list (desktop: the row's word on hover and focus; phone: its ⋯): the next
 * Send hands the whole thread to that agent, the existing hand-off of the `@` line's "Hand off instead" (approval
 * "inbox-tag-handoff"): the old agent is told to stop, later replies go to the new one, Undo takes it all back.
 *
 * The pick stands in for a typed `@` tag in hand-off mode (`taggedIds`, `tagMode`), and the Send carries it with no
 * words. Picking another name or a circle, closing the box, or a Send clears it; nothing of it is kept in the draft,
 * so a reloaded or reopened box says plain "to" and sends a plain reply.
 */
import { useState } from 'react';
import type { RecipientHandOff } from '@plannotator/ui/components/inbox-thread/reply';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { inboxHandoffOwner } from '@plannotator/core/inbox-words-target';
import type { TagMode } from '../api';
import { activeHandoff, type TagOption } from '../tags';

export function useHandOffPick(typedTags: readonly string[], typedMode: TagMode) {
  const [picked, set] = useState<string | null>(null);
  // An `@` typed meanwhile is the line's own Ask, Add or Hand off: the pick waits under it, never dropping the tag.
  const to = typedTags.length === 0 ? picked : null;
  return { to, set, taggedIds: to ? [to] : typedTags, tagMode: (to ? 'handoff' : typedMode) as TagMode };
}

/**
 * The session a hand-off gave the thread to, before or after it writes: the thread's owner for tags and the "to" list,
 * so a second hand-off can go back to the former owner (the thread's last writer) and never to the one that has it.
 */
export function handedTo(thread: InboxThread): string | null {
  const held = activeHandoff(thread);
  return held ? (inboxHandoffOwner(held)?.session ?? null) : null;
}

/** Whether a session can take the thread: live, woken, not its owner (here, or on a linked computer that reaches it). */
export const canTakeThread = (options: readonly TagOption[], session: string) => options.some((o) => o.id === session && !o.owner && o.wakes && o.taggable);

/** The list's `handOff`: offered on live rows that can take the thread; `to` only while the Send really hands it over. */
export function handOffOf(pick: { to: string | null; set: (to: string) => void }, options: readonly TagOption[], handingTo: { id: string } | null, announce: (words: string) => void): RecipientHandOff {
  return {
    can: (row) => row.state === 'live' && canTakeThread(options, row.session),
    on: (row) => {
      pick.set(row.session);
      announce(`This thread goes to ${row.label} with your next Send.`);
    },
    to: pick.to && handingTo?.id === pick.to ? pick.to : null,
  };
}

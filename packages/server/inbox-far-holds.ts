/**
 * Tag an agent on another computer, on the agent's computer: which of the wakes it was handed (inbox-far-wakes.ts) one
 * of its connections or its own wakes has now, by the rules of a reply kept here (`createInboxHandover`).
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxClaimDirs } from "@plannotator/shared/inbox/claims";
import { createInboxHandover } from "@plannotator/shared/inbox/handover";
import type { InboxHolder } from "@plannotator/shared/inbox/take-back";
import { existsSync } from "node:fs";
import { farWakeItem } from "./inbox-far-host-wakes";
import type { FarWake } from "./inbox-far-wakes";

export function createInboxFarHolds(options: { dir: string; find: (id: string) => FarWake[]; abandoned: (session: string, id: string) => boolean; beingStopped?: (session: string) => boolean; now?: () => number }) {
  const message = (id: string): InboxMessage | null => {
    const items = options.find(id).map(farWakeItem);
    return items[0] ? { ...items[0], taken_back_at: items.every((item) => item.taken_back_at) ? items[0].taken_back_at : undefined, tags: items.flatMap((item) => item.tags ?? []) } : null;
  };
  const handover = createInboxHandover({ dir: options.dir, message, messageHeld: () => {}, recipientOf: () => null, abandoned: (id, session) => options.abandoned(session, id), beingStopped: options.beingStopped }, options.now ?? Date.now);
  return {
    hand: handover.hand,
    giveBack: handover.giveBack,
    letGo: handover.letGo,
    asked: (wakes: readonly FarWake[], session: string, by: string | null) => handover.asked(wakes.map(farWakeItem), session, by),
    /** Who has this wake, or is taking it now. */
    holder: (wake: FarWake): InboxHolder | null =>
      handover.holder(farWakeItem(wake)) ??
      // A stop notice is claimed under its own id.
      (inboxClaimDirs(options.dir, wake.command.id, wake.session).some((dir) => existsSync(dir)) && !options.abandoned(wake.session, wake.command.id) ? { by: "handed", session: wake.session, host: wake.host } : null),
  };
}

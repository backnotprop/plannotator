/**
 * "Add an agent" in the reply's "to" list (the owner's pick from the multi-agent thread pictures, 2026-12-09): the
 * running sessions the `@` list offers that are not in the thread yet, drawn under the thread's own agents. It replaced
 * "Tag another agent". A pick ticks the session in beside whoever the reply goes to, and the Send carries it as the
 * `@` tag's "Add instead" does: one tag `{ host, session, label, mode: "add" }` on the reply (tags.ts
 * `sendTagsByTarget`), so the server adds it to the thread (`joined`) and wakes it with the added wake. No second way to
 * add. Only what "Add instead" can take: a live session whose connection wakes it and takes tags (`wakes`,
 * `taggable`). An agent the Inbox cannot wake (an MCP reader) or one on an older Plannotator stays the `@` list's, with
 * its words there. Linked computers' rows are the `@` list's own (it lists them only where tags cross).
 */
import type { TagOption } from '../tags';
import type { RecipientPerson, RecipientRow } from '../replyRecipients';
/** Its last row, "Start a new one" (replyStartNew.ts). */
export { useReplyStartNew } from './replyStartNew';

/** The sessions "Add an agent" offers, in the `@` list's order; the thread's own are dropped by the list (recipientList.ts). */
export function addAgentPeople(options: readonly TagOption[] | null | undefined): RecipientPerson[] {
  return (options ?? []).filter((o) => !o.owner && o.wakes && o.taggable).map((o) => ({ host: o.host, session: o.id }));
}

/** The ids of a Send's other recipients that were picked under "Add an agent": their tags go with `mode: "add"`. */
export function addedIds(extra: readonly string[], rows: readonly RecipientRow[]): Set<string> {
  return new Set(extra.filter((id) => rows.some((row) => row.session === id && row.adds)));
}

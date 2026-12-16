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

const NO_ROWS: RecipientRow[] = [];

/**
 * Whether the reply's "to" pill is drawn, and its rows. Beyond `base` (several agents, an ended one another can take,
 * a swarm's), a thread with one agent draws it, as that agent's pill, while its list has a row to add ("Add an agent")
 * or to start ("Start a new one"), so that list can be opened; with neither it stays as it was, no pill. Its `rows`
 * are read only while the reply box is open (Thread.tsx `pillMay`).
 */
export function pillShown(base: boolean, rows: RecipientRow[]): { pillActive: boolean; rcptAgents: RecipientRow[] } {
  const pillActive = base || rows.some((row) => row.adds === true);
  return { pillActive, rcptAgents: pillActive ? rows : NO_ROWS };
}

/** The ids of a Send's other recipients that were picked under "Add an agent": their tags go with `mode: "add"`. */
export function addedIds(extra: readonly string[], rows: readonly RecipientRow[]): Set<string> {
  return new Set(extra.filter((id) => rows.some((row) => row.session === id && row.adds)));
}

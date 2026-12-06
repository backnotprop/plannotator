/**
 * How "Who gets this reply" names each agent, on a computer's list and a phone's sheet alike, by the `thread` context
 * of the one name ladder (the Inbox's agents/model.ts `agentRowName`): its session's own name (the host's labels: in
 * the Inbox a name the person gave, else the name given in the agent, else its host's title) with "<agent> · <folder>"
 * under it; else its agent's name (the fallback name, numbered: the Inbox's replyRecipients.ts) with the folder under it. Never the name of the thread it got
 * first: inside a thread that would only repeat the title the person is reading. An agent that is not live says its
 * state where the folder goes.
 *
 * Two rows titled alike, or a title that reads as another row's name ("Pi"), carry the fallback name after it, as the
 * `@` list does ("Review (Claude Code 2)"): two sessions of one agent stay told apart. The fallback is the row's
 * `fallback` (named as if no session were renamed), so two sessions renamed alike never read "Reviewer (Reviewer)".
 */
import type { RecipientRow, ReplyBoxWords, SessionLabels } from '../types';
import { REPLY_BOX_WORDS } from '../words';
import { agentName } from './agentNames';
import { labelOf } from './sessionLabel';
import { quietWord } from './words';

/** Each state's quiet word by default (`REPLY_BOX_WORDS`); null while live. A host's words: `quietWord`. */
export const RECIPIENT_QUIET: Readonly<Record<RecipientRow['state'], string | null>> = Object.freeze({
  live: quietWord('live'),
  ended: quietWord('ended'),
  reader: quietWord('reader'),
  old: quietWord('old'),
});

export interface RecipientName {
  /** The row's name: its title (with the fallback name after it when another row reads the same), else the fallback. */
  name: string;
  /**
   * The fallback name the list adds after a title another row shares (`name` is "<title> (<added>)"), else null. What
   * tells the two rows apart, so the row keeps it in view when the name is cut (RecipientRowName.tsx).
   */
  added: string | null;
  /** Its session's whole title, or null for an untitled session. */
  title: string | null;
  /** The agent's name before the folder, for a titled row only (an untitled row's name already says it). */
  agent: string | null;
  /** Its state's word ("ended"), or null while it is live. */
  quiet: string | null;
  /** The line under the name: "Claude Code · ledger", "Claude Code · ended", "ledger". */
  detail: string;
}

export function recipientNames(
  rows: readonly RecipientRow[],
  labels: SessionLabels,
  folderOf: (session: string) => string,
  words: Pick<ReplyBoxWords, 'recipientEnded' | 'recipientReader' | 'recipientOld' | 'recipientUnknownAgent'> = REPLY_BOX_WORDS,
): Map<string, RecipientName> {
  const titles = new Map(rows.map((row) => [row.session, labelOf(labels, row.session)]));
  const plain = new Set(rows.filter((row) => !titles.get(row.session)).map((row) => row.label));
  const out = new Map<string, RecipientName>();
  for (const row of rows) {
    const title = titles.get(row.session) ?? null;
    const shared = title !== null && (plain.has(title) || rows.some((o) => o !== row && titles.get(o.session) === title));
    const agent = title === null ? null : agentName(row.host, null, words);
    const quiet = quietWord(row.state, words);
    // Two alike: each says its fallback name (as if none were renamed), never its own label, which may be the title itself.
    const added = title !== null && shared ? (row.fallback ?? row.label) : null;
    out.set(row.session, {
      name: title === null ? row.label : added !== null ? `${title} (${added})` : title,
      added,
      title,
      agent,
      quiet,
      detail: [agent, quiet ?? folderOf(row.session)].filter(Boolean).join(' · '),
    });
  }
  return out;
}

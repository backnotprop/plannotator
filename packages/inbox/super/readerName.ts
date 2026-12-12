/**
 * One name for an agent-curated super thread's reading agent, wherever it is named: the open thread's top line ("<name>
 * reads each event"), the brought line ("<name> brought this to you"), the quiet band's rows and pane ("<name> left
 * this quiet") and the capped line ("N events wait for <name>").
 *
 * A running session is named as the Inbox names it elsewhere (sessionLabels.ts: a name the person gave it, else its
 * own label or title); a new agent for each event has no session to name, so it is its kind ("Claude Code"). An event
 * or entry that the same kind of agent read takes the reader's name; one read by another (the reader changed since)
 * keeps the name it came with.
 */
import { inboxHostName } from '@plannotator/core/inbox-types';
import { labelOf, useSessionLabels } from '../sessionLabels';
import { readerPickOf } from './curateApi';

/** The reader's kind: a session's host, or the agent started for each event; '' when the record has none. */
export function readerHost(record: unknown): string {
  const pick = readerPickOf(record);
  return pick ? (pick.kind === 'session' ? pick.host : pick.agent) : '';
}

/** The reader's kind in words ("Claude Code"): what words about starting it use; '' when the record has none. */
export function readerName(record: unknown): string {
  const host = readerHost(record);
  return host ? inboxHostName(host) : '';
}

/** The reader's one name (see above); '' when the record has none. */
export function useReaderName(record: unknown): string {
  const labels = useSessionLabels();
  const pick = record ? readerPickOf(record) : null;
  if (!pick) return '';
  if (pick.kind === 'session') return labelOf(labels, pick.session) ?? inboxHostName(pick.host);
  return inboxHostName(pick.agent);
}

/** The name an entry or a brought event shows: the reader's own when the same kind of agent read it, else its own. */
export function byName(by: { agent: string; name: string } | null, record: unknown, reader: string): string {
  if (!by) return reader;
  return reader && (!by.agent || by.agent === readerHost(record)) ? reader : by.name;
}

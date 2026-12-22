/** A selection stays fixed from the menu press, even as replies reorder the list. Each thread uses its own
 * computer's normal reply or Stop and gets its own result. Keep the picks' write concurrency (eachRow). */
import {
  inboxLaunchInOrca, inboxLaunchInT3, inboxLaunchRexUnstoppable, inboxLaunchStops, inboxRowArchived,
  inboxWordsMessage, inboxWordsRecipient, type InboxAgent, type InboxListRow,
} from '@plannotator/core/inbox-types';
import { formatCount } from '@plannotator/core/inbox-format';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { inboxAgentsNow, withPastCap } from './agentsList';
import { apiGet, apiPost, inboxApi, InboxApiError, InboxHeldError, type OutboxView, type ThreadModel } from './api';
import { sendReadMs } from './apiWrite';
import { eachRow } from './bulkWrites';
import { threadOfMessage } from './forwardThread';
import { inboxUrl } from './inboxUrl';
import { outboxLine, type MachinesModel } from './machines';
import { launchedAtOf } from './thread/switchNotes';

export type GroupAction = 'tell' | 'stop';
type State = 'sent' | 'stopped' | 'held' | 'offline' | 'skipped' | 'failed';
type Outcome = { state: State; detail: string; receipt?: OutboxView };
export type GroupResult = Outcome & { row: InboxListRow };

const skipped = (detail: string): Outcome => ({ state: 'skipped', detail });
const success = (kind: GroupAction): Outcome => kind === 'tell' ? { state: 'sent', detail: 'Sent' } : { state: 'stopped', detail: 'Stopped' };

// Do not open the thread or advance the cursor of a reply being composed in it.
const read = (row: InboxListRow, machine: string | null) =>
  apiGet<ThreadModel>(inboxUrl(`/threads/${encodeURIComponent(row.thread_id)}`, undefined, machine), AbortSignal.timeout(sendReadMs()));

async function tell(row: InboxListRow, machine: string | null, words: string): Promise<Outcome> {
  if (inboxRowArchived(row)) return skipped('Archived');
  if (row.session_ended) return skipped('Session ended');
  // Nudge carries the ordinary reply's target and the row's cursor. Some rows, including questions, lack it.
  let target: Pick<NonNullable<InboxListRow['grid_nudge']>, 'agent' | 'to' | 'seq'> | undefined = row.grid_nudge;
  if (!target) {
    const { thread, cursor } = await read(row, machine);
    const message = inboxWordsMessage(thread.messages, () => false);
    if (message) target = { to: message.id, agent: inboxWordsRecipient(message), seq: cursor };
  }
  if (!target?.agent) return skipped('No agent to reply to');
  // Name the thread on a held reply, even if its messages were never opened in this window.
  if (machine) threadOfMessage.set(target.to, row.thread_id);
  // Send just these words. No automatic #tags or notes about open questions, no draft, picks or comments.
  const answer = await apiPost<{ reply: unknown }>(inboxUrl(`/messages/${encodeURIComponent(target.to)}/reply`, undefined, machine), {
    idempotency_key: newUuid(), words, author_only: true, questions: [], seen_through_seq: target.seq,
  }, { within: true });
  return answer.reply ? success('tell') : skipped('No reply was sent');
}

/** Use the list's launch only when this is its own thread and the current recipient matches. A switch, a
 * second launch or an older list may need a read for the same choice that the thread's Stop would make. */
function stopWriter(machines?: MachinesModel) {
  const launches = new Map<string, InboxAgent | null>();
  for (const group of withPastCap(inboxAgentsNow()) ?? []) {
    for (const agent of group.agents) {
      if (!agent.launch) continue;
      const key = `${group.machine ?? machines?.self}/${agent.launch.thread_id}`;
      launches.set(key, launches.has(key) ? null : agent);
    }
  }
  return async (row: InboxListRow, machine: string | null): Promise<Outcome> => {
    const key = `${machine ?? machines?.self}/${row.thread_id}`;
    const agent = launches.get(key);
    const launch = agent?.launch;
    let id: string;
    if (launch && launch.started !== undefined && agent?.session === row.grid_nudge?.agent?.session) {
      if (!inboxLaunchStops(launch.started, launch.run ?? null, launch.rex, launch.t3 || launch.orca, launch.turn_error)) return skipped('Stop unavailable');
      id = launch.id;
    } else {
      // The list decorates only launched threads with run (null while resting).
      if (row.run === undefined && !launches.has(key)) return skipped('The Inbox didn’t start an agent in this thread');
      const { thread, run } = await read(row, machine);
      const current = launchedAtOf(thread.messages).launchedAt?.launch;
      if (!current || current.deleted_at || run === undefined || !inboxLaunchStops(!!current.session_ref, run?.state ?? null, inboxLaunchRexUnstoppable(current), inboxLaunchInT3(current) || inboxLaunchInOrca(current), run?.turn_error)) {
        return skipped('Stop unavailable');
      }
      id = current.id;
    }
    await inboxApi.launchStop(id, machine);
    return success('stop');
  };
}

export async function groupWrites(kind: GroupAction, rows: readonly InboxListRow[], machines?: MachinesModel, words = '', progress?: (done: number) => void): Promise<GroupResult[]> {
  const write = kind === 'tell' ? tell : stopWriter(machines);
  let done = 0;
  const outcomes = await eachRow(rows, async (row): Promise<Outcome> => {
    const machine = row.machine && row.machine !== machines?.self ? row.machine : null;
    try {
      return await write(row, machine, words);
    } catch (cause) {
      if (cause instanceof InboxHeldError) return { state: 'held', detail: cause.message, receipt: cause.outbox };
      if (cause instanceof InboxApiError && cause.code === 'machine_offline') return { state: 'offline', detail: cause.message };
      throw cause;
    } finally {
      progress?.(++done);
    }
  });
  return outcomes.map((o) => o.ok
    ? { row: o.row, ...o.value }
    : { row: o.row, state: 'failed', detail: o.cause instanceof InboxApiError ? o.cause.message : 'Could not confirm. Check this thread.' });
}

/** A forwarded write can settle while the rest are still going, or while the results are open. */
export function groupReceipts(kind: GroupAction, results: readonly GroupResult[], outbox?: ReadonlyMap<string, OutboxView>, machines?: MachinesModel): GroupResult[] {
  return results.map((result) => {
    if (!result.receipt) return result;
    const entry = outbox?.get(result.receipt.key) ?? result.receipt;
    if (entry.state === 'delivered') {
      const answer = entry.answer as { reply?: unknown } | null;
      if (kind === 'tell' && answer?.reply === null) return { row: result.row, ...skipped('No reply was sent') };
      return { row: result.row, ...success(kind) };
    }
    const line = outboxLine(entry, machines?.linked.find((m) => m.id === entry.machine) ?? null);
    return { row: result.row, state: line?.tone === 'waiting' ? 'held' : 'failed', detail: line?.text ?? 'Could not confirm. Check this thread.' };
  });
}

export function groupSummary(results: readonly GroupResult[]): string {
  const counts: Record<State, number> = { sent: 0, stopped: 0, held: 0, offline: 0, skipped: 0, failed: 0 };
  for (const result of results) counts[result.state]++;
  return (Object.keys(counts) as State[]).filter((state) => counts[state]).map((state) =>
    `${formatCount(counts[state])} ${state === 'held' ? 'queued' : state}`,
  ).join(' · ');
}

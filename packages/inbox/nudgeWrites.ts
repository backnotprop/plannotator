/**
 * Nudge on several threads at once: Grid's picks (grid/gridPicks.tsx) and the Inbox list's picks (PickBar.tsx), the
 * owner's ask 2026-12-01 ("multi-select ... make one of the actions nudge ... nudge should work within the thread list
 * as well"). Each nudge is Grid's own (gridNudge.ts `sendGridNudge`): the person's reply in that thread through the
 * reply route, so a linked computer's thread goes through its forward (held while it is away, written once by its
 * key). bulkWrites.ts sends them six at a time with one toast and one Undo; Undo takes back each nudge that still can
 * be (the thread's own Take back), and cancels each one still held in the outbox.
 *
 * Which rows of the list take one is `rowNudgeOf` (shared/inbox/grid-nudge-row.ts); here, the facts it needs from the
 * window: the Agents data (is the agent live, is it at work), the outbox (a nudge already held) and the clocks.
 */
import { bringsBack } from './broughtBack';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { agentClockTime } from '@plannotator/core/inbox-format';
import { gridNudgeWords } from '../shared/inbox/grid-nudge';
import { gridNudgeKeyRead } from '../shared/inbox/grid-nudge-key';
import { rowNudgeOf, type GridNudgePress } from '../shared/inbox/grid-nudge-row';
import { apiGet, apiPost, inboxApi, InboxApiError, InboxHeldError, type OutboxView } from './api';
import { inboxUrl } from './inboxUrl';
import { inboxAgentsNow } from './agentsList';
import { outboxPending, rowMachine, type MachinesModel } from './machines';
import { titleOf } from './components/rowParts';
import { gridClockOf, nudgeAgents, nudgeMachine } from './grid/gridInput';
import { sendGridNudge } from './grid/gridNudge';

/** One thread's nudge: its press, its words, and where it goes (`machine`, null for this computer's own thread). */
export interface NudgeItem {
  thread_id: string;
  machine: string | null;
  action: GridNudgePress;
  words: string;
  /** The thread's computer's clock against this one's (ms ahead). */
  clock: number;
  /** "list": the Inbox list's picks (the thread says "Nudge"); absent from Grid. */
  from?: 'list';
}

/**
 * What a nudge left to take back: the reply written. A replay (another window or Grid sent this press already) answers
 * that same reply, so Undo takes back the one nudge there is.
 */
export interface NudgeSent {
  reply: string | null;
}

/** The reply a delivered outbox entry wrote on the thread's computer (its answer is the reply route's). */
const deliveredReply = (entry: OutboxView | undefined): string | null => {
  const reply = entry?.state === 'delivered' ? (entry.answer as { reply?: { id?: unknown } | null } | null)?.reply : null;
  return typeof reply?.id === 'string' ? reply.id : null;
};

/**
 * One batch's writes and their Undo. A held nudge (the thread's computer away) is answered by the outbox: its key is
 * kept here, so Undo cancels it there.
 */
export function nudgeWriter() {
  const held = new Map<string, string>();
  const write = async (item: NudgeItem): Promise<NudgeSent> => {
    try {
      const answer = await sendGridNudge({ machine: item.machine }, item.action, item.words, item.clock, item.from);
      return { reply: answer?.reply?.id ?? null };
    } catch (cause) {
      if (cause instanceof InboxHeldError) held.set(item.thread_id, cause.outbox.key);
      throw cause;
    }
  };
  const takeBack = (item: NudgeItem, reply: string) => bringsBack(item.thread_id, apiPost(inboxUrl(`/messages/${encodeURIComponent(reply)}/take-back`, undefined, item.machine), {}));
  const back = async (item: NudgeItem, sent: NudgeSent | undefined): Promise<unknown> => {
    const key = held.get(item.thread_id);
    if (key) {
      try {
        return await bringsBack(item.thread_id, inboxApi.cancelOutbox(key));
      } catch (cause) {
        // Delivered while it was held: Take back the reply it wrote there. Refused there (the work moved, a nudge
        // already went): nothing was written, so nothing is left to take back, and it counts as undone.
        if (!(cause instanceof InboxApiError) || cause.code !== 'outbox_already_sent') throw cause;
        const entry = (await apiGet<{ entry?: OutboxView }>(inboxUrl(`/outbox/${encodeURIComponent(key)}`))).entry;
        if (entry?.state === 'refused') return null;
        const reply = deliveredReply(entry);
        if (!reply) throw cause;
        return takeBack(item, reply);
      }
    }
    // Nothing known to take back is not undone: the toast says so, and the line keeps its "Nudged".
    if (!sent?.reply) throw new InboxApiError(409, 'nothing_to_take_back', 'Some threads did not move back.');
    return takeBack(item, sent.reply);
  };
  return { write, back };
}

/** The threads with a nudge waiting in this Inbox's outbox for their computer (Grid's own reading, gridInput.ts). */
export function heldNudgeThreads(outbox: ReadonlyMap<string, OutboxView> | undefined): Set<string> {
  const out = new Set<string>();
  for (const entry of outbox?.values() ?? []) {
    const press = gridNudgeKeyRead(entry.key);
    if (press && outboxPending(entry)) out.add(press.thread);
  }
  return out;
}

/**
 * The nudge each list row takes now (`rowNudgeOf`, the agents as they are now), or null: Grid's words with the
 * thread's name and how long since its agent last wrote, sent with `from: "list"`.
 */
export function listNudgeRule(machines: MachinesModel | undefined, outbox: ReadonlyMap<string, OutboxView> | undefined, now = Date.now()): (row: InboxListRow) => NudgeItem | null {
  const model = machines ?? { self: null, all: [], linked: [], names: new Map(), away: new Set() };
  const agentOf = nudgeAgents(inboxAgentsNow(), model);
  const held = heldNudgeThreads(outbox);
  // The nudge's words go to the agent: its fixed en-US clock, whatever the person's locale.
  const at = agentClockTime;
  return (row) => {
    const session = row.grid_nudge?.agent?.session;
    const agent = session ? agentOf(nudgeMachine(row, model), session) : null;
    const machine = rowMachine(row, model);
    const clock = gridClockOf(machine, model);
    const action = rowNudgeOf(row, { agent, held: held.has(row.thread_id), clock, now });
    if (!action) return null;
    const words = gridNudgeWords({ name: titleOf(row), staleFrom: action.quietFrom, planned: null, detail: null }, now, at);
    return { thread_id: row.thread_id, machine, action, words, clock, from: 'list' };
  };
}

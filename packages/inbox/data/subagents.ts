import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { INBOX_SUBAGENTS_PLACED_MARK } from '@plannotator/core/inbox-types';
import { inboxSubagentUnfinished, readInboxThreadSubagents, type InboxSubagentView, type InboxThreadSubagents } from '@plannotator/core/inbox-subagents';
import { apiGet } from '../api';
import { hasMachineMark, inboxUrl, linkedMachinesRev, onLinkedMachines } from '../inboxUrl';
import { useKeptState } from './keptState';

/**
 * A thread's Claude Code subagents (docs/agent-guides/inbox-subagents.md). An ordinary thread's are read for everyone;
 * a coordinator's, and a run's line, only while the switch `subagents` is on. Nothing is asked for while no line shows them. The server says a thread's moved at most once a second; only the thread on screen is read, one
 * read at a time, so a slow answer never stacks up. The same answer draws nothing (keptState.ts), and a step moves
 * only the open row: a hundred at work draw the rest again only when one starts, ends, asks or checks a step off.
 */
let switchOn = false;
const listeners = new Set<(threadId: string | null) => void>();
const switches = new Set<() => void>();

export function setSubagentsSwitch(on: boolean): void {
  if (on === switchOn) return;
  switchOn = on;
  for (const listener of switches) listener();
}

/** `null`: any thread's may have moved (the stream came back, a session ended or came back). */
export function subagentsMoved(threadId: string | null): void {
  for (const listener of listeners) listener(threadId);
}

export function takeSubagentsFrame(data: string): void {
  try {
    const { thread_id } = JSON.parse(data) as { thread_id?: unknown };
    if (typeof thread_id === 'string') subagentsMoved(thread_id);
  } catch {
  }
}

export type ThreadSubagents = Omit<InboxThreadSubagents, 'now'> & { /** This device's clock less the Inbox's (ms). */ ahead: number };

interface Wanted {
  /** The rows show, not only how many there are. */
  rows: boolean | 'live';
  /** The one whose every step is read too. */
  open: string | null;
  /** The finished ones past the newest too. They no longer change, so they are read once and held here. */
  every: boolean;
  /** Read whatever the switch says: an ordinary thread's checklist and what it opens. */
  ordinary?: boolean;
}

/** The switch `subagents`: a coordinator's subagents and a run's line with their actions. */
export function useSubagentsSwitch(): boolean {
  const [on, setOn] = useState(switchOn);
  useEffect(() => {
    const read = () => setOn(switchOn);
    switches.add(read);
    read();
    return () => void switches.delete(read);
  }, []);
  return on;
}

// The conversation, the live line and an open panel can all see the same event.
// Share the read, keeping a row's private details out of summary subscriptions.
const readingNow = new Map<string, Promise<InboxThreadSubagents>>();
function snapshot(url: string) {
  const current = readingNow.get(url);
  if (current) return current;
  const read = apiGet<unknown>(url).then(readInboxThreadSubagents).finally(() => readingNow.delete(url));
  readingNow.set(url, read);
  return read;
}

export function useThreadSubagents(threadId: string | null, machine: string | null, { rows, open, every, ordinary = false }: Wanted): ThreadSubagents | null {
  const on = useSubagentsSwitch() || ordinary;
  const [held, keepHeld] = useKeptState<{ source: string; open: string | null; value: Omit<ThreadSubagents, 'ahead'> } | null>(null);
  // Least seen: the rest of a gap is the answer's way here.
  const ahead = useRef(Number.POSITIVE_INFINITY);
  const finished = useRef<{ thread: string; of: Map<string, InboxSubagentView> }>({ thread: '', of: new Map() });
  // A linked machine from before `placed` (v0.29.42 and older) is asked nothing: it would answer 404, or place them by
  // the thread written last. Its mark can arrive after the thread opened (the merged list read later).
  useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  const asked = on && threadId && hasMachineMark(machine, INBOX_SUBAGENTS_PLACED_MARK) ? threadId : null;
  const source = inboxUrl(`/threads/${encodeURIComponent(asked ?? '')}/subagents`, undefined, machine);
  useEffect(() => {
    if (!asked) return;
    if (finished.current.thread !== source) {
      finished.current = { thread: source, of: new Map() };
      ahead.current = Number.POSITIVE_INFINITY;
    }
    let gone = false;
    let reading = false;
    let again = false;
    const read = async () => {
      if (document.hidden || gone) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const ask = async (all: boolean) =>
          snapshot(inboxUrl(`/threads/${encodeURIComponent(asked)}/subagents`, [open && `open=${encodeURIComponent(open)}`, all && 'every=1'].filter(Boolean).join('&') || undefined, machine));
        const { of } = finished.current;
        let { now, ...value } = await ask(false);
        if (gone) return;
        ahead.current = Math.min(ahead.current, Date.now() - now);
        if (every) {
          const take = () => {
            const named = new Set(value.subagents.map((one) => one.key));
            for (const one of value.subagents) {
              if (inboxSubagentUnfinished(one.state)) of.delete(one.key);
              // A question of its is open only while the newest answer says so.
              else of.set(one.key, { ...one, asked: undefined });
            }
            return [...of.values()].filter((one) => !named.has(one.key));
          };
          if (!value.more_finished) of.clear();
          let older = take();
          if (older.length !== value.more_finished) {
            ({ now, ...value } = await ask(true));
            if (gone) return;
            of.clear();
            older = take();
          }
          older.sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0));
          value = { ...value, subagents: [...value.subagents, ...older], more_finished: Math.max(0, value.more_finished - older.length) };
        }
        const still = (one: InboxSubagentView): InboxSubagentView => {
          if (rows === 'live' || (rows && one.key === open)) return one;
          const { doing: _doing, checklist, ...rest } = one;
          return { ...rest, steps: 0, ...(rows && checklist ? { checklist } : {}) };
        };
        keepHeld({ source, open, value: { ...value, subagents: value.subagents.map(still) } });
      } catch {
        // Kept as last read: the next frame, or the stream coming back, reads again.
      } finally {
        reading = false;
        if (again && !gone) {
          again = false;
          void read();
        }
      }
    };
    const moved = (thread: string | null) => {
      if (thread === null || thread === asked) void read();
    };
    document.addEventListener('visibilitychange', read);
    listeners.add(moved);
    void read();
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', read);
      listeners.delete(moved);
    };
  }, [asked, source, machine, rows, open, every, keepHeld]);
  if (!asked || held?.source !== source) return null;
  // Keep the rows still during a switch, but never show one worker’s report under another.
  return { ...held.value, ahead: ahead.current, ...(held.open === open ? {} : { open: null, work: null }) };
}

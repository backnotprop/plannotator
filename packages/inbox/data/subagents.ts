import { useEffect, useRef, useState } from 'react';
import { inboxSubagentUnfinished, readInboxThreadSubagents, type InboxSubagentView, type InboxThreadSubagents } from '@plannotator/core/inbox-subagents';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';
import { useKeptState } from './keptState';

/**
 * A thread's Claude Code subagents (docs/agent-guides/inbox-subagents.md). Nothing is asked for while the switch is off
 * or no line shows them. The server says a thread's moved at most once a second; only the thread on screen is read, one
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
  rows: boolean;
  /** The one whose every step is read too. */
  open: string | null;
  /** The finished ones past the newest too. They no longer change, so they are read once and held here. */
  every: boolean;
}

/** `machine`: a linked computer's thread, which has none here yet. */
export function useThreadSubagents(threadId: string | null, machine: string | null, { rows, open, every }: Wanted): ThreadSubagents | null {
  const [on, setOn] = useState(switchOn);
  useEffect(() => {
    const read = () => setOn(switchOn);
    switches.add(read);
    read();
    return () => void switches.delete(read);
  }, []);
  const [held, keepHeld] = useKeptState<{ thread: string; value: Omit<ThreadSubagents, 'ahead'> } | null>(null);
  // Least seen: the rest of a gap is the answer's way here.
  const ahead = useRef(Number.POSITIVE_INFINITY);
  const finished = useRef<{ thread: string; of: Map<string, InboxSubagentView> }>({ thread: '', of: new Map() });
  const asked = on && threadId && !machine ? threadId : null;
  useEffect(() => {
    if (!asked) return;
    let gone = false;
    let reading = false;
    let again = false;
    const read = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        const ask = async (all: boolean) =>
          readInboxThreadSubagents(await apiGet<unknown>(inboxUrl(`/threads/${encodeURIComponent(asked)}/subagents`, [open && `open=${encodeURIComponent(open)}`, all && 'every=1'].filter(Boolean).join('&') || undefined)));
        if (finished.current.thread !== asked) finished.current = { thread: asked, of: new Map() };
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
          let older = take();
          if (older.length < value.more_finished) {
            ({ now, ...value } = await ask(true));
            if (gone) return;
            older = take();
          }
          older.sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0));
          value = { ...value, subagents: [...value.subagents, ...older], more_finished: Math.max(0, value.more_finished - older.length) };
        }
        const still = (one: InboxSubagentView): InboxSubagentView => {
          if (rows && one.key === open) return one;
          const { doing: _doing, checklist, ...rest } = one;
          return { ...rest, steps: 0, ...(rows && checklist ? { checklist } : {}) };
        };
        keepHeld({ thread: asked, value: { ...value, subagents: value.subagents.map(still) } });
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
    listeners.add(moved);
    void read();
    return () => {
      gone = true;
      listeners.delete(moved);
    };
  }, [asked, rows, open, every, keepHeld]);
  return asked && held?.thread === asked ? { ...held.value, ahead: ahead.current } : null;
}

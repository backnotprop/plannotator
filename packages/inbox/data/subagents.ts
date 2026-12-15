import { useEffect, useRef, useState } from 'react';
import { readInboxThreadSubagents, type InboxThreadSubagents } from '@plannotator/core/inbox-subagents';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';
import { useKeptState } from './keptState';

/**
 * A thread's Claude Code subagents (docs/agent-guides/inbox-subagents.md). Nothing is asked for while the switch is off
 * or no line shows them. The server says a thread's moved at most once a second; only the thread on screen is read, one
 * read at a time, so a slow answer never stacks up. The same answer draws nothing (keptState.ts), and while only the
 * one line shows, neither does a step: a hundred at work move it only when one starts or ends.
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

/** `rows`: more than the one line shows. `open`: the one whose every step is read too. `machine`: a linked computer's thread, which has none here yet. */
export function useThreadSubagents(threadId: string | null, machine: string | null, rows: boolean, open: string | null): ThreadSubagents | null {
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
        const { now, ...value } = readInboxThreadSubagents(await apiGet<unknown>(inboxUrl(`/threads/${encodeURIComponent(asked)}/subagents`, open ? `open=${encodeURIComponent(open)}` : undefined)));
        if (gone) return;
        ahead.current = Math.min(ahead.current, Date.now() - now);
        keepHeld({ thread: asked, value: rows ? value : { ...value, subagents: value.subagents.map(({ doing: _doing, checklist: _checklist, ...one }) => ({ ...one, steps: 0 })) } });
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
  }, [asked, rows, open, keepHeld]);
  return asked && held?.thread === asked ? { ...held.value, ahead: ahead.current } : null;
}

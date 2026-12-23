import type { MutableRefObject } from 'react';
import { sessionEnded } from '../components/ReplyRoute';

/**
 * The sessions a Send would stop for as ended, as this window last read them: the session asked (or another this Send
 * answers) and, in the reply pill, the agents chosen when every one of them reads ended. Empty: nothing to check.
 */
export function heldEnded(askerEnded: boolean, asking: { session: string } | null, chosen: readonly { session: string; state: string }[] | null): string[] {
  const out = new Set<string>(askerEnded && asking ? [asking.session] : []);
  if (chosen && chosen.length > 0 && chosen.every((r) => r.state === 'ended')) for (const r of chosen) out.add(r.session);
  return [...out];
}

/**
 * A Send pressed while the window's held read says a session it goes to has ended: read each again first
 * (`sessionEnded`, a read that fails or hangs counts as not ended, as for the other sessions a Send reaches). All
 * live: Send goes on at once with `liveChecked`, as if the window had known. One really ended: today's way (the
 * list or the choice opens). A second press meanwhile does nothing (`checking`), and a Send started meanwhile or a
 * thread left stops this one. `reread`: the pane's own reads, so what it shows catches up too.
 */
export async function sendChecksLive(input: {
  threadId: string;
  sessions: readonly string[];
  checking: MutableRefObject<boolean>;
  starts: MutableRefObject<number>;
  onThread: () => string;
  reread: () => void;
  go: (liveChecked: boolean) => Promise<void>;
}): Promise<void> {
  input.checking.current = true;
  const starts = input.starts.current;
  let ended: boolean[];
  try {
    ended = await Promise.all(input.sessions.map((session) => sessionEnded(input.threadId, session)));
  } finally {
    input.checking.current = false;
  }
  input.reread();
  if (input.starts.current !== starts || input.onThread() !== input.threadId) return;
  await input.go(!ended.some(Boolean));
}

/**
 * Once a machine is linked: the writes this Inbox holds for one, and the notices about ones that did not land. The
 * `outbox` frames keep them; the `machines` snapshot of every stream that opens reads them again whole, so a frame
 * lost in a reconnect never leaves "Will send when … is back" beside a delivered reply.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { inboxApi, type OutboxView } from '../api';
import { outboxAfterRead, outboxPending, outboxRead as wholeOutbox, trimDelivered } from '../machines';
import { typedSettled } from '../typedBack';

export function useHeldWrites(anyMachineLinked: boolean) {
  /** Writes held for other machines, by key (the outbox's own frames keep it): "Sending…" until their machine answers. */
  const [outbox, setOutbox] = useState<ReadonlyMap<string, OutboxView>>(() => new Map());
  const outboxRead = useRef(0);
  /** A whole read is owed: none yet, the stream was away since, or the last one failed. The next `machines` frame makes it. */
  const outboxOwed = useRef(true);
  const outboxRef = useRef(outbox);
  const putOutbox = useCallback((next: Map<string, OutboxView>) => {
    trimDelivered(next);
    outboxRef.current = next;
    setOutbox(next);
  }, []);
  useEffect(() => typedSettled(outbox.values()), [outbox]);
  /** Read the held writes again, when owed; answers the machines whose pending writes settled meanwhile. */
  const reloadOutbox = useCallback(async (): Promise<Set<string>> => {
    const settled = new Set<string>();
    if (!outboxOwed.current) return settled;
    outboxOwed.current = false;
    const mine = ++outboxRead.current, asked = performance.now(), before = outboxRef.current;
    try {
      const { waiting, notices } = await inboxApi.outbox();
      if (mine !== outboxRead.current) return settled;
      const next = wholeOutbox(outboxAfterRead(before, outboxRef.current, [...waiting, ...notices]), asked);
      for (const entry of outboxRef.current.values()) {
        const now = next.get(entry.key);
        if (outboxPending(entry) && (!now || !outboxPending(now))) settled.add(entry.machine);
      }
      putOutbox(next);
    } catch {
      if (mine === outboxRead.current) outboxOwed.current = true;
    }
    return settled;
  }, [putOutbox]);
  useEffect(() => {
    if (anyMachineLinked) void reloadOutbox();
  }, [anyMachineLinked, reloadOutbox]);
  const dismissOutbox = useCallback((key: string) => {
    const entry = outboxRef.current.get(key);
    if (entry) putOutbox(new Map(outboxRef.current).set(key, { ...entry, dismissed: true }));
    void inboxApi.dismissOutbox(key).catch(() => {});
  }, [putOutbox]);
  return { outbox, outboxRef, outboxOwed, putOutbox, reloadOutbox, dismissOutbox };
}

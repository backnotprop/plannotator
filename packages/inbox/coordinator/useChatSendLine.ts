import { useLayoutEffect, useState } from 'react';
import type { MachineView } from '../api';
import { outboxLine } from '../machines';
import type { SendDrawn } from '../data/actions/sendDraw';
import type { DeliveryLine } from '../deliveryLine';

// The message read and the run read arrive independently, especially from a linked Inbox.
// Carry only a Send seen here across that gap. Never manufacture work for a thread opened
// on an old reply. If no run follows, let the brief acknowledgement leave on its own.
export function useChatSendLine(enabled: boolean, preview: SendDrawn | undefined, lastKey: string, delivery: DeliveryLine | null, machine: MachineView | null) {
  const [sentKey, setSentKey] = useState<string | null>(null);
  // Online, a linked Send goes through the outbox before the remote thread read.
  // It is still the same Send even when the outbox drops its entry first. An offline
  // computer keeps its own waiting line with the message instead.
  const connected = !machine || machine.state === 'online' || machine.state === 'connecting';
  const pending = enabled && connected && !preview?.failed ? preview : null;
  const key = pending?.key ?? null;
  const accepted = enabled && connected && !preview && sentKey !== null && sentKey === lastKey;
  useLayoutEffect(() => {
    if (!accepted) {
      setSentKey(key);
      return;
    }
    const timer = setTimeout(() => setSentKey(null), 5000);
    return () => clearTimeout(timer);
  }, [key, accepted]);
  if (pending?.held && !pending.listed) return outboxLine(pending.held, machine)?.text ?? 'Sending…';
  if (pending) return pending.went || pending.writtenId ? 'Sent' : 'Sending…';
  if (!accepted) return null;
  switch (delivery?.state) {
    case 'undelivered': return null;
    case 'saved': return 'Saved';
    case 'sending': return 'Sending…';
    case 'queued': return 'Queued';
    default: return 'Sent';
  }
}

import { useLayoutEffect, useState } from 'react';
import type { SendDrawn } from '../data/actions/sendDraw';
import type { DeliveryLine } from '../deliveryLine';

// The message read and the run read arrive independently, especially from a linked Inbox.
// Carry only a Send seen here across that gap. Never manufacture work for a thread opened
// on an old reply. If no run follows, let the brief acknowledgement leave on its own.
export function useChatSendLine(enabled: boolean, preview: SendDrawn | undefined, lastKey: string, delivery: DeliveryLine | null) {
  const [sentKey, setSentKey] = useState<string | null>(null);
  const pending = enabled && preview && !preview.held && !preview.listed ? preview : null;
  const key = pending?.key ?? null;
  const accepted = enabled && !preview && sentKey !== null && sentKey === lastKey &&
    !delivery?.wait && delivery?.state !== 'undelivered';
  useLayoutEffect(() => {
    if (!accepted) {
      setSentKey(key);
      return;
    }
    const timer = setTimeout(() => setSentKey(null), 5000);
    return () => clearTimeout(timer);
  }, [key, accepted]);
  if (pending) return pending.went || pending.writtenId ? 'Sent' : 'Sending…';
  if (!accepted) return null;
  switch (delivery?.state) {
    case 'saved': return 'Saved';
    case 'sending': return 'Sending…';
    case 'queued': return 'Queued';
    default: return 'Sent';
  }
}

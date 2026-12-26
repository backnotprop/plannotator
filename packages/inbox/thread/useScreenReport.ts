import { useCallback, useEffect, useRef } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { PaneOnScreen } from '../panes/onScreen';

const JUST_DRAWN_MS = 15_000;

export function useScreenReport(options: {
  threadId: string;
  covered: boolean;
  messagesHidden: boolean;
  drew: (messageId: string) => boolean;
  atEnd: () => boolean;
  onChange: ((state: PaneOnScreen | null) => void) | undefined;
}): (added: readonly InboxMessageWire[], followed: boolean) => void {
  const latest = useRef(options);
  latest.current = options;
  const arrivals = useRef(new Map<string, { at: number; followed: boolean }>());
  const { threadId, covered } = options;
  useEffect(() => {
    const shows = (messageId: string) => {
      const now = latest.current;
      if (now.messagesHidden) return false;
      if (!now.drew(messageId)) return now.atEnd();
      const arrival = arrivals.current.get(messageId);
      return !arrival || arrival.followed || Date.now() - arrival.at > JUST_DRAWN_MS;
    };
    latest.current.onChange?.({ threadId, covered, shows });
  }, [threadId, covered]);
  useEffect(() => () => latest.current.onChange?.(null), []);
  return useCallback((added, followed) => {
    for (const [index, message] of added.entries()) arrivals.current.set(message.id, { at: Date.now(), followed: followed && index === 0 });
  }, []);
}

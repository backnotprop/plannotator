import { useCallback, useEffect, useRef } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { shownFeed } from '../coordinator/floatingFoot';
import { firstLinesInView, measureFirstLines, requiredLines } from '../seenOnSight';
import type { PaneOnScreen } from '../panes/onScreen';

const FOLLOWING_MS = 2_000;

export function useScreenReport(options: {
  threadId: string;
  covered: boolean;
  messagesHidden: boolean;
  body: () => HTMLElement | null;
  articleOf: (messageId: string) => HTMLElement | null;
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
      const article = now.articleOf(messageId);
      if (!article) return now.atEnd();
      const arrival = arrivals.current.get(messageId);
      if (arrival?.followed && Date.now() - arrival.at < FOLLOWING_MS) return true;
      const body = now.body();
      if (!body) return false;
      const view = shownFeed(body);
      return firstLinesInView(requiredLines(measureFirstLines(article), view), view);
    };
    latest.current.onChange?.({ threadId, covered, shows });
  }, [threadId, covered]);
  useEffect(() => () => latest.current.onChange?.(null), []);
  return useCallback((added, followed) => {
    for (const [index, message] of added.entries()) arrivals.current.set(message.id, { at: Date.now(), followed: followed && index === 0 });
  }, []);
}

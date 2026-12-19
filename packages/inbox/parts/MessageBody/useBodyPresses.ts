/** What a press on a message's body does: a tag opens its page, a highlight its comment (MessageBody.tsx). */
import { useCallback, useRef, type MouseEvent as ReactMouseEvent, type MutableRefObject } from 'react';
import { routeOf } from '../../app/route';
import { writeRoute } from '../../app/writeRoute';
import type { useBodyComments } from './useBodyComments';

export function useBodyPresses({ tapOpens, commentsRef }: {
  tapOpens: (link: Element) => boolean;
  commentsRef: ReturnType<typeof useBodyComments>['commentsRef'];
}) {
  const pressSelected = useRef(false);
  const openHashtag = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as Element | null;
      // The preview is portaled: its own links are plain in-app links.
      if (target?.closest?.('[data-tag-peek]')) return;
      const link = target?.closest?.('a[href^="#board&initiative="], a[href^="#tag="]');
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (tapOpens(link)) return;
      writeRoute(routeOf(link.getAttribute('href')!));
    },
    [tapOpens],
  );
  const openHighlight = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const mark = target.closest?.<HTMLElement>('[data-bind-id], [data-highlight-id]');
    const id = mark?.getAttribute('data-bind-id') ?? mark?.getAttribute('data-highlight-id');
    // A link in the highlight stays a link. A comment not sent yet (its draft mark) is the Viewer's: it opens the box.
    if (!id || target.closest('a, button') || mark?.classList.contains('comment-draft')) return;
    const option = target.closest('[data-question-option]');
    if (option && !event.defaultPrevented && !option.querySelector('input:disabled')) return;
    // A press that ended in a selection (a drag, a double or triple click) is the comment toolbar's.
    commentsRef.current?.onOpen?.(pressSelected.current || event.detail > 1 ? null : id);
  };
  // Read on the way down: the highlighter takes the selection away at this mouseup, so the click finds none.
  const readPress = () => {
    pressSelected.current = window.getSelection()?.isCollapsed === false;
  };

  return { openHashtag, openHighlight, readPress };
}

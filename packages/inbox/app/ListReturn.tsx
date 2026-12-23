import { Activity, useLayoutEffect, useRef, type ReactNode } from 'react';
import { noteReturn } from '../holdView';

/**
 * One list per window. While another page covers it, keep the rows already drawn
 * (including a phone's progress down the list). Activity disconnects effects
 * such as shortcuts and observers. A direct link has no list to build or keep.
 * Always use the current rows on return, even if they changed while away.
 */
export function ListReturn({ list }: { list: ReactNode }) {
  const last = useRef<ReactNode>(null);
  const shown = useRef(false);
  if (!list && shown.current) noteReturn();
  useLayoutEffect(() => {
    shown.current = !!list;
    if (list) last.current = list;
  }, [list]);
  return <Activity mode={list ? 'visible' : 'hidden'}>{list ?? last.current}</Activity>;
}

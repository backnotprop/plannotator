import type { ReactNode } from 'react';
import type { ThreadPaneProps } from '../thread/paneProps';

/** A coordinator's first message after the message it follows; the start with no goal is not drawn. */
export function withFirstCard(first: ThreadPaneProps['firstCard'], id: string, drawn: ReactNode[]): ReactNode[] {
  if (first?.after !== id && first?.hides !== id) return drawn;
  return [...(first.hides === id ? [] : drawn), ...(first.after === id ? [first.card] : [])];
}

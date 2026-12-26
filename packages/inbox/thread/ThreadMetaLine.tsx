/**
 * The thread's count-and-time line, at the top of its messages. A message that arrives can make it a line taller ("1 new
 * since you looked" wraps on a phone), and in Safari's engine the thread has no scroll anchoring: a reader further down saw the whole thread
 * move 20 px down as the message came in. When the line is above the view and changes height, what is in the view is
 * put back where it was before the frame is painted. A browser that anchored it already finds nothing to move. Only a
 * change of its words (`words`) is measured: a keystroke in the reply box re-renders the thread and reads nothing. Not
 * while a place is held (threadPlace.ts `holdPlace`, which turns the view's anchoring off): it puts the view back itself,
 * and a scroll it did not make would end it.
 */
import { Component, createRef, type ReactNode, type RefObject } from 'react';

type Props = { body: RefObject<HTMLElement | null>; sessions: boolean; words: string; children: ReactNode };
type Held = { height: number; el: HTMLElement; top: number } | null;

export class ThreadMetaLine extends Component<Props> {
  private line = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(before: Props): Held {
    if (before.words === this.props.words) return null;
    const body = this.props.body.current;
    const line = this.line.current;
    if (!body || !line || body.style.overflowAnchor === 'none') return null;
    const view = body.getBoundingClientRect();
    if (view.height === 0 || line.getBoundingClientRect().bottom > view.top) return null;
    let el = document.elementFromPoint?.(view.left + view.width / 2, view.top + view.height / 3) as HTMLElement | null;
    while (el && el.parentElement !== body) el = el.parentElement;
    return el ? { height: line.offsetHeight, el, top: el.getBoundingClientRect().top } : null;
  }

  componentDidUpdate(_props: unknown, _state: unknown, held: Held) {
    const body = this.props.body.current;
    if (!held || !body || this.line.current?.offsetHeight === held.height || !held.el.isConnected) return;
    const shift = held.el.getBoundingClientRect().top - held.top;
    if (Math.abs(shift) >= 1) body.scrollTop += shift;
  }

  render() {
    return <div ref={this.line} className="ib-tmeta" data-thread-meta="" data-sessions={this.props.sessions ? '' : undefined}>{this.props.children}</div>;
  }
}

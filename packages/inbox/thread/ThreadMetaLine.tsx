/**
 * The thread's count-and-time line, at the top of its messages. A message that arrives can make it a line taller ("1 new
 * since you looked" wraps on a phone), and WebKit has no scroll anchoring: a reader further down saw the whole thread
 * move 20 px down as the message came in. When the line is above the view and changes height, what is in the view is
 * put back where it was before the frame is painted. Only a change of its words, or of the snooze lines beside it
 * (`words`), is measured: a keystroke in the reply box re-renders the thread and reads nothing. Not while a place is
 * held (threadPlace.ts `holdPlace`, which turns the view's anchoring off): it puts the view back itself, and a scroll it
 * did not make would end it. The browser's anchoring is off for that one update: Safari counts only one of two lines
 * that change at once ("Snoozed until" goes, "Back from snooze" comes). A thread of one message draws no line
 * (`drawn`) and its place is kept all the same, once the message's own top is above the view.
 */
import { Component, createRef, type ReactNode, type RefObject } from 'react';

type Props = { drawn: boolean; body: RefObject<HTMLElement | null>; sessions: boolean; words: string; children: ReactNode };
type Held = { el: HTMLElement; top: number; anchor: string } | null;

export class ThreadMetaLine extends Component<Props> {
  private line = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(before: Props): Held {
    if (before.words === this.props.words) return null;
    const body = this.props.body.current;
    const line = this.line.current;
    if (!body || body.style.overflowAnchor === 'none') return null;
    const view = body.getBoundingClientRect();
    if (view.height === 0 || (line && line.getBoundingClientRect().bottom > view.top)) return null;
    let el = document.elementFromPoint?.(view.left + view.width / 2, view.top + view.height / 3) as HTMLElement | null;
    while (el && el.parentElement !== body) el = el.parentElement;
    if (!el) return null;
    const top = el.getBoundingClientRect().top;
    if (!line && top > view.top) return null;
    const held = { el, top, anchor: body.style.overflowAnchor };
    body.style.overflowAnchor = 'none';
    return held;
  }

  componentDidUpdate(_props: unknown, _state: unknown, held: Held) {
    const body = this.props.body.current;
    if (!held || !body) return;
    const shift = held.el.isConnected ? held.el.getBoundingClientRect().top - held.top : 0;
    if (Math.abs(shift) >= 1) body.scrollTop += shift;
    body.style.overflowAnchor = held.anchor;
  }

  render() {
    if (!this.props.drawn) return null;
    return <div ref={this.line} className="ib-tmeta" data-thread-meta="" data-sessions={this.props.sessions ? '' : undefined}>{this.props.children}</div>;
  }
}

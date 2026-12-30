import { Component, type ReactNode, type RefObject } from 'react';
import { sharedShift, type RowTops } from '../listWindow/hold';

function rowsInView(body: HTMLElement): RowTops {
  const box = body.getBoundingClientRect();
  return [...body.querySelectorAll<HTMLElement>('[data-thread-id]')].flatMap((el) => {
    const { top, bottom, height } = el.getBoundingClientRect();
    return height && bottom > box.top && top < box.bottom ? [{ id: el.getAttribute('data-thread-id')!, y: top - box.top }] : [];
  });
}

/** Reviews' bar comes and goes above its rows, which are all in the page: scrolled down, the ones in view stay where they are. */
export class HoldRowsOnBar extends Component<{ body: RefObject<HTMLElement | null>; lines: number; children?: ReactNode }> {
  getSnapshotBeforeUpdate(prev: { lines: number }): RowTops | null {
    const body = this.props.body.current;
    return prev.lines === this.props.lines || !body || body.scrollTop <= 0 ? null : rowsInView(body);
  }

  componentDidUpdate(_prev: unknown, _state: unknown, before: RowTops | null) {
    const body = this.props.body.current;
    if (!before || !body) return;
    const origin = body.getBoundingClientRect().top;
    const shift = sharedShift(before, (id) => {
      const el = body.querySelector(`[data-thread-id="${CSS.escape(id)}"]`);
      return el ? el.getBoundingClientRect().top - origin : undefined;
    });
    if (shift) body.scrollTop += shift;
  }

  render() {
    return this.props.children ?? null;
  }
}

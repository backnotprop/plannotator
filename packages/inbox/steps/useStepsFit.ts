import { useLayoutEffect, useRef, type RefObject } from 'react';
import { drawStepsFit, fitFootRow, laidOutChildren, markFootClose } from '../footFit';

/**
 * The line beside Reply gives way first when the row is short: its chevron goes (footFit.ts). Beside the open questions
 * button, that button's fit does it; alone, the line fits itself, on each render and resize. `on`: the line is drawn.
 */
export function useStepsFit(trigger: RefObject<HTMLElement | null>, on: boolean, skip = false): void {
  const fittedFor = useRef('');
  const fitRef = useRef<() => void>(() => {});
  const row = () => trigger.current?.closest<HTMLElement>('[data-foot-buttons]');
  fitRef.current = () => {
    const buttons = row();
    if (skip || !buttons || buttons.querySelector('[data-open-questions]')) return;
    const key = `${buttons.getBoundingClientRect().width}|${laidOutChildren(buttons).map((el) => el.textContent ?? '').join('|')}`;
    if (key === fittedFor.current) return;
    fittedFor.current = key;
    markFootClose(buttons);
    drawStepsFit(buttons, fitFootRow(buttons, [false, true], (narrow) => drawStepsFit(buttons, narrow)) ?? false);
  };
  useLayoutEffect(() => fitRef.current());
  useLayoutEffect(() => {
    const buttons = row();
    if (!buttons || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitRef.current());
    observer.observe(buttons);
    return () => observer.disconnect();
  }, [on]);
  // The line gone: nothing else clears the marks its fit left on the row.
  useLayoutEffect(() => {
    const buttons = row();
    return () => ['data-foot-close', 'data-steps-fit'].forEach((mark) => buttons?.removeAttribute(mark));
  }, [on]);
}

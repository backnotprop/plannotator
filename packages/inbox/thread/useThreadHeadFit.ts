import { useEffect, useLayoutEffect, useRef } from 'react';
import { clearPhoneHead, fitPhoneHead } from '../headFit';

/** Fit the ordinary header after changes in its buttons, width or fonts.
 * Coordinator worker actions use the tab strip's own width budget. */
export function useThreadHeadFit(headSig: string, phone: boolean, worker: boolean) {
  const headRef = useRef<HTMLDivElement>(null);
  const headFittedFor = useRef('');
  const fitHeadRef = useRef<(force?: boolean) => void>(() => {});
  fitHeadRef.current = (force = false) => {
    const head = headRef.current;
    // The thread's search has the whole bar: its other buttons are fitted once they are back.
    if (!head || worker || head.hasAttribute('data-find-whole')) return;
    const key = `${head.getBoundingClientRect().width}|${headSig}`;
    if (!force && key === headFittedFor.current) return;
    headFittedFor.current = key;
    if (phone) fitPhoneHead(head);
    else clearPhoneHead(head);
  };
  useLayoutEffect(() => fitHeadRef.current());
  useEffect(() => {
    const head = headRef.current;
    if (!head || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitHeadRef.current());
    observer.observe(head);
    // Words measured in a fallback font fit differently once the real one loads.
    void document.fonts?.ready.then(() => fitHeadRef.current(true));
    return () => observer.disconnect();
  }, []);
  return headRef;
}

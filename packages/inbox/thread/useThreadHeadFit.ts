import { useEffect, useLayoutEffect, useRef } from 'react';
import { clearPhoneHead, fitPhoneHead, forgetFace } from '../headFit';

/** Fit the ordinary header after changes in its buttons, width or fonts.
 * Coordinator worker actions use the tab strip's own width budget.
 * The agent's face beside the title waits until the bar's buttons stop changing (`FACE_SETTLE_MS`), so a button that
 * comes a moment later never takes a face away that was already drawn (headFit.ts `fitPhoneHead`). */
const FACE_SETTLE_MS = 400;

export function useThreadHeadFit(headSig: string, phone: boolean, worker: boolean, threadId: string) {
  const headRef = useRef<HTMLDivElement>(null);
  const headFittedFor = useRef('');
  const fitHeadRef = useRef<(force?: boolean) => void>(() => {});
  const faceWait = useRef(true);
  const faceFor = useRef(threadId);
  if (faceFor.current !== threadId) {
    faceFor.current = threadId;
    faceWait.current = true;
    if (headRef.current) forgetFace(headRef.current);
  }
  fitHeadRef.current = (force = false) => {
    const head = headRef.current;
    if (!head || worker) return;
    const key = `${head.getBoundingClientRect().width}|${headSig}`;
    if (!force && key === headFittedFor.current) return;
    headFittedFor.current = key;
    if (phone) fitPhoneHead(head, faceWait.current);
    else clearPhoneHead(head);
  };
  useLayoutEffect(() => fitHeadRef.current());
  useEffect(() => {
    if (!faceWait.current) return;
    const settled = setTimeout(() => {
      faceWait.current = false;
      fitHeadRef.current(true);
    }, FACE_SETTLE_MS);
    return () => clearTimeout(settled);
  }, [headSig, threadId]);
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

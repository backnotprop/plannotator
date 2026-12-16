/**
 * Whether a phone's thread bar draws the agent's face beside the title (thread/TitleFace.tsx). Decided before the
 * first paint and held while that thread stays open at that width: the face is there in the first frame or not at
 * all, so it never comes, goes or moves (the owner, 2026-12-16: no pop-in).
 *
 * The first render draws the face; the bar is fitted with it (headFit.ts gives way as it does for any button, all
 * but the way back's label: the face would move); then, still before the paint, the bar is read. The face stays when
 * the title keeps its floor (`SUBJECT_FLOOR`, about 12 characters) plus room for what may still come into this bar
 * while it is open (`ahead`); else the bar draws again without it and the messages keep their faces.
 * Room is held only for what can come here: Artifacts when the messages hold files (read after the first paint),
 * Work and decisions while its switch is known on, Expand on a one-message thread, PRs before the thread's row is read.
 * A canvas, rarely there, holds none: when one comes the title gives up the room and the face stays where it is.
 */
import { useReducer, useRef, useSyncExternalStore } from 'react';
import { inboxHtmlBlocksOf } from '@plannotator/core/inbox-artifact-pins';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { SUBJECT_FLOOR } from '../headFit';

/** A button that may still come, at its size once the bar has given way (`data-fit~="count"`). */
export const ICON = 44;

/** Whether the bar read with the face keeps it: the way back whole, and the title its floor plus what may come. */
export function phoneFaceFits({ fit, title, ahead }: { fit: string; title: number; ahead: number }): boolean {
  return !fit.split(' ').includes('back') && title - ahead >= SUBJECT_FLOOR - 0.5;
}

/** The thread's messages hold an artifact (a file, a picture, a guide, a page) before its files are read. */
export const artifactsAhead = (messages: readonly InboxMessageWire[]) =>
  messages.some((m) => !!m.attachments?.length || !!m.inline_images?.length || !!m.guide || inboxHtmlBlocksOf(m).length > 0);

const onResize = (change: () => void) => {
  window.addEventListener('resize', change);
  return () => window.removeEventListener('resize', change);
};
const viewport = () => document.documentElement.clientWidth;

export interface PhoneTitleFace {
  /** Draw the face (always off a phone). */
  face: boolean;
  /** The title's floor while the face is drawn on a phone, for headFit (`data-fit-subject`); else undefined. */
  floor: number | undefined;
  /** Read the fitted bar before the paint (a layout effect after the bar's fit). */
  settle: (head: HTMLElement | null) => void;
}

/** `ahead`: px of buttons that may still come into this bar while the thread is open. */
export function usePhoneTitleFace(threadId: string, phone: boolean, ahead: number): PhoneTitleFace {
  const width = useSyncExternalStore(onResize, viewport, () => 0);
  const held = useRef<{ key: string; fits: boolean | null }>({ key: '', fits: null });
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  if (!phone) return { face: true, floor: undefined, settle: () => {} };
  const key = `${threadId}|${width}`;
  if (held.current.key !== key) held.current = { key, fits: null };
  const face = held.current.fits !== false;
  return {
    face,
    floor: face ? Math.ceil(SUBJECT_FLOOR + ahead) : undefined,
    settle: (head) => {
      if (!head || held.current.key !== key || held.current.fits !== null) return;
      const title = head.querySelector<HTMLElement>(':scope > h2.ib-phsubj');
      // No face drawn (no agent to show), or no layout (a test DOM): nothing to decide.
      if (!head.querySelector(':scope > [data-title-face]') || !title || head.getBoundingClientRect().width <= 0) return;
      const fits = phoneFaceFits({ fit: head.getAttribute('data-fit') ?? '', title: title.getBoundingClientRect().width, ahead });
      held.current = { key, fits };
      if (!fits) redraw();
    },
  };
}

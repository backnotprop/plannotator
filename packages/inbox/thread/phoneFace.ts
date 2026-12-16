/**
 * Whether a phone's thread bar draws the agent's face beside the title (thread/TitleFace.tsx). Decided before the
 * first paint from what is known then, and held while that thread stays open at that width: the face is there in the
 * first frame or not at all, so it never comes, goes or moves (the owner, 2026-12-16: no pop-in). Strict: the face
 * comes only when the bar has room for it with every button it holds or may soon hold at full width, the way back
 * at its widest and the title at its floor, so nothing in headFit.ts has to give way for it.
 *
 * Reserved: the way back (its chevron, sides and label floor: what it takes before it gives way), ⋯ and Expand
 * (a one-message thread gets Expand with its first reply), and at their widest with a count: Artifacts when the
 * thread's messages hold any (its files are read after the first paint), Work and decisions while its switch is on
 * or not yet read, the questions switch and the PRs button when the bar has them; Ghost and a sketch's button when drawn.
 */
import { useRef, useSyncExternalStore } from 'react';
import { inboxHtmlBlocksOf } from '@plannotator/core/inbox-artifact-pins';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { SUBJECT_FLOOR } from '../headFit';
import { threadPaneRead, useThreadPaneSwitch } from '../threadPane/threadPaneOn';

/** The bar's end padding, the way back at its widest before it gives way (4 + 18 + the label's 56 + 10), an icon. */
const BAR_END = 4, BACK_MOST = 88, ICON = 44;
/** A button with its count (Artifacts, Work and decisions, questions, PRs): 44 px, wider with three digits. */
const COUNTED = 60;
/** The face's 28 px, 4 px before it and the title's 4 px more start (inbox.css `.ib-tface` on a phone). */
export const PHONE_FACE = 36;

export interface PhoneBar {
  width: number;
  /** Buttons with a count the bar holds or may soon hold. */
  counted: number;
  /** Plain 44 px buttons besides ⋯ and Expand (Ghost, a sketch's). */
  icons: number;
}

export function phoneFaceFits({ width, counted, icons }: PhoneBar): boolean {
  return width - BAR_END - BACK_MOST - (2 + icons) * ICON - counted * COUNTED >= PHONE_FACE + SUBJECT_FLOOR;
}

/** The thread's messages hold an artifact (a file, a picture, a guide, a page) before its files are read. */
export const artifactsAhead = (messages: readonly InboxMessageWire[]) =>
  messages.some((m) => !!m.attachments?.length || !!m.inline_images?.length || !!m.guide || inboxHtmlBlocksOf(m).length > 0);

const onResize = (change: () => void) => {
  window.addEventListener('resize', change);
  return () => window.removeEventListener('resize', change);
};
const viewport = () => document.documentElement.clientWidth;

/** True off a phone. On a phone: decided at the thread's first render at this width, then held. */
export function usePhoneTitleFace(threadId: string, phone: boolean, bar: { messages: readonly InboxMessageWire[]; artifacts: boolean; questions: boolean; pulls: boolean; icons: number }): boolean {
  const width = useSyncExternalStore(onResize, viewport, () => 0);
  const paneOn = useThreadPaneSwitch();
  const held = useRef<{ key: string; fits: boolean } | null>(null);
  if (!phone) return true;
  const key = `${threadId}|${width}`;
  if (held.current?.key !== key) {
    const counted = [bar.artifacts || artifactsAhead(bar.messages), paneOn || threadPaneRead() !== false, bar.questions, bar.pulls].filter(Boolean).length;
    held.current = { key, fits: phoneFaceFits({ width, counted, icons: bar.icons }) };
  }
  return held.current.fits;
}

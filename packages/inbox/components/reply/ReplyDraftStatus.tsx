import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { DraftView } from '../../replyDraftView';
import { useReplyHasWords, type ReplyText } from '../../replyText';
import { useMentionBoxOpener } from '../../threadMentions';
import { reportUnsentReply } from '../../unsent';
import { DraftStamp } from '../DraftLabel';

/** The mention menu and reload guard follow even the first and last characters without drawing the pane. */
export function ReplyWriting(props: {
  threadId: string;
  open: boolean;
  onOpen: () => void;
  text: ReplyText;
  kept: boolean;
  sending: boolean;
  loading: boolean;
  subject: string;
  unsentFiles: boolean;
  files: boolean;
  pane: object;
}) {
  const { threadId, open, onOpen, text, kept, sending, loading, subject, unsentFiles, files, pane } = props;
  const words = useReplyHasWords(text);
  useMentionBoxOpener(threadId, open, sending || loading, onOpen, (open ? words : kept) && !sending);
  const writing = open && (words || files);
  useEffect(() => {
    reportUnsentReply({ subject, files: unsentFiles, writing }, pane);
    return () => reportUnsentReply(null, pane);
  }, [subject, unsentFiles, writing, pane]);
  return null;
}

// A phone foot that scrolls under the keyboard keeps the box in place when the line appears or disappears.
// On mount only the parent's layout effect sees the attached ref. Later changes can draw just the stamp.
export function useDraftLine(above: boolean) {
  const draftAboveRef = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const measure = useCallback(() => {
    const node = draftAboveRef.current;
    const was = height.current;
    height.current = 0;
    if (!node) return;
    if (node.firstElementChild) {
      const style = getComputedStyle(node);
      height.current = node.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    }
    const foot = node.closest<HTMLElement>('.ib-pfoot');
    if (foot && height.current !== was) foot.scrollTop += height.current - was;
  }, []);
  useLayoutEffect(measure, [above, measure]);
  return { draftAboveRef, measure };
}

export function ReplyDraftStamp({ view, text, files, measure, onDiscard, disabled }: {
  view: DraftView;
  text: ReplyText;
  files: boolean;
  measure: () => void;
  onDiscard?: () => void;
  disabled: boolean;
}) {
  const state = useSyncExternalStore(view.subscribe, view.read, view.read);
  const words = useReplyHasWords(text);
  const savedNow = state.conflict === null && !state.offer && (words || state.draft?.files?.length) ? (state.draft?.updated_at ?? null) : null;
  // Keep the phone's line steady through Send, even when a late save lands.
  const atPress = useRef(savedNow);
  if (!disabled) atPress.current = savedNow;
  const savedAt = disabled ? atPress.current : savedNow;
  const tooLong = state.conflict === null && state.tooLong;
  const failed = state.conflict === null && state.failed && (words || files);
  const shows = tooLong || failed || savedAt !== null;
  useLayoutEffect(measure, [measure, shows]);
  return <DraftStamp savedAt={savedAt} tooLong={tooLong} failed={failed} onDiscard={onDiscard} disabled={disabled} />;
}

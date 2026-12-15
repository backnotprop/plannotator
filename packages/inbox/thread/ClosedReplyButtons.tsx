import type { Ref } from 'react';
import { formatCount } from '../format';
import { useHoldPress } from '../holdPress';
import { Icon } from '../icons';
import { ShortcutHint, useShortcutAria } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';

interface Props {
  coordinatorChat: boolean;
  phone: boolean;
  draft: boolean;
  draftCount: number;
  draftWords: string;
  footStatusIds: string;
  openBox: () => void;
  onHold?: () => void;
  busy: boolean;
  onSend: () => void;
  sendRef: Ref<HTMLButtonElement>;
}

/** A closed composer offers Reply, or Edit draft with the counts of what's waiting. */
export function ClosedReplyButtons({ coordinatorChat, phone, draft, draftCount, draftWords, footStatusIds, openBox, onHold, busy, onSend, sendRef }: Props) {
  const replyHold = useHoldPress(phone && !!onHold && !draft, () => onHold?.());
  const replyKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'reply' });
  return (
    <>
      {!coordinatorChat && draft && (
        <button type="button" className="ib-btn ib-pri" ref={sendRef} onClick={onSend} disabled={busy} aria-describedby={footStatusIds}>
          <Icon name="send" size={15} />
          Send
        </button>
      )}
      <button
        type="button"
        className="ib-btn"
        {...replyHold.props}
        onClick={() => {
          if (replyHold.swallowClick()) return;
          openBox();
        }}
        data-edit-draft={draft ? '' : undefined}
        data-reply-button=""
        data-reply-hold={'onPointerDown' in replyHold.props ? '' : undefined}
        data-holding={replyHold.holding ? '' : undefined}
        // Its name starts with what it shows (WCAG 2.5.3): "Draft 2: 1 pick, 1 comment. Edit draft".
        aria-label={phone && draft ? `Draft${draftCount > 0 ? ` ${formatCount(draftCount)}` : ''}: ${draftWords}. Edit draft` : undefined}
        aria-describedby={draft ? footStatusIds : undefined}
        aria-keyshortcuts={replyKeys}
      >
        <Icon name={draft ? 'pen' : 'reply'} size={15} />
        {/* On a phone "Draft 2": the pencil and the draft's count are one button (approval "reply-bar-pairs");
            its name says what the count holds ("Draft 2: 1 pick, 1 comment. Edit draft"). On a computer "Edit draft",
            short of room "Edit" (footFit.ts): the words stay as hidden text, so the name is "Edit draft". */}
        {draft ? (
          phone ? (
            <>
              <span aria-hidden="true">Draft</span>
              {draftCount > 0 && (
                <span className="ib-draft-n" aria-hidden="true" data-draft-count="">
                  {formatCount(draftCount)}
                </span>
              )}
            </>
          ) : (
            <span>
              Edit<span className="ib-fl"> draft</span>
            </span>
          )
        ) : (
          'Reply'
        )}
        <ShortcutHint scope={inboxThreadShortcuts} action="reply" className="ib-kbd ib-btn-kbd" />
      </button>
    </>
  );
}

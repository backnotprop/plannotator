/**
 * What a flat list of comments adds to one comment once comments go to the
 * agent in rounds (#1116, experimental "persistent-comments"): the list stays
 * as it is, one comment per item, with no tree, and each item gains what the
 * rounds give it, in two places. At the top right of its head
 * (`CommentListState`): its round ("Round 2", or "Draft" for a draft) and its
 * state, what became of its send (Queued, Delivered, Read, Working, Replied)
 * or its resolution ("Resolved", in the colour the boxes give it, in place of
 * what became of its send). In the line under it (`CommentListMeta`): what
 * its box holds, as its folded line counts it ("2 messages · 1 sub-thread · 1
 * image", `boxCounts`; the replies themselves are read in the thread's box,
 * in the text), then at its right its controls, framed: Send for a draft (it
 * goes alone, at once), Reply (where the host opens its box's field) and
 * Resolve or Reopen for a sent thread.
 *
 * One element for every list: the screens' annotations panel and the Inbox
 * window's lists, each entry read from the boxes' tree by one mapping
 * (`SentListState` and `SentListLine`, both from `readEntry`). Host-neutral
 * (props only); drawn with Tailwind's theme tokens, which both apps compile
 * from ui's components.
 */
import { useState, type ReactNode } from 'react';
import type { InboxCommentSendStatus } from '@plannotator/core/inbox-comment-sends';
import { SENT_DRAFT_WORD, SENT_STATUS_WORDS, heldUnder, sentTone } from './SentThreads';
import type { SentCommentsTree, SentThreadRecord } from './sentCommentsTree';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * What a thread's box holds, as its folded line and the terminal's rail bubble count it
 * (docs/états-des-annotations.md, Compteur): "2 messages · 1 sub-thread · 1 image", its messages (the comment and the
 * replies under it, its sub-threads' not counted), then its sub-threads at any depth and its comment's images, each
 * only when there are some.
 */
export function boxCounts(messages: number, subThreads: number, images: number): string {
  return [plural(messages, 'message'), ...(subThreads > 0 ? [plural(subThreads, 'sub-thread')] : []), ...(images > 0 ? [plural(images, 'image')] : [])].join(' \u00b7 ');
}

export interface CommentListMetaProps {
  /** Not sent yet: "Draft", and Send when `onSend`. */
  draft?: boolean;
  /** The round it went in (a sent one). */
  round?: number;
  status?: InboxCommentSendStatus;
  /** A sent thread's state; absent for an element with no state of its own (a reply). */
  resolved?: boolean;
  /** What its box holds (`boxCounts`): its messages, sub-threads and images; absent for a reply. */
  counts?: { messages: number; subThreads: number; images: number };
  /** Sends this draft alone, at once (the round stays open); true once it went. */
  onSend?: () => Promise<boolean>;
  /** Resolves the thread (true) or opens it again (false). */
  onResolve?: (resolved: boolean) => void;
  /** Replies under the thread, where its box is (the host opens the box's field). */
  onReply?: () => void;
  /** The host's own: in the state, its states after the round (a Not delivered); in the line, its controls after these (a Retry). */
  children?: ReactNode;
}

const CHIP = 'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none';
// A button reads as one, framed on a light ground, as in the boxes (the bench, R47).
const ACTION = 'shrink-0 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] transition-colors hover:bg-muted disabled:cursor-default disabled:opacity-50';

/** A draft's Send: disabled while it goes, pressable again when it did not go. */
function SendButton({ onSend, className }: { onSend: () => Promise<boolean>; className: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      data-comment-meta-send=""
      disabled={busy}
      onClick={async (event) => {
        event.stopPropagation();
        setBusy(true);
        let went = false;
        try {
          went = await onSend();
        } finally {
          if (!went) setBusy(false);
        }
      }}
    >
      Send
    </button>
  );
}

/** One entry of a flat list as the boxes' tree knows it: a comment or a sub-thread, or a reply (`reply`), and what carried it (null: a draft). */
export interface SentListEntry {
  id: string;
  sent_reply_id: string | null;
  reply?: boolean;
  /** The images attached to the comment, which the line counts. */
  images?: number;
}

type SentListTree = Pick<SentCommentsTree<SentThreadRecord>, 'rounds' | 'resolved' | 'replies' | 'subThreads' | 'statuses'>;

/**
 * What the boxes' tree (`SentCommentsTree`) says of one entry of a flat list: the one reading of a comment's round,
 * status, resolution and replies for every list (the Inbox's comments list and its file panel, the screens' column),
 * so a list says what the comment's box says. A draft: "Draft". A thread (a comment or a sub-thread): its round, its
 * send's status (`withoutStatus`: the host says it did not arrive; none once resolved), its resolution and what its box
 * holds. A reply: its round and status.
 */
function readEntry(entry: SentListEntry, tree: SentListTree, withoutStatus = false): CommentListMetaProps {
  if (entry.sent_reply_id === null) return { draft: true };
  const sent = { round: tree.rounds.get(entry.sent_reply_id), status: withoutStatus ? undefined : tree.statuses?.get(entry.id) };
  if (entry.reply === true) return sent;
  return {
    ...sent,
    resolved: tree.resolved.has(entry.id),
    counts: {
      messages: 1 + (tree.replies.get(entry.id)?.length ?? 0),
      subThreads: heldUnder(entry.id, tree.replies, tree.subThreads, undefined, null).subs,
      images: entry.images ?? 0,
    },
  };
}

/** The round and state of one entry of a flat list (`readEntry`), for the top right of its head. `children`: the host's own states (a Not delivered). */
export function SentListState({ entry, tree, withoutStatus = false, children }: { entry: SentListEntry; tree: SentListTree; withoutStatus?: boolean; children?: ReactNode }) {
  return <CommentListState {...readEntry(entry, tree, withoutStatus)}>{children}</CommentListState>;
}

/**
 * The line under one entry of a flat list (`readEntry`): a thread's box counted, then at its right a draft's Send
 * (`onSend`), a thread's Reply (`onReply`) and Resolve or Reopen (`onResolve`). `children`: the host's own controls (a Retry).
 */
export function SentListLine({
  entry,
  tree,
  onSend,
  onResolve,
  onReply,
  children,
}: {
  entry: SentListEntry;
  tree: SentListTree;
  onSend?: () => Promise<boolean>;
  onResolve?: (resolved: boolean) => void;
  onReply?: () => void;
  children?: ReactNode;
}) {
  return (
    <CommentListMeta {...readEntry(entry, tree)} onSend={onSend} onResolve={onResolve} onReply={onReply}>
      {children}
    </CommentListMeta>
  );
}

/** A comment's round and state, pushed to the right of its head's row (`ml-auto`); nothing when there is nothing to say. */
export function CommentListState({ draft = false, round, status, resolved, children }: Pick<CommentListMetaProps, 'draft' | 'round' | 'status' | 'resolved' | 'children'>) {
  if (!draft && round === undefined && status === undefined && resolved !== true && !children) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      {draft ? (
        <span className={`${CHIP} bg-muted text-muted-foreground`} data-comment-meta-round="" data-sent-tone={sentTone('draft')}>
          {SENT_DRAFT_WORD}
        </span>
      ) : (
        round !== undefined && (
          <span className={`${CHIP} bg-muted text-muted-foreground`} data-comment-meta-round={round}>
            Round {round}
          </span>
        )
      )}
      {/* A resolved thread says Resolved alone, as its box's head does (its state, docs/états-des-annotations.md). */}
      {!draft && status && resolved !== true && (
        <span className={`${CHIP} bg-muted text-muted-foreground`} data-comment-meta-status={status} data-sent-tone={sentTone(status)}>
          {SENT_STATUS_WORDS[status]}
        </span>
      )}
      {!draft && resolved === true && (
        <span className={`${CHIP} font-semibold`} data-comment-meta-resolved="" data-sent-tone={sentTone('resolved')}>
          Resolved
        </span>
      )}
      {children}
    </span>
  );
}

/** The rounds' line under one comment of a flat list, its counts then its controls at its right; nothing when there is nothing to say. */
export function CommentListMeta({ draft = false, resolved, counts, onSend, onResolve, onReply, children }: Omit<CommentListMetaProps, 'round' | 'status'>) {
  // Reply and Resolve belong to a thread, the one with a state of its own (never a draft, never a reply).
  const thread = !draft && resolved !== undefined;
  const actions = (draft && onSend) || (thread && (onReply || onResolve)) || children;
  if (!actions && !counts) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground" data-comment-meta="">
      {counts && (
        <span className="min-w-0 truncate" data-comment-meta-replies={counts.messages - 1} data-comment-meta-counts="">
          {boxCounts(counts.messages, counts.subThreads, counts.images)}
        </span>
      )}
      {actions && (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {draft && onSend && <SendButton onSend={onSend} className={`${ACTION} font-semibold text-primary`} />}
          {thread && onReply && (
            <button
              type="button"
              className={`${ACTION} text-foreground`}
              data-comment-meta-reply=""
              onClick={(event) => {
                event.stopPropagation();
                onReply();
              }}
            >
              Reply
            </button>
          )}
          {thread && onResolve && (
            <button
              type="button"
              className={`${ACTION} text-foreground`}
              data-comment-meta-resolve={resolved ? 'reopen' : 'resolve'}
              onClick={(event) => {
                event.stopPropagation();
                onResolve(!resolved);
              }}
            >
              {resolved ? 'Reopen' : 'Resolve'}
            </button>
          )}
          {children}
        </span>
      )}
    </div>
  );
}

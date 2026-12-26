import { isPersonAuthor } from '@plannotator/core/inbox-types';
import { useEffect } from 'react';
import type { InboxDraft, InboxDraftFile, InboxMessageWire, InboxReplyDraft } from '@plannotator/core/inbox-types';
import { awayIn, takeBackOffered, useTakeBack } from '../takeBack';
import type { HeldScope } from '../components/heldWrite';

export interface ThreadTakeBackHost {
  threadId: string;
  /** The thread's messages: the first message is taken back only when it is the only one. */
  messages: readonly InboxMessageWire[];
  allowed: boolean;
  lastBlocked: (message: InboxMessageWire) => boolean;
  nameOf: (message: InboxMessageWire) => string;
  settle: () => Promise<boolean>;
  reload: () => Promise<InboxReplyDraft | null | undefined>;
  /** `late`: a held take-back that landed later (the box keeps files attached meanwhile). */
  fill: (body: string, files: readonly InboxDraftFile[], late: boolean) => void;
  compose: (draft: InboxDraft) => void;
  changed: () => Promise<void>;
  scope?: HeldScope;
  /** The reply box's words now (none when it is shut). */
  typed?: () => string;
}

export function useThreadTakeBack(host: ThreadTakeBackHost) {
  const takeBack = useTakeBack({ threadId: host.threadId, settle: host.settle, reload: host.reload, fill: (draft, late) => host.fill(draft.body, draft.files ?? [], late), compose: host.compose, changed: host.changed, scope: host.scope, typed: host.typed });
  useEffect(() => takeBack.clear(), [host.threadId]);
  const canGoBack = (message: InboxMessageWire) => takeBackOffered(message, host.messages.length === 1) && !host.lastBlocked(message);
  const refused = awayIn(takeBack.state?.line) === null ? null : takeBack.state!.id;
  const over = refused !== null && !host.messages.some((message) => message.id === refused && canGoBack(message));
  useEffect(() => {
    if (over) takeBack.clear();
  }, [over]);
  const takeBackOf = (message: InboxMessageWire) =>
    host.allowed && isPersonAuthor(message.author) && canGoBack(message) ? () => void takeBack.take(message.id, host.nameOf(message)) : null;
  return { takeBack, takeBackOf };
}

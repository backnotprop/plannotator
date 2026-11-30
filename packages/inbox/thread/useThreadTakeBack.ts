import { useEffect } from 'react';
import type { InboxDraft, InboxDraftFile, InboxMessageWire, InboxReplyDraft } from '@plannotator/core/inbox-types';
import { takeBackOffered, useTakeBack } from '../takeBack';
import type { HeldScope } from '../components/heldWrite';

export interface ThreadTakeBackHost {
  threadId: string;
  /** The thread's messages: a reply whose answers ride on their questions is not offered. */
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
  const takeBack = useTakeBack({ settle: host.settle, reload: host.reload, fill: (draft, late) => host.fill(draft.body, draft.files ?? [], late), compose: host.compose, changed: host.changed, scope: host.scope, typed: host.typed });
  useEffect(() => takeBack.clear(), [host.threadId]);
  const takeBackOf = (message: InboxMessageWire) =>
    host.allowed && message.author.kind === 'person' && takeBackOffered(message, host.messages.length === 1, host.messages) && !host.lastBlocked(message) ? () => void takeBack.take(message.id, host.nameOf(message)) : null;
  return { takeBack, takeBackOf };
}

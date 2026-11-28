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
  fill: (body: string, files: readonly InboxDraftFile[]) => void;
  compose: (draft: InboxDraft) => void;
  changed: () => Promise<void>;
  scope?: HeldScope;
}

export function useThreadTakeBack(host: ThreadTakeBackHost) {
  const takeBack = useTakeBack({ settle: host.settle, reload: host.reload, fill: (draft) => host.fill(draft.body, draft.files ?? []), compose: host.compose, changed: host.changed, scope: host.scope });
  useEffect(() => takeBack.clear(), [host.threadId]);
  const takeBackOf = (message: InboxMessageWire) =>
    host.allowed && message.author.kind === 'person' && takeBackOffered(message, host.messages.length === 1, host.messages) && !host.lastBlocked(message) ? () => void takeBack.take(message.id, host.nameOf(message)) : null;
  return { takeBack, takeBackOf };
}

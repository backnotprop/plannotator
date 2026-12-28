import { throughDraftChanges, applyDraftReply } from '../apply/draft';
import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import type { InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import { inboxApi, type DraftView } from '../../api';
import { inboxKeys } from '../keys';

export type DraftsModel = Awaited<ReturnType<typeof inboxApi.drafts>>;

const NO_REPLIES: InboxReplyDraftRow[] = [];

/** Per window's client, when the drafts list that it holds now was asked for (absent: never read). */
const repliesAskedAt = new WeakMap<QueryClient, number>();

/** The reads of the drafts list by number: the last to start, and the newest whose answer (or failure) counts. */
const reads = new WeakMap<QueryClient, { started: number; shown: number }>();
const readsOf = (client: QueryClient) => {
  const held = reads.get(client) ?? { started: 0, shown: 0 };
  reads.set(client, held);
  return held;
};

/** Reads overlap: an answer asked for before the one shown never replaces it. */
export async function readDrafts(client: QueryClient): Promise<void> {
  const order = readsOf(client);
  const mine = ++order.started;
  const asked = Date.now();
  let next: DraftsModel;
  try {
    next = await throughDraftChanges(client, inboxApi.drafts, applyDraftReply);
  } catch (cause) {
    if (mine <= order.shown) return;
    throw cause;
  }
  if (mine <= order.shown) return;
  order.shown = mine;
  client.setQueryData<DraftsModel>(inboxKeys.drafts(), next);
  repliesAskedAt.set(client, asked);
}

/** A draft saved, sent or deleted here. The reads out now were asked for before it: the caller reads again. */
export function changeDrafts(client: QueryClient, change: (drafts: DraftView[]) => DraftView[]): void {
  const order = readsOf(client);
  order.shown = order.started;
  client.setQueryData<DraftsModel>(inboxKeys.drafts(), (held) => (held ? { ...held, drafts: change(held.drafts) } : { serverSession: '', drafts: change([]), replies: NO_REPLIES }));
}

/** Message drafts that this window is deleting, or whose message just went: the list may still hold them. */
const leaving = new Set<string>();

/**
 * This draft is on its way out, so no empty message offers it (compose/UnsentDraftLine.tsx). Returns the way back in:
 * call it once the list knows, or when the draft stays after all. A message that went never comes back under its draft's
 * id (one put back in the box gets a new one), so its Send leaves it marked.
 */
export function draftLeaves(id: string): () => void {
  leaving.add(id);
  return () => void leaving.delete(id);
}

export const draftIsLeaving = (id: string): boolean => leaving.has(id);

export function heldReplyDrafts(client: QueryClient): InboxReplyDraftRow[] {
  return client.getQueryData<DraftsModel>(inboxKeys.drafts())?.replies ?? NO_REPLIES;
}

/**
 * Whether this thread's saved reply draft holds words, as the drafts list says. Null: not known, because the list was
 * never read (a model `changeDrafts` built holds no replies) or was asked for before `since` (a save that ended then).
 */
export function replyDraftHasWords(client: QueryClient, threadId: string, since = 0): boolean | null {
  const held = client.getQueryData<DraftsModel>(inboxKeys.drafts());
  const asked = repliesAskedAt.get(client);
  if (!held || asked === undefined) return null;
  if ((held.replies ?? NO_REPLIES).some((row) => row.thread_id === threadId && (row.reply_preview ?? '').trim() !== '')) return true;
  return asked < since ? null : false;
}

export function useDrafts(): { drafts: DraftView[] | null; replies: InboxReplyDraftRow[] } {
  const { data } = useQuery<DraftsModel>({ queryKey: inboxKeys.drafts(), queryFn: skipToken, gcTime: Infinity, notifyOnChangeProps: ['data'] });
  return { drafts: data?.drafts ?? null, replies: data?.replies ?? NO_REPLIES };
}

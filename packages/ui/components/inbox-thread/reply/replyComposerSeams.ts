/**
 * The reply box's controller's two wrappers around what a host hands it (useReplyComposer.tsx): its draft store, so a
 * refused save's own error (the 409 and what it carries) reaches the host, and its uploader, so a refusal the host
 * worded for the person is the line its tile shows. Each forwards to the host as it is at the call (`now()`). A host
 * that gives no store or no uploader gets no wrapper for it: its engine's own is used (with `NO_DRAFTS` and
 * `NO_FILES`, none is ever asked).
 */
import type { DraftFileUploader, ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import { InboxApiError } from './apiError';
import { codeOf } from './codeOf';
import type { ReplyComposerHost } from './replyComposerHost';
import type { MentionRefs } from './types';

/** No host way to name a thread: a pasted id stays words, and nothing is read. */
export const NO_MENTION_REFS: MentionRefs = { known: () => null, resolve: async () => null };

/** A rejection with words for the person (`{ message }` or an Error): as the Inbox's own refusal, which its tile shows. */
function forPerson(cause: unknown): unknown {
  if (cause instanceof DOMException && cause.name === 'AbortError') return cause;
  const message = cause && typeof cause === 'object' ? (cause as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message.trim() !== '' ? new InboxApiError(400, codeOf(cause) ?? 'upload_refused', message) : cause;
}

/** The host's draft store, as it is at each call. Per thread: the last save it refused as `draft_conflict`, as thrown. */
function wrapStore(first: ReplyDraftStore, now: () => ReplyComposerHost, refusals: Map<string, unknown>): ReplyDraftStore {
  const store = () => now().draftStore ?? first;
  return {
    read: (threadId) => store().read(threadId),
    save: (threadId, input, options) =>
      store()
        .save(threadId, input, options)
        .then(
          (answer) => (refusals.delete(threadId), answer),
          (cause) => {
            if (codeOf(cause) === 'draft_conflict') refusals.set(threadId, cause);
            throw cause;
          },
        ),
    discard: (threadId, options) => store().discard(threadId, options),
    notLanded: (threadId) => store().notLanded?.(threadId) ?? null,
  };
}

/** The host's uploader, as it is at each call: a refusal worded for the person is its tile's line. */
function wrapUploader(first: DraftFileUploader, now: () => ReplyComposerHost): DraftFileUploader {
  const uploader = () => now().uploader ?? first;
  return {
    upload: (file, options) =>
      uploader()
        .upload(file, options)
        .catch((cause) => {
          throw forPerson(cause);
        }),
    readText: (uploadId) => uploader().readText(uploadId),
    ...(first.reuse
      ? {
          reuse: (id: string, version: 'current' | 'sent', options: { signal: AbortSignal; sha256?: string }) =>
            uploader()
              .reuse!(id, version, options)
              .catch((cause) => {
                throw forPerson(cause);
              }),
        }
      : {}),
    ...(first.previewUrl ? { previewUrl: (uploadId: string) => uploader().previewUrl?.(uploadId) ?? null } : {}),
  };
}

export function hostSeams(now: () => ReplyComposerHost) {
  const refusals = new Map<string, unknown>();
  const { draftStore, uploader } = now();
  return {
    store: draftStore ? wrapStore(draftStore, now, refusals) : undefined,
    uploader: uploader ? wrapUploader(uploader, now) : undefined,
    refusals,
  };
}

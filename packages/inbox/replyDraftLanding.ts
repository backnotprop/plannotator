/**
 * What joins a thread's reply draft after its box has let it go: a file still uploading, words still being transcribed.
 * They wait for a Send of that thread on its way, and stop at a Discard. One page's (replyDraft.ts `createReplyDraftPage`);
 * `changed`: what waits here may have changed (the restart guard reads it).
 */
import type { InboxUpload } from '@plannotator/core/inbox-types';
import { NO_FILE_OPS, type ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import { clearLateVoiceMiss, createHeldVoice, noteLateVoiceMiss } from './lateVoice';
import { httpReplyDraftStore } from './replyDraftHttp';
import { codeOf, draftFilesOf } from './replyDraftKeys';
import { spaced } from './voiceField';

export function replyDraftLandings(changed: () => void) {
  /** Files that left the box still uploading (Cancel, another thread) and have not landed in their draft yet. */
  let landing = 0;
  /** Per thread: raised by each Discard here. A file still landing from before one joins no draft (it was thrown away). */
  const discards = new Map<string, number>();
  const discardsOf = (threadId: string) => discards.get(threadId) ?? 0;
  /** Dictated words for a linked computer's closed box whose draft is not kept there (machineDrafts.ts): they wait in this page for the box. */
  const { heldVoice, takeHeldVoiceWords } = createHeldVoice(changed);

  /**
   * A file that left the reply box still uploading (the box closed, or the person went to another thread): once
   * its upload is in, it joins that thread's draft, beside whatever words and files the draft holds then (the save
   * names that file alone and keeps the draft's words; read again if the words changed meanwhile). Until then the
   * restart guard asks. An upload that fails or is stopped joins nothing, nor does one whose draft this window
   * discarded meanwhile.
   */
  function landInReplyDraft(threadId: string, upload: Promise<InboxUpload | null>, store: ReplyDraftStore = httpReplyDraftStore): Promise<void> {
    landing += 1;
    changed();
    const discarded = discardsOf(threadId);
    return (async () => {
      const done = await upload.catch(() => null);
      if (!done) return;
      // A Send on its way clears the draft it carries, this file with it: joined after it, unless it went with the Send.
      for (let sends = sendsOut.get(threadId); sends?.size; sends = sendsOut.get(threadId)) await Promise.all(sends);
      if (uploadsGone.has(done.upload_id)) return;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (discardsOf(threadId) !== discarded) return;
        const latest = await store.read(threadId).catch(() => undefined);
        if (latest === undefined || discardsOf(threadId) !== discarded) return;
        if (draftFilesOf(latest).some((file) => file.upload_id === done.upload_id)) return;
        try {
          await store.save(
            threadId,
            {
              body: latest?.body ?? '',
              base: latest?.updated_at ?? null,
              baseBody: latest?.body ?? null,
              files: { add: [{ upload_id: done.upload_id }], remove: [], place: [] },
            },
            { keepalive: false },
          );
          return;
        } catch (cause) {
          // The words changed meanwhile (or the draft went): read it again and add the file to that one.
          if (codeOf(cause) !== 'draft_conflict') return;
        }
      }
    })().finally(() => {
      landing -= 1;
      changed();
    });
  }

  /** Per thread: the Sends on their way. A draft read meanwhile may hold words the Send is carrying. */
  const sendsOut = new Map<string, Set<Promise<void>>>();

  /**
   * Per thread: the files its Sends on their way carry, by tile and by upload. They belong to the sent message until
   * that Send ends, whatever is drawn meanwhile: the thread's read can bring the message before the Send is answered.
   */
  const filesOut = new Map<string, Set<ReadonlySet<string>>>();
  const replyFileOut = (threadId: string, file: { key: string; upload: InboxUpload | null }): boolean =>
    [...(filesOut.get(threadId) ?? [])].some((files) => files.has(file.key) || (!!file.upload && files.has(file.upload.upload_id)));

  /** Files a reply still has to upload after its box let them go: a page closing now would lose them, so it asks. */
  function replyWaitsForFiles(done: Promise<unknown>): void {
    landing += 1;
    changed();
    const ended = () => {
      landing -= 1;
      changed();
    };
    void done.then(ended, ended);
  }

  /** The uploads that went with a Send of this page: never put in a draft again (each file attached gets its own id). */
  const uploadsGone = new Set<string>();
  const uploadsWent = (ids: readonly string[]) => ids.forEach((id) => uploadsGone.add(id));

  /** A Send of this thread starts: words and files landing in its draft wait for it. Returns what ends the wait. */
  function replySendStarts(threadId: string, files: ReadonlySet<string> = new Set()): () => void {
    const out = filesOut.get(threadId) ?? new Set();
    filesOut.set(threadId, out);
    out.add(files);
    const sends = sendsOut.get(threadId) ?? new Set<Promise<void>>();
    sendsOut.set(threadId, sends);
    let end = () => {};
    const send = new Promise<void>((done) => (end = done));
    sends.add(send);
    return () => {
      sends.delete(send);
      out.delete(files);
      end();
    };
  }

  /** This window discarded the thread's draft: a file or words already landing there stop. */
  function replyDraftDiscarded(threadId: string): void {
    discards.set(threadId, discardsOf(threadId) + 1);
    takeHeldVoiceWords(threadId);
  }

  /**
   * Dictated words whose box is not open (the person closed it or moved on while they were being transcribed): they join
   * the end of that thread's draft as the Inbox holds it then, as `landInReplyDraft` does a file, never the box of the
   * thread now open. They wait for a Send of that thread on its way, so they are never added to the words it carries. A
   * discard after this starts stops it (one before it threw away other words, not these). Words that could not be saved
   * stay for the thread to offer again (lateVoice.ts).
   *
   * `typed`: words typed elsewhere in the thread (typedBack.ts): a paragraph of their own, once, and not saved they wait
   * in this page for the box.
   */
  function landWordsInReplyDraft(threadId: string, words: string, store: ReplyDraftStore = httpReplyDraftStore, canPersist: (threadId: string) => boolean = () => true, landed?: () => void, typed = false): Promise<void> {
    if (!canPersist(threadId)) {
      heldVoice.set(threadId, [...(heldVoice.get(threadId) ?? []), { words, landed }]);
      changed();
      return Promise.resolve();
    }
    landing += 1;
    changed();
    const discarded = discardsOf(threadId);
    const retry = () => {
      clearLateVoiceMiss(threadId);
      void landWordsInReplyDraft(threadId, words, store, canPersist, landed);
    };
    return (async () => {
      for (let sends = sendsOut.get(threadId); sends?.size; sends = sendsOut.get(threadId)) await Promise.all(sends);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (discardsOf(threadId) !== discarded) return landed?.();
        const latest = await store.read(threadId).catch(() => undefined);
        if (discardsOf(threadId) !== discarded) return landed?.();
        if (latest === undefined) break;
        const body = latest?.body ?? '';
        if (typed && `\n\n${body.trim()}\n\n`.includes(`\n\n${words}\n\n`)) return landed?.();
        try {
          await store.save(
            threadId,
            { body: typed ? [body.trimEnd(), words].filter(Boolean).join('\n\n') : `${body}${spaced(body.at(-1), undefined, words)}`, base: latest?.updated_at ?? null, baseBody: latest?.body ?? null, files: NO_FILE_OPS },
            { keepalive: false },
          );
          landed?.();
          return;
        } catch (cause) {
          if (codeOf(cause) !== 'draft_conflict') break;
        }
      }
      if (typed) heldVoice.set(threadId, [...(heldVoice.get(threadId) ?? []), { words, landed }]);
      else noteLateVoiceMiss(threadId, retry, landed);
    })().finally(() => {
      landing -= 1;
      changed();
    });
  }

  return {
    discardsOf, takeHeldVoiceWords, landInReplyDraft, landWordsInReplyDraft, replySendStarts, replyFileOut, replyWaitsForFiles, replyDraftDiscarded, uploadsWent, uploadsGone,
    /** Something has not landed yet. */
    waiting: () => landing > 0 || heldVoice.size > 0,
    clear: () => [discards, heldVoice, sendsOut, filesOut, uploadsGone].forEach((kept) => kept.clear()),
  };
}

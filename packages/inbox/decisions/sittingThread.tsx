/**
 * Decision mode's thread: the sitting's thread as the thread pane holds it (the query cache), read once if it is not
 * held, so each card draws its message with the thread's own card. And the prototype window a card's "Try prototype"
 * opens over the dialog: the thread's `PrototypeWindow`, its pick going to the same draft.
 */
import { isAgentAuthor } from '@plannotator/core/inbox-types';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { inboxStillAnswerable } from '@plannotator/core/inbox-questions';
import { useInboxQueryClient } from '../data/client';
import { isThreadStale, putThread, readThread, threadReadsOut, useCurrentThread } from '../data/queries/thread';
import { useThreadAttachments } from '../data/queries/files';
import type { HeldThread } from '../data/apply/record';
import { PrototypeWindow } from '../components/prototypeWindowLazy';
import { openingOption, type PrototypeOption } from '../components/prototypeOptions';
import { pressedPages, pressedQuestion, type PrototypePress } from '../prototypes';
import { choiceLetters } from '../optionSets';
import { chooseOption } from '../thread/pictureChoices';
import { onThreadStale, readWithRetries } from './readRetry';

/** How long one read of a thread not held may take. */
const READ_MS = 15_000;
/** A read that fails or runs out goes again this many times, a little later each time, before the card says so. */
export const SITTING_READ_TRIES = 3;
const RETRY_MS = 1_500;

export interface SittingThread {
  held: HeldThread | null;
  /** Every try failed: the card says the question could not be read, with Try again. */
  failed: boolean;
  retry: () => void;
}

export function useSittingThread(threadId: string | null): SittingThread {
  const client = useInboxQueryClient();
  const held = useCurrentThread(threadId);
  const missing = threadId !== null && held === null;
  const [failed, setFailed] = useState(false);
  /** Bumped by Try again, and by the copy shown going stale: the tries start over. */
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!threadId) return;
    return onThreadStale(client, threadId, () => setRound((n) => n + 1));
  }, [threadId, client]);
  useEffect(() => {
    if (!threadId || (!missing && !isThreadStale(client, threadId))) return;
    setFailed(false);
    // A copy already stale says nothing when it goes stale again (the connection back), so the reads go on until one lands.
    const again = () => (!missing && !isThreadStale(client, threadId) ? 'stop' : threadReadsOut(threadId) ? 'wait' : 'read');
    return readWithRetries(() => readThread(threadId, READ_MS), { onRead: (model) => putThread(client, threadId, model), onFailed: () => setFailed(true) }, { tries: SITTING_READ_TRIES, waitMs: RETRY_MS, again });
  }, [missing, threadId, client, round]);
  const retry = useCallback(() => setRound((n) => n + 1), []);
  return { held, failed: failed && missing, retry };
}

/** The question's prototypes in the thread's full window, over the dialog; a Pick there answers the card's draft. */
export function DecisionPrototype({
  proto,
  held,
  answers,
  onPick,
  onClose,
}: {
  proto: PrototypePress;
  held: HeldThread | null;
  /** The question's answer now (its draft, or one on its way). */
  answers: QuestionAnswer | null;
  onPick: (answer: QuestionAnswer) => void;
  onClose: () => void;
}) {
  const thread = held?.thread ?? null;
  const { model: files, patch } = useThreadAttachments(thread?.thread_id ?? '', null, 0);
  const allFiles = useMemo(() => [...(files?.attachments ?? []), ...(files?.inline_images ?? [])], [files]);
  const message = thread?.messages.find((m) => m.id === proto.messageId);
  const q = message && pressedQuestion(message.questions, proto);
  const drawn = thread && message && pressedPages(q, proto, message, thread.project.root);
  if (!thread || !message || !drawn) return null;
  const { shown, pages, shared } = drawn;
  const letters = choiceLetters(shown.choices.map((c) => c.label));
  const options: PrototypeOption[] = shown.choices.map((c, i) => ({ label: c.label, ...letters[i]!, recommended: 'recommended' in c && c.recommended === true, page: pages[i] ?? null, pickable: q?.choices.some((x) => x.label === c.label) }));
  if (!options.some((o) => o.page)) return null;
  const locked = !q || !isAgentAuthor(message.author) || !inboxStillAnswerable(q);
  return (
    <PrototypeWindow
      key={`${message.id}/${proto.key}`}
      threadId={thread.thread_id}
      options={options}
      start={openingOption(options)}
      shared={shared}
      picked={answers?.selected ?? []}
      readOnly={locked}
      records={files?.annotations ?? []}
      attachments={allFiles}
      onSaved={(record) => patch((list) => [...list.filter((r) => r.id !== record.id), record])}
      onPick={(label) => {
        const next = q && chooseOption(message, q, answers ?? undefined, label);
        if (next) onPick(next);
      }}
      onClose={onClose}
    />
  );
}

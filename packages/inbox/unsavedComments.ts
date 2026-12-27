/**
 * Comments between their press and the thread's record of them. A picture's, and those on a message's words: saving,
 * held for the linked computer or not saved. The file viewer's: not saved, or held and taken along by the file's
 * verdict. No box holds their words any more, so they are kept here whatever is open (heldComments.ts, under the
 * thread: a reload in this tab keeps them), and every place that shows the thread's comments shows them among the saved
 * ones (`useThreadComments`). Each keeps one annotation id for its life: the store there keeps one comment per id, so
 * trying again after a save that did land changes nothing. An edit or a removal made meanwhile goes once the save has
 * ended.
 * One not saved holds back only the Send it belongs to (`saveFirst`), where the person sees it and can remove it.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { AnnotationType, type Annotation, type ImageAttachment } from '@plannotator/ui/types';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { pageSessionKnown } from './data/pageSessionWait';
import { SERVER_SESSION_MISMATCH_CODE } from '@plannotator/core/server-session';
import { idsIn, inboxApi, InboxApiError, InboxHeldError, type OutboxView } from './api';
import type { CommentWrite } from './commentSaves';
import { cutText } from '@plannotator/core/inbox-questions';
import { annotationOf, recordQuote } from './attachments';
import { dropShownRecord, saveShownRecord, shownThreadFiles, threadFilesStale } from './data/queries/files';
import { farMachine } from './decisions/farThread';
import { fileDraftKey } from './fileCommentDrafts';
import { heldCommentFiles, heldComments, heldCommentsVersion, keepHeldComment, onHeldCommentsChange, settleHeldComment, type CommentWay, type HeldComment } from './heldComments';
import { newKey } from './heldRowComment';
import { hasMachineMark, machineOf, rememberMachine } from './inboxUrl';
import { outboxLine, outboxPending, outboxReadAskedAt } from './machines';
import { useWindowOutbox, windowOutbox } from './windowOutbox';

type Unsaved = HeldComment & { way: CommentWay };
export type CommentPlace = Pick<CommentWay, 'thread' | 'attachment' | 'version' | 'path' | 'message' | 'messageAt'>;
/** A thread's comment as it is shown: one the thread's computer has, or one on its way there (`unsaved`). */
export type ShownComment = InboxAnnotationRecord & {
  unsaved?: CommentWay['state'];
  /** Not saved: what its computer said against it. Nothing when it did not answer. */
  why?: string;
  closed?: boolean;
  changed?: boolean;
};

export const NOT_SAVED = 'The comment was not saved.';
const REMOVE_AGAIN_MS = 5_000;
export const ALREADY_SENT = 'This comment was already sent.';
const CHANGED_SINCE = 'This comment was changed since.';

const nameOf = (thread: string) => `thread:${thread}`;
/** The writes this window waits on: one kept as `saving` without its write here was cut off by a reload. */
const flying = new Set<string>();
const heldAt = new Map<string, number>();
/** Pictures a comment still has to bring (a film's frames), until its save has them: they stay for another try. */
const framesOf = new Map<string, () => Promise<ImageAttachment[]>>();
const removals = new Map<string, ((gone: boolean) => void)[]>();

/** The file viewer's saves on their way, by comment: a later press of one takes the place of the one before. */
const watched = new Map<string, object>();
const onWay = (one: HeldComment) => flying.has(one.key) || watched.has(one.key);

const unsavedIn = (thread: string): Unsaved[] =>
  heldComments(nameOf(thread)).flatMap((one) => (one.way && !(one.way.viewer && watched.has(one.key)) ? [{ ...one, way: one.way.state === 'saving' && !onWay(one) ? { ...one.way, state: 'failed' as const } : one.way }] : []));
const find = (id: string): Unsaved | undefined => {
  for (const name of heldCommentFiles()) if (name.startsWith('thread:')) for (const one of unsavedIn(name.slice(7))) if (one.key === id) return one;
  return undefined;
};
const keep = (one: Unsaved, way: Partial<CommentWay>, annotation: Annotation = one.annotation): Unsaved => {
  const next = { ...one, annotation, row: { ...one.row, text: annotation.text ?? '' }, way: { ...one.way, ...way } };
  keepHeldComment(nameOf(one.way.thread), next);
  return next;
};
const forget = (one: Unsaved, gone = true) => {
  heldAt.delete(one.key);
  framesOf.delete(one.key);
  settleHeldComment(nameOf(one.way.thread), one.key, false);
  answer(one.key, gone);
};
const answer = (id: string, gone: boolean) => {
  for (const tell of removals.get(id) ?? []) tell(gone);
  removals.delete(id);
};
/** Of a refusal, as it was thrown or as the outbox keeps it. */
const isClosed = (cause: unknown) => (cause as { code?: unknown } | null | undefined)?.code === 'annotation_closed';
const isChanged = (cause: unknown) => (cause as { code?: unknown } | null | undefined)?.code === 'annotation_changed';
/** Nothing said about the comment itself: no answer, a failing server, or one restarted under the page (it refuses every write until the page follows). */
const unanswered = (cause: unknown) => !(cause instanceof InboxApiError) || cause.status === 0 || cause.status >= 500 || cause.code === SERVER_SESSION_MISMATCH_CODE;
const whyOf = (cause: unknown): string | undefined =>
  cause instanceof InboxApiError && (!unanswered(cause) || cause.code === SERVER_SESSION_MISMATCH_CODE || cause.code === 'upload_no_space') ? cause.message : undefined;

/** No answer at all: whether the comment landed is not known. */
const cutOff = (cause: unknown, sending: string | undefined): Pick<CommentWay, 'cut' | 'sending'> =>
  !(cause instanceof InboxApiError) || cause.status === 0 ? { cut: true, sending } : { cut: undefined, sending: undefined };

/**
 * The page that sent these is gone and nothing says they arrived: each goes again by itself, once, under
 * its comment's id and its write's key, so one that did land is not made twice, and never over a comment changed since.
 */
export async function sendCutOff(thread: string): Promise<void> {
  const cut = unsavedIn(thread).filter(({ key, way }) => way.state === 'failed' && (way.cut || wasSaving(thread, key)) && !way.gone && !way.closed && !way.changed && !way.frames);
  if (cut.length === 0) return;
  for (const one of cut) {
    flying.add(one.key);
    rememberMachine([thread, one.way.message, one.way.attachment, one.key], one.way.machine);
    keep(one, { state: 'saving' });
  }
  await pageSessionKnown();
  for (const { key } of cut) {
    const since = await changedSince(find(key));
    flying.delete(key);
    const one = find(key);
    if (!one) continue;
    if (one.way.gone) void takeOff(one);
    else if (since === 'unknown' && one.way.edited) keep(one, { state: 'failed', cut: true });
    else if (since === 'yes') changedThere(one);
    else void send(one, true);
  }
}

/** A computer that takes `was` compares in the write itself; for an older one, this window looks first. */
const comparesThere = (thread: string) => hasMachineMark(machineOf(thread), 'comment-was');
async function changedSince(one: Unsaved | undefined): Promise<'yes' | 'no' | 'unknown'> {
  if (!one || comparesThere(one.way.thread)) return 'no';
  const there = await inboxApi.attachments(one.way.thread).then((read) => read.annotations ?? [], () => null);
  if (!there) return 'unknown';
  const has = there.find((record) => record.id === one.key);
  return (has?.updated_at ?? null) === (one.way.was ?? null) || (has && sameComment(annotationOf(has), one.annotation)) ? 'no' : 'yes';
}

/** Changed elsewhere since: what is there stands. Words the person changed here stay, not saved, for them to decide. */
function changedThere(one: Unsaved): void {
  if (one.way.gone || !one.way.edited) forget(one, false);
  else keep(one, { state: 'failed', again: false, write: undefined, sending: undefined, cut: undefined, changed: true, why: CHANGED_SINCE });
  threadFilesStale.emit();
}
const wasSaving = (thread: string, id: string) => heldComments(nameOf(thread)).some((one) => one.key === id && one.way?.state === 'saving');

/** What the person did while the write that just ended was on its way. True when there was something. */
function carryOn(one: Unsaved): boolean {
  if (one.way.gone) void takeOff(one);
  else if (one.way.again) void send(one);
  else return false;
  return true;
}

/** Sent or removed elsewhere under its id: done, unless its words changed since. */
function closedBefore(one: Unsaved): void {
  if (one.way.edited) return void keep(one, { state: 'failed', again: false, write: undefined, closed: true, why: undefined });
  forget(one);
  threadFilesStale.emit();
}

/** Answers why it is not saved (or held), or null. `itself`: nobody pressed for it now. */
async function send(one: Unsaved, itself = false): Promise<unknown> {
  const id = one.key;
  const sending = one.way.sending ?? newKey();
  const { annotation: words } = keep(one, { state: 'saving', again: false, why: undefined, closed: undefined, write: undefined, viewer: undefined, cut: undefined, changed: undefined, sending, frames: framesOf.has(id) });
  let annotation = words;
  const { attachment, version, message, messageAt, thread } = one.way;
  rememberMachine([id, message], machineOf(thread));
  flying.add(id);
  const frames = framesOf.get(id);
  if (frames) {
    const images = await frames().catch(() => null);
    const now = find(id);
    if (images) framesOf.delete(id);
    if (!now || now.way.gone) {
      flying.delete(id);
      if (now) void takeOff(now);
      return null;
    }
    annotation = images?.length ? { ...now.annotation, images: [...images, ...(now.annotation.images ?? [])] } : now.annotation;
    keep(now, { again: false, frames: false }, annotation);
  }
  let cause: unknown = null;
  let record: InboxAnnotationRecord | null = null;
  const over = itself && comparesThere(thread) ? { was: one.way.was ?? null } : {};
  try {
    const saved = messageAt ? inboxApi.saveMessageAnnotation(message, annotation, true, over) : inboxApi.saveAnnotation(attachment, version, annotation, { key: sending, message, kept: true, over });
    record = (await saved).annotation;
  } catch (failure) {
    cause = failure;
  }
  const now = find(id);
  flying.delete(id);
  if (record) saveShownRecord(record);
  if (!now) return null;
  if (record) {
    if (!carryOn({ ...now, way: { ...now.way, was: record.updated_at } })) forget(now);
  } else if (cause instanceof InboxHeldError) {
    heldAt.set(id, performance.now());
    const waits = keep(now, { state: 'held', write: cause.outbox.key, sending: undefined });
    if (!carryOn(waits)) return cause;
  } else if (now.way.gone) void takeOff(now);
  else if (isClosed(cause)) closedBefore(now);
  else if (isChanged(cause)) changedThere(now);
  else {
    keep(now, { state: 'failed', again: false, why: whyOf(cause), ...cutOff(cause, now.way.sending) });
    return cause;
  }
  return null;
}

/** The removals that got no answer. Their comments stay off the screen and out of every Send meanwhile. */
function removeAgain(thread: string): void {
  for (const one of unsavedIn(thread)) if (one.way.gone && one.way.state === 'failed') void takeOff(one, true);
}

const removing = new Map<string, ReturnType<typeof setTimeout>>();
function removeLater(thread: string): void {
  if (removing.has(thread)) return;
  removing.set(thread, setTimeout(() => {
    removing.delete(thread);
    removeAgain(thread);
  }, REMOVE_AGAIN_MS));
}

async function takeOff(one: Unsaved, itself = false): Promise<void> {
  const { key: id } = keep(one, { state: 'saving', gone: true, again: false });
  flying.add(id);
  let gone = true;
  try {
    const since = itself ? await changedSince(one) : 'no';
    if (since === 'unknown') throw null;
    if (since === 'yes') {
      flying.delete(id);
      return changedThere(one);
    }
    await inboxApi.removeAnnotation(id, true, itself && comparesThere(one.way.thread) ? { was: one.way.was ?? null, annotation: one.annotation } : undefined);
  } catch (cause) {
    if (isChanged(cause)) {
      flying.delete(id);
      return changedThere(one);
    }
    if (cause instanceof InboxHeldError) {
      flying.delete(id);
      heldAt.set(id, performance.now());
      keep(one, { state: 'held', gone: true, write: cause.outbox.key });
      answer(id, true);
      return;
    }
    if (unanswered(cause)) {
      flying.delete(id);
      keep(one, { state: 'failed', gone: true, again: false });
      answer(id, true);
      removeLater(one.way.thread);
      return;
    }
    gone = isClosed(cause) || (cause instanceof InboxApiError && cause.code === 'annotation_not_found');
  }
  flying.delete(id);
  if (gone) dropShownRecord(one.way.thread, id);
  forget(one, gone);
}

/** Save a comment no box holds. It is shown from now on, and tells how it goes by itself. `was`: the save it changes. `frames`: pictures it waits for before it goes. */
export function saveComment(place: CommentPlace, annotation: Annotation, was: string | null = null, frames?: () => Promise<ImageAttachment[]>): Promise<unknown> {
  if (frames) framesOf.set(annotation.id, frames);
  return send({ annotation, key: annotation.id, row: { text: annotation.text ?? '', markup: null, files: [] }, at: Date.now(), boxed: false, way: { ...place, state: 'saving', edited: was !== null, was, machine: machineOf(place.thread) } });
}

export interface RefusedComment {
  cause: InboxApiError;
  kept: ShownComment | null;
}

/**
 * Save a comment on a message's words, as `saveComment`. Answers why its computer refused it, or that it is held for
 * it, or null. `kept`: the comment as it is shown from now on; null: a refused deletion has no words to keep.
 */
export async function saveMessageComment(thread: string, message: { id: string; created_at: string }, annotation: Annotation, was: string | null = null): Promise<RefusedComment | null> {
  const cause = await saveComment({ thread, message: message.id, messageAt: message.created_at, attachment: '', path: message.id, version: 'current' }, annotation, was);
  if (!(cause instanceof InboxApiError) || cause.status >= 500) return null;
  const one = find(annotation.id);
  if (!one) return null;
  if (cause instanceof InboxHeldError || unanswered(cause) || annotation.type !== AnnotationType.DELETION) return { cause, kept: shownAs(one, undefined) };
  forget(one);
  return { cause, kept: null };
}

/** Edit a saved comment on a message's words or a file. */
export function saveEdit(record: InboxAnnotationRecord, text: string): void {
  const { thread_id: thread, message_id, message, attachment_id: attachment, version, path, updated_at } = record;
  void saveComment({ thread, attachment, version, path, message: message_id, messageAt: message?.at }, { ...annotationOf(record), text }, updated_at);
}

const follow = (annotation: Annotation, way: CommentWay): void =>
  keepHeldComment(nameOf(way.thread), { annotation, key: annotation.id, row: { text: annotation.text ?? '', markup: null, files: [] }, at: Date.now(), boxed: false, way: { ...way, machine: machineOf(way.thread) } });

/**
 * The file viewer sends a comment whose box is closed: until its save ends (`ended`) its words are kept here, so a page
 * that goes meanwhile loses none. `place` null: no thread to keep it under.
 */
export function keepWhileSaving(place: CommentPlace | null, annotation: Annotation, was: string | null, sending = newKey()): { key: string; ended: () => void } {
  if (!place) return { key: sending, ended: () => {} };
  const { id } = annotation;
  const save = {};
  watched.set(id, save);
  follow(annotation, { ...place, state: 'saving', viewer: true, edited: was !== null, was, sending });
  return {
    key: sending,
    ended: () => {
      if (watched.get(id) !== save) return;
      watched.delete(id);
      settleHeldComment(nameOf(place.thread), id, false);
    },
  };
}

/**
 * Keep a comment whose save, made by the file viewer, failed. `was`: the save it changes. `sending`: its write's key,
 * only while nobody said how that write ended: the outbox answers a key it settled with the same answer for ever.
 */
export function keepNotSaved(place: CommentPlace, annotation: Annotation, cause: unknown, was: string | null = null, sending?: string): ShownComment {
  const file = fileDraftKey(place.attachment, place.version);
  const before = heldComments(file).filter((one) => one.annotation.id === annotation.id);
  const changed = was !== null || before.some((one) => one.row.text.trim() !== (annotation.text ?? '').trim());
  const closed = changed && isClosed(cause);
  for (const one of before) settleHeldComment(file, one.key, false);
  follow(annotation, { ...place, state: 'failed', edited: changed, was, closed, why: closed ? undefined : whyOf(cause), ...(sending ? cutOff(cause, sending) : {}) });
  return shownAs(find(annotation.id)!, undefined);
}

const boxedIn = (place: CommentPlace) => heldComments(fileDraftKey(place.attachment, place.version)).filter((one) => !one.way);
/** The file's comments held for its linked computer whose boxes still show them. */
export const boxedOf = (place: CommentPlace): ShownComment[] => boxedIn(place).map((one) => shownAs({ ...one, way: { ...place, state: 'held' } }, undefined));
/** A verdict takes them along: they are kept here from now on, and their boxes empty. */
export function takeFromBoxes(place: CommentPlace): void {
  for (const one of boxedIn(place)) {
    rememberMachine([one.annotation.id], machineOf(place.thread));
    heldAt.set(one.annotation.id, one.at - performance.timeOrigin);
    follow(one.annotation, { ...place, state: 'held', write: one.key, edited: one.row.on?.startsWith('edit:') });
    settleHeldComment(fileDraftKey(place.attachment, place.version), one.key, true);
  }
  // One refused there already is not saved, and stops the verdict.
  const outbox = windowOutbox();
  if (outbox) settleHeld(place.thread, outbox);
}

/** A place's own red line for a comment not saved: it goes once that comment is saved or removed, and is back if the comment is refused again. */
export function useNotSavedLine(records: readonly ShownComment[], setLine: Dispatch<SetStateAction<string | null>>): (kept: ShownComment) => void {
  const said = useRef<{ id: string; words: string } | null>(null);
  const failed = records.find((record) => record.unsaved === 'failed' && record.id === said.current?.id);
  const words = failed ? notSavedWithWhy(failed) : null;
  useEffect(() => {
    if (said.current === null) return;
    const before = said.current.words;
    if (words !== null) said.current.words = words;
    setLine((line) => (line === null || line === before ? words : line));
  }, [words, setLine]);
  return (kept) => {
    said.current = { id: kept.id, words: notSavedWithWhy(kept) };
    setLine(said.current.words);
  };
}

/** What `saveMessageComment` answers, on the place's line: held as `say` has it, a refusal until its comment is saved or removed. */
export function useUnsavedLine(records: readonly ShownComment[], setLine: Dispatch<SetStateAction<string | null>>) {
  const sayNotSaved = useNotSavedLine(records, setLine);
  return ({ cause, kept }: RefusedComment, say: (cause: unknown, fallback: string) => unknown): void => {
    if (kept && !(cause instanceof InboxHeldError)) sayNotSaved(kept);
    else say(cause, NOT_SAVED);
  };
}

/** Edit a comment that is on its way or not saved. False when it is neither. */
export function editUnsaved(id: string, updates: Partial<Annotation>): boolean {
  const one = find(id);
  if (!one) return false;
  const next = { ...one.annotation, ...updates };
  if (one.way.state === 'saving') keep(one, { again: true, edited: true, sending: undefined }, next);
  else void send({ ...one, annotation: next, way: { ...one.way, edited: true, sending: undefined } });
  return true;
}

/** Remove one: null when it is neither on its way nor unsaved, else whether it is gone, once that is known. */
export function removeUnsaved(id: string): Promise<boolean> | null {
  const one = find(id);
  if (!one) return null;
  const told = new Promise<boolean>((tell) => removals.set(id, [...(removals.get(id) ?? []), tell]));
  if (one.way.state === 'saving') keep(one, { gone: true, again: false });
  else void takeOff(one);
  return told;
}

export function saveAgain(id: string): void {
  const one = find(id);
  if (one?.way.state === 'failed') void send(one);
}

/** One already sent under its id, its words changed since: a new comment with these words in the same spot. */
export function saveAsNew(id: string): void {
  const one = find(id);
  if (!one?.way.closed) return;
  forget(one);
  threadFilesStale.emit();
  const { thread, attachment, version, path, message, messageAt } = one.way;
  void saveComment({ thread, attachment, version, path, message, messageAt }, { ...one.annotation, id: newKey() });
}

/** The thread's comments that are on their way or not saved, as they are shown. */
export const unsavedOf = (thread: string): ShownComment[] =>
  unsavedIn(thread).filter((one) => !one.way.gone).map((one) => shownAs(one, shownThreadFiles(thread)?.annotations.find((record) => record.id === one.key)));

/**
 * A Send or a verdict is pressed. `goes`: which of the thread's comments belong to it. Those not saved are tried again,
 * those still saving waited for; the answer is the first that is still not saved (the Send stops), or null. Any other
 * comment of the thread waits there, as a saved one does.
 */
export async function saveFirst(thread: string, goes: (records: readonly ShownComment[]) => readonly ShownComment[]): Promise<ShownComment | null> {
  for (const record of goes(unsavedOf(thread))) if (record.unsaved === 'failed' && !record.closed && !record.changed) saveAgain(record.id);
  while (goes(unsavedOf(thread)).some((record) => record.unsaved === 'saving')) {
    await new Promise<void>((done) => {
      const stop = onHeldCommentsChange(() => {
        stop();
        done();
      });
    });
  }
  return goes(unsavedOf(thread)).find((record) => record.unsaved === 'failed') ?? null;
}

/** Of `records`, those the person has not removed here: a removal still on its way, or tried again, counts. */
export const notRemoved = <R extends { id: string }>(records: readonly R[]): R[] => records.filter((record) => !find(record.id)?.way.gone);

/** How many of the thread's comments its computer still has though the person removed them here. */
export async function removedStillThere(thread: string): Promise<number> {
  if (!unsavedIn(thread).some((one) => one.way.gone)) return 0;
  const there = (await inboxApi.attachments(thread).catch(() => null))?.annotations ?? [];
  return there.length - notRemoved(there).length;
}

/** Which comment is not saved, by the words it is on. For a line that only stands there: where it failed says why. */
export function notSavedLine(record: ShownComment): string {
  if (record.closed) return ALREADY_SENT;
  const on = cutText(recordQuote(record).replace(/\s+/g, ' ').trim(), 60);
  return on ? `The comment on “${on}” was not saved.` : NOT_SAVED;
}
/** With why: for the save that just failed, and the Send or verdict it stops. */
export const notSavedWithWhy = (record: ShownComment): string => [notSavedLine(record), record.why].filter(Boolean).join(' ');

/**
 * The writes a Send judges by itself. A save this file made (`kept`), or one it made again after, is judged by
 * `saveFirst`; its removal only while the comment is still there and is not being removed again.
 */
export const ownWrites = (writes: readonly CommentWrite[], thread: string): CommentWrite[] =>
  writes.filter((write, i) => {
    if (write.kind !== 'failed' || write.id === null) return true;
    if (write.kept) return write.remove && !find(write.id)?.way.gone && !!shownThreadFiles(thread)?.annotations.some((record) => record.id === write.id);
    return !writes.slice(i + 1).some((next) => next.kind === 'failed' && next.kept && next.id === write.id);
  });

function settleHeld(thread: string, entries: ReadonlyMap<string, OutboxView>): void {
  const asked = outboxReadAskedAt(entries) ?? -Infinity;
  for (const one of unsavedIn(thread)) {
    if (one.way.state !== 'held') continue;
    const entry = one.way.write ? entries.get(one.way.write) : undefined;
    if (entry ? outboxPending(entry) : asked <= (heldAt.get(one.key) ?? 0)) continue;
    const landed = !entry || entry.state === 'delivered';
    if (one.way.gone) {
      if (landed) dropShownRecord(thread, one.key);
      forget(one, landed);
    } else if (!landed && isClosed(entry?.answer)) {
      closedBefore(one);
    } else if (!landed && isChanged(entry?.answer)) {
      changedThere(one);
    } else if (!landed) {
      keep(one, { state: 'failed', write: undefined, sending: undefined, why: outboxLine(entry, farMachine(machineOf(thread) ?? ''))?.text });
    } else {
      if (entry) rememberMachine(idsIn(entry.answer), entry.machine);
      const record = (entry?.answer as { annotation?: InboxAnnotationRecord } | undefined)?.annotation;
      if (record) saveShownRecord(record);
      forget(one);
      if (!record) threadFilesStale.emit();
    }
  }
}

const sameComment = (a: Annotation, b: Annotation) => (a.text ?? '') === (b.text ?? '') && JSON.stringify(a.imageRegion ?? null) === JSON.stringify(b.imageRegion ?? null);

export function withUnsaved(thread: string, saved: readonly InboxAnnotationRecord[]): ShownComment[] {
  const waiting = unsavedIn(thread);
  if (waiting.length === 0) return saved as ShownComment[];
  const ids = new Set(waiting.map((one) => one.key));
  return [...saved.filter((record) => !ids.has(record.id)), ...waiting.filter((one) => !one.way.gone).map((one) => shownAs(one, saved.find((record) => record.id === one.key)))];
}

/** `saved`: the comments the thread's computer has. With them, those on their way there or not saved. */
export function useThreadComments(thread: string, saved: readonly InboxAnnotationRecord[]): ShownComment[] {
  const version = useSyncExternalStore(onHeldCommentsChange, heldCommentsVersion, heldCommentsVersion);
  const outbox = useWindowOutbox();
  useEffect(() => {
    if (outbox) settleHeld(thread, outbox);
  }, [thread, outbox, version]);
  // One whose save got no answer had landed: the thread's own read has it.
  useEffect(() => {
    for (const one of unsavedIn(thread)) {
      if (one.way.state === 'failed' && !one.way.gone && saved.some((record) => record.id === one.key && sameComment(annotationOf(record), one.annotation))) forget(one);
    }
  }, [thread, saved, version]);
  useEffect(() => removeAgain(thread), [thread, saved]);
  return useMemo(() => withUnsaved(thread, saved), [thread, saved, version]); // eslint-disable-line react-hooks/exhaustive-deps
}

function shownAs({ annotation, at, way }: Unsaved, was: InboxAnnotationRecord | undefined): ShownComment {
  const made = new Date(at).toISOString();
  return {
    ...(was ?? { id: annotation.id, project_id: '', thread_id: way.thread, message_id: way.message, attachment_id: way.attachment, path: way.path, version: way.version, created_at: made, updated_at: made, removed_at: null, sent_reply_id: null }),
    annotation: annotation as unknown as InboxAnnotationRecord['annotation'],
    ...(way.messageAt ? { message: { at: way.messageAt } } : {}),
    unsaved: way.state,
    ...(way.why ? { why: way.why } : {}),
    ...(way.closed ? { closed: true } : {}),
    ...(way.changed ? { changed: true } : {}),
  } as ShownComment;
}

/** What a comment held for its linked computer says: "Will be saved when Laptop is back". */
export function waitingWords(record: Pick<ShownComment, 'thread_id'>): string {
  const home = machineOf(record.thread_id);
  const machine = home ? farMachine(home) : null;
  const name = machine?.name ?? 'the other machine';
  if (!machine || machine.state === 'online' || machine.state === 'connecting') return `Saving to ${name}…`;
  return `Will be saved when ${name} is ${machine.state === 'needs_update' ? 'updated' : 'back'}`;
}

/** Those a reply can name: the thread's computer has them. */
export const savedOnly = (records: readonly ShownComment[]): InboxAnnotationRecord[] => records.filter((record) => !record.unsaved);

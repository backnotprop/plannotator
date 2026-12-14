/**
 * Pictures uploading into question cards' answers (questionFiles.tsx), kept here rather than in the card, so they
 * outlive it. A card's uploads go through `trackedUploader`; each stays listed until it is in its answer or failed.
 *
 * - A Send waits for them: the thread's and decision mode's refuse with the reply box's "Wait for the files to finish
 *   uploading." while one of that thread's runs (`questionUploading`).
 * - A card that closes mid-upload (the next card, another thread) lets them go on (`letGo`). The card shown for that
 *   question again draws them with × (`useHandedOn`), and each one lands in its answer: through that card, or, with
 *   none shown, through a pick save of its own over the answer the Inbox holds (the thread's conflict rule). One that
 *   fails is said with the reply box's words.
 */
import { createContext, useSyncExternalStore } from 'react';
import type { DraftFileUploader } from '@plannotator/core/inbox-reply-draft';
import type { InboxUpload } from '@plannotator/core/inbox-types';
import { capQuestionPrompt, type QuestionAnswer, type QuestionAnswerFile } from '@plannotator/core/question-block';
import { inboxApi } from './api';
import { commentImageOf } from './commentPictureFiles';
import { announce } from './panes/paneDrag';
import { saveOverConflicts } from './pickConflict';

/** The message whose cards these are (DontAskCards gives it). A card without one takes no files. */
export const QuestionMessageContext = createContext<{ id: string; thread_id: string } | null>(null);

export interface QuestionPlace {
  message: string;
  key: string;
  thread: string;
}

export interface HandedOn {
  id: string;
  name: string;
  size: number;
  progress: number;
  preview: string | null;
}

type Add = (file: QuestionAnswerFile) => void;

interface Entry extends HandedOn {
  place: QuestionPlace;
  owner: symbol | null;
  controller: AbortController;
  done: InboxUpload | null;
}

const FAILED = 'Not attached: the upload failed.';
const entries = new Map<string, Entry>();
const shown = new Map<string, Add>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const questionOf = (place: QuestionPlace) => `${place.message}/${place.key}`;

export const questionUploading = (thread: string): boolean => [...entries.values()].some((entry) => entry.place.thread === thread);

/** The card shown for this question takes the files that land after their own card closed. Returns its release. */
export function showQuestionCard(place: QuestionPlace, add: Add): () => void {
  const question = questionOf(place);
  shown.set(question, add);
  return () => {
    if (shown.get(question) === add) shown.delete(question);
  };
}

/** The card's uploader: each upload is listed under `owner` (the card) until it lands. */
export function trackedUploader(base: DraftFileUploader, place: QuestionPlace, owner: symbol): DraftFileUploader {
  return {
    readText: (id) => base.readText(id),
    ...(base.previewUrl ? { previewUrl: (id: string) => base.previewUrl!(id) } : {}),
    upload: (file, options) => {
      const id = `qup-${Math.random().toString(36).slice(2)}`;
      const controller = new AbortController();
      options.signal.addEventListener('abort', () => controller.abort());
      const preview = file.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
      const entry: Entry = { id, name: file.name, size: file.size, progress: 0, preview, place, owner, controller, done: null };
      entries.set(id, entry);
      emit();
      const forget = () => {
        entries.delete(id);
        if (preview) URL.revokeObjectURL(preview);
        emit();
      };
      return base
        .upload(file, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            entry.progress = total > 0 ? loaded / total : 0;
            options.onProgress(loaded, total);
            emit();
          },
        })
        .then(
          (upload) => {
            entry.done = upload;
            // Its card lands it (`release`); a card that closed meanwhile left it here.
            if (entry.owner === null) void landHandedOn(entry).finally(forget);
            return upload;
          },
          (cause) => {
            forget();
            if (entry.owner === null && !(cause instanceof DOMException && cause.name === 'AbortError')) announce(FAILED);
            throw cause;
          },
        );
    },
  };
}

/** Its card is done with the upload (put it in the answer, or dropped it: ×, Skip): the Send no longer waits for it. */
export function release(uploadId: string): void {
  for (const entry of entries.values()) {
    if (entry.done?.upload_id !== uploadId || entry.owner === null) continue;
    entries.delete(entry.id);
    if (entry.preview) URL.revokeObjectURL(entry.preview);
    emit();
  }
}

/** The card closed: its uploads go on without it, and those already in land now. */
export function letGo(owner: symbol): void {
  for (const entry of [...entries.values()]) {
    if (entry.owner !== owner) continue;
    entry.owner = null;
    if (entry.done) void landHandedOn(entry).finally(() => {
      entries.delete(entry.id);
      emit();
    });
  }
  emit();
}

/** Stop a handed-on upload (its ×, on the card shown again). */
export function stopHandedOn(id: string): void {
  entries.get(id)?.controller.abort();
}

/** The uploads still on their way for this question whose card closed, for the card shown again. */
export function useHandedOn(place: QuestionPlace | null): HandedOn[] {
  useSyncExternalStore(subscribe, () => version);
  if (!place) return [];
  const question = questionOf(place);
  return [...entries.values()].filter((entry) => entry.owner === null && !entry.done && questionOf(entry.place) === question);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A handed-on upload into its answer: the card shown for it, else a pick save of its own. */
async function landHandedOn(entry: Entry): Promise<void> {
  const file = commentImageOf(entry.done!);
  const add = shown.get(questionOf(entry.place));
  if (add) return add(file);
  try {
    if (!(await saveAnswerFile(entry.place, file))) announce(FAILED);
  } catch {
    announce(FAILED);
  }
}

/**
 * The file into the answer the Inbox holds now, saved as the thread saves a pick: at the revision it read, again over
 * another window's answer that landed first. False when that answer stood instead.
 */
export async function saveAnswerFile(place: QuestionPlace, file: QuestionAnswerFile): Promise<boolean> {
  const read = async () => {
    const { thread } = await inboxApi.thread(place.thread);
    const question = thread.messages.find((m) => m.id === place.message)?.questions?.find((q) => q.key === place.key);
    if (!question) throw new Error('question gone');
    return question;
  };
  let question = await read();
  // Skipped meanwhile (the person's own Skip): the question takes no files, so there is nothing to save or say.
  if (question.answer?.skipped) return true;
  const outcome = await saveOverConflicts(
    async (revision, tries) => {
      if (tries > 0) question = await read();
      const base: QuestionAnswer = question.answer ?? { v: 1, key: question.key, kind: question.kind as QuestionAnswer['kind'], prompt: capQuestionPrompt(question.prompt), selected: [] };
      const images = base.images ?? [];
      return inboxApi.pick(place.message, place.key, revision, { ...base, images: images.some((f) => f.path === file.path) ? images : [...images, file] }, { unsentOnly: true });
    },
    question.revision,
    { landed: () => {}, newer: () => false },
  );
  return 'saved' in outcome;
}

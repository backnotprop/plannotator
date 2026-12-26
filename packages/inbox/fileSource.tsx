/**
 * Where the attachment viewers read and write (tour v2, the "file source"
 * seam): the image, video and download URLs, a text file's view, keeping a
 * drawing, and saving or removing an annotation. AttachmentTiles,
 * ImageGallery, AttachmentPane, ImageAttachmentView, VideoAttachmentView and
 * OpenIn's full-screen menu read it from this context.
 *
 * The default is the window's own: `inboxApi` and the `attachments.ts` URL
 * builders, so without a provider every viewer is exactly as before. The
 * onboarding tour provides its own (tour/fileSource.ts): its assets in
 * memory, comments kept in the tour's state, nothing written anywhere
 * (`writes: false`, which also hides Open in, Download and Copy path).
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { ImageResolution } from '@plannotator/ui/components/ImageResolverContext';
import type { LocalLinkResolution } from '@plannotator/ui/components/LocalLinkContext';
import type { Block } from '@plannotator/ui/types';
import { inboxApi, InboxApiError, type AttachmentView, type LinkedPageView } from './api';
import { attachmentDownloadUrl, attachmentImageUrl, attachmentVideoUrl } from './attachments';
import { inboxUrl, machineOf } from './inboxUrl';

type Version = 'current' | 'sent';

/** Said of a film comment whose frame `keepMarkup` could not keep: the comment goes all the same. */
export const frameNotKept = (cause: unknown): string => (cause instanceof InboxApiError ? `The frame was not kept: ${cause.message}` : 'The frame was not kept; the comment was saved without it.');

/** A suggested comment the tour puts in a comment box (the developer's real one, condensed): kept with one press, or replaced. */
export interface FileSuggestion {
  /** The words the comment is about (a text file): the suggestion fills the composer for a selection inside them. */
  phrase?: string;
  comment: string;
  /** A film: the moment (seconds) the comment was made at. */
  at?: number;
}

const flatWords = (s: string) => s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Whether a selection is on a suggestion's phrase: it holds the whole phrase, or covers at least half of it
 * (12 characters at least), inside it or across one of its ends. A stray word in the phrase ("the", "hover")
 * opens an empty box.
 */
export function selectionOnPhrase(phrase: string, selected: string): boolean {
  const p = flatWords(phrase);
  const s = flatWords(selected);
  if (!p || !s) return false;
  if (s.includes(p)) return true;
  const need = Math.min(p.length, Math.max(12, Math.ceil(p.length / 2)));
  if (s.length >= need && p.includes(s)) return true;
  // Across an end: the selection's tail is the phrase's start, or its head is the phrase's end.
  for (let k = Math.min(p.length, s.length); k >= need; k--) if (s.endsWith(p.slice(0, k)) || s.startsWith(p.slice(p.length - k))) return true;
  return false;
}

/**
 * A comment box's suggestion (the tour's, FileSuggestion) for words selected in a text file: offered when
 * the selection is on its phrase (selectionOnPhrase); a stray selection, a single word of it included, opens an empty box.
 */
export function suggestionFor(_text: string, suggestion: { phrase?: string; comment: string }, selected: string): string | undefined {
  return suggestion.phrase && selectionOnPhrase(suggestion.phrase, selected) ? suggestion.comment : undefined;
}

export interface InboxFileSource {
  imageUrl(attachment: InboxAttachmentState, version: Version): string;
  /** A film's bytes for `<video src>`, or a recording's for `<audio src>` (by its kind). */
  videoUrl(attachment: InboxAttachmentState, version: Version): string;
  downloadUrl(attachment: InboxAttachmentState, version: Version): string;
  /** A film's still before it plays (`<video poster>`); absent: the film's first frame. */
  posterUrl?(attachment: InboxAttachmentState): string | null;
  /** `signal`: a read the pane no longer needs (fileStage.ts) stops. */
  view(attachment: InboxAttachmentState, version: Version, signal?: AbortSignal): Promise<AttachmentView>;
  linkedPage(attachment: InboxAttachmentState, path: string): Promise<LinkedPageView>;
  /**
   * Where an HTML page's frame document loads from ("Pages only", inbox-pages.ts): the Inbox keeps it and
   * serves it under its own policy, so the page shows web pictures while the window loads none. Absent (the
   * tour): the page is a srcdoc frame, under the window's policy.
   */
  pageFrameUrl?(html: string): Promise<string | null>;
  /** Keep a drawing (a marked-up image, a film's frame): its path rides the comment's `images`. */
  /** `attachment`: the file the drawing is of, so it is kept on the machine that reads it. */
  keepMarkup(blob: Blob, attachment?: InboxAttachmentState): Promise<{ path: string; name: string }>;
  /**
   * `key`: the write's idempotency key, when a press again must be the same write (a comment held for another
   * computer). `thread`: it names its thread too (a row's; a text file's refusal stays beside its box, in the pane).
   */
  saveAnnotation(attachment: InboxAttachmentState, version: string, annotation: object, key?: string, thread?: boolean): Promise<InboxAnnotationRecord>;
  removeAnnotation(id: string): Promise<void>;
  /** A comment box's suggestion for this file, if any. */
  suggestion?(attachment: InboxAttachmentState): FileSuggestion | null;
  /** False in the tour: nothing leaves the window (no Open in, Download or Copy path). */
  writes: boolean;
  /**
   * A Markdown file's picture, by the source's own rule (a plan page: only one written into it, `data:`). Absent:
   * the Inbox's rule (relative to the file's folder).
   */
  markdownImage?(src: string): ImageResolution;
  /** A Markdown file's local link, by the source's own rule (a plan page: inert). Absent: the Inbox's own links. */
  markdownLink?(href: string): LocalLinkResolution;
  /** A text file's blocks (a plan page: a Mermaid fence that could load is shown as its source). Absent: the Inbox's. */
  textBlocks?(kind: string, text: string, name: string): Block[];
}

/** The window's own: every route of the Inbox, as the viewers always called them. */
export const INBOX_FILE_SOURCE: InboxFileSource = {
  imageUrl: (attachment, version) => attachmentImageUrl(attachment, version),
  videoUrl: (attachment, version) => attachmentVideoUrl(attachment, version),
  downloadUrl: (attachment, version) => attachmentDownloadUrl(attachment, version),
  view: (attachment, version, signal) => inboxApi.view(attachment.id, version, signal),
  linkedPage: (attachment, path) => inboxApi.linkedPage(attachment.id, path),
  pageFrameUrl: async (html) => {
    const answer = await inboxApi.page(html);
    return typeof answer.url === 'string' && answer.url.startsWith(inboxUrl('/pages/')) ? answer.url : null;
  },
  keepMarkup: async (blob, attachment) => {
    // A file of a linked computer: its agent reads the path there. A copy stays here too, under the same name (the
    // bytes' hash), which is how this window shows it back.
    const machine = attachment ? machineOf(attachment.id) : null;
    const here = await inboxApi.uploadMarkup(blob);
    // A computer that cannot take it (offline) still gets the comment, without the picture reaching its agent.
    const kept = machine ? await inboxApi.uploadMarkup(blob, machine).catch(() => here) : here;
    return { path: kept.path, name: kept.name };
  },
  // A row's comment names its thread to this Inbox, so a refusal there shows in that thread ("Not delivered … · Dismiss").
  saveAnnotation: async (attachment, version, annotation, key, thread = true) =>
    (await inboxApi.saveAnnotation(attachment.id, version, annotation, key ? { key, message: thread ? attachment.message_id : undefined } : undefined)).annotation,
  removeAnnotation: async (id) => {
    await inboxApi.removeAnnotation(id);
  },
  writes: true,
};

export { pageFrameTooLarge } from './pageFrameTooLarge';

const FileSourceContext = createContext<InboxFileSource>(INBOX_FILE_SOURCE);

export function InboxFileSourceProvider({ source, children }: { source: InboxFileSource; children: ReactNode }) {
  return <FileSourceContext.Provider value={source}>{children}</FileSourceContext.Provider>;
}

/** The viewers' source: the window's own unless a provider (the tour) says otherwise. */
export function useInboxFileSource(): InboxFileSource {
  return useContext(FileSourceContext);
}

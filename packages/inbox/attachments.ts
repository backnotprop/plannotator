/**
 * The window's side of attachments (step 2): how a file's text becomes
 * Plannotator's blocks, how the person's annotations read in the reply chip,
 * and the feedback text a Send carries after the picks.
 */

import { INBOX_ATTACHMENT_FEEDBACK_TITLE, INBOX_BROWSER_FEEDBACK_TITLE, INBOX_GUIDE_FEEDBACK_TITLE, INBOX_LIVE_SITE_FEEDBACK_TITLE, INBOX_MESSAGE_FEEDBACK_TITLE, INBOX_OWN_MESSAGE_FEEDBACK_TITLE, inboxReviewTitleLine } from '@plannotator/core/inbox-review';
import { indexQuestionBlocks, type IndexedQuestion } from '@plannotator/core/question-block';
import { inboxUrl, machineOf } from './inboxUrl';
import { diagramRenderKindForPath, isDiagramRenderKind, shouldStripFrontmatter } from '@plannotator/core/annotatable';
import { imageRegionNumbers, imageRegionTitle } from '@plannotator/core/image-region';
import { diagramAnchorLocationLine, parseDiagramAnchor } from '@plannotator/core/diagram-anchor';
import { isExcalidrawDrawable } from '@plannotator/core/excalidraw-file';
import { htmlBlockAnchorLines, parseHtmlBlockAnchor } from '@plannotator/core/html-block-anchor';
import { codeFenceFor } from '@plannotator/core/markdown-structure';
import { hasSuggestion, suggestsRemoval } from '@plannotator/ui/utils/suggestionRemoval';
import { cutText, sliceText } from '@plannotator/core/inbox-questions';
import {
  formatInboxVideoStretch,
  formatInboxVideoTime,
  INBOX_VIDEO_BLOCK_ID,
  readInboxAttachmentKind,
  readInboxVideoEnd,
  readInboxVideoTime,
  inboxVideoMarkOf,
  inboxVideoMarkWords,
  type InboxVideoMark,
  type InboxAnnotationRecord,
  type InboxAttachmentKind,
  type InboxAttachmentState,
} from '@plannotator/core/inbox-types';
import type { FitAxis } from '@plannotator/ui/components/imageZoom';
import { AnnotationType, type Annotation, type Block, type CodeAnnotation, type ImageAttachment } from '@plannotator/ui/types';
import { additionalTargetsExportBlock, diagramDocumentBlocks, elementContextExportBlock, exportLinkedDocAnnotations, parseMarkdownToBlocks, quickLabelTipLine } from '@plannotator/ui/utils/parser';
import { agentWhenTime } from './format';
import { pictureLines, withPictureFiles } from './commentPictureFiles';
import { namedImageUrl } from './images';
import type { PrototypeNames } from './prototypes';
import { planDecisionCommentLine } from '@plannotator/ui/components/plan-card/planDecisionsModel';

/** Plannotator's blocks for a file: one diagram block for a diagram source, one code block for code, the markdown pipeline for text, none for HTML or a binary kind. */
export function attachmentBlocks(kindValue: InboxAttachmentKind | string, text: string, name: string): Block[] {
  // A caller may hand in the view kind it already read (AttachmentPane does).
  const kind = kindValue === 'excalidraw' ? kindValue : inboxViewKind(kindValue, name);
  if (kind === 'excalidraw') return excalidrawDocumentBlocks(text, name);
  if (kind === 'html' || kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf' || kind === 'file') return [];
  if (isDiagramRenderKind(kind)) return diagramDocumentBlocks(text, kind);
  if (kind === 'code') return codeDocumentBlocks(text, name);
  return parseMarkdownToBlocks(text, shouldStripFrontmatter(name) ? undefined : { frontmatter: false });
}

/**
 * Data and log files the window draws with the code view (exact lines,
 * indentation kept, line comments) though their kind is `text`: the markdown
 * pipeline ran their lines together and read `#` as a heading. Plain `.txt`
 * keeps the text view. Decided on screen, so files already sent show this way
 * too; a text comment left on one before shows as Unanchored.
 */
const CODE_VIEW_TEXT_EXTENSIONS = new Set(['log', 'yaml', 'yml', 'json', 'jsonc', 'json5', 'toml', 'ini', 'cfg', 'conf', 'properties', 'csv', 'tsv', 'xml']);

/**
 * How the window draws a file. `excalidraw` is the window's alone, never stored or sent: a `.excalidraw` file (an
 * agent's, or the one a thread's canvas attaches to a reply) is drawn as its drawing, view-only, in the diagram
 * viewer. Decided on screen, so files already sent show this way too.
 */
export type InboxViewKind = InboxAttachmentKind | 'excalidraw';

/**
 * The kind the window draws a file as: its stored kind, except data and log files, drawn as code, and drawings.
 * Given the file's `text`, a `.excalidraw` file that does not parse, or has nothing to draw, takes the view it took
 * before drawings (the code view, its lines and line comments).
 */
export function inboxViewKind(kindValue: InboxAttachmentKind | string, name: string, text?: string): InboxViewKind {
  const kind = readInboxAttachmentKind(kindValue);
  if ((kind === 'text' || kind === 'code') && /\.excalidraw$/i.test(name.trim()) && (text === undefined || isExcalidrawDrawable(text))) return 'excalidraw';
  if ((kind === 'text' || kind === 'code') && diagramRenderKindForPath(name) === 'plannotator-diagram') return 'plannotator-diagram';
  if (kind !== 'text') return kind;
  const lower = name.toLowerCase();
  if (lower.endsWith('.env.example')) return 'code';
  const ext = /\.([a-z0-9]+)$/.exec(lower)?.[1];
  return ext !== undefined && CODE_VIEW_TEXT_EXTENSIONS.has(ext) ? 'code' : kind;
}

/** Names without an extension that a highlighter grammar knows by another name. */
const CODE_NAME_LANGUAGES: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'make',
  justfile: 'just',
  rakefile: 'ruby',
  gemfile: 'ruby',
  vagrantfile: 'ruby',
  brewfile: 'ruby',
};
/** Extensions a highlighter grammar knows by another name; any other extension is tried as is, and an unknown one stays plain. */
const CODE_EXTENSION_LANGUAGES: Record<string, string> = { h: 'c', hpp: 'cpp', ex: 'elixir', exs: 'elixir', tf: 'hcl' };

/** The highlighting language for a code file's name, or undefined (plain text). */
export function codeLanguageOf(name: string): string | undefined {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (!ext) return CODE_NAME_LANGUAGES[name.toLowerCase()];
  return CODE_EXTENSION_LANGUAGES[ext] ?? ext;
}

/**
 * The largest code file highlighted. Shiki runs one synchronous pass over the
 * whole text on the main thread (measured: 300 KB of JS 4 s, 1 MB 9.9 s, a
 * 1.6 MB minified bundle 163 s), so a larger file is drawn as plain text: one
 * text node, no language.
 */
export const CODE_HIGHLIGHT_MAX_CHARS = 100_000;

/** A code file with a line longer than this (a minified bundle) wraps its lines in the code view instead of scrolling sideways. */
export const CODE_WRAP_LINE_CHARS = 1000;

/** Whether any line of `text` is longer than `max` characters. */
export function hasLineLongerThan(text: string, max: number): boolean {
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    if (end - start > max) return true;
    start = end + 1;
  }
  return false;
}

/**
 * A code file as ONE read-only code block, never the markdown pipeline (a
 * shell or Python `#` comment would read as a heading). Highlighted only up to
 * CODE_HIGHLIGHT_MAX_CHARS.
 */
export function codeDocumentBlocks(text: string, name: string): Block[] {
  return [
    {
      id: 'block-0',
      type: 'code',
      content: text.replace(/\n$/, ''),
      language: text.length <= CODE_HIGHLIGHT_MAX_CHARS ? codeLanguageOf(name) : undefined,
      order: 1,
      startLine: 1,
    },
  ];
}

/**
 * A `.excalidraw` file as ONE drawing block (the diagram viewer draws it through the drawing the window registers,
 * `excalidrawDrawing.ts`), or, when its text is not a drawing within the caps (`isExcalidrawDrawable`), its text as
 * one code block, with no error shown. Its first line is document line 1, as a whole-file diagram's is.
 */
export function excalidrawDocumentBlocks(text: string, name: string): Block[] {
  // Its text is JSON: highlighted as JSON, never taken for a drawing block (no diagramSourceLineOffset).
  if (!isExcalidrawDrawable(text)) return codeDocumentBlocks(text, `${name}.json`);
  return [
    {
      id: 'block-0',
      type: 'code',
      content: text,
      language: 'excalidraw',
      order: 1,
      startLine: 1,
      sourceLineCount: text === '' ? 0 : text.replace(/\n$/, '').split('\n').length,
      diagramSourceLineOffset: 0,
    },
  ];
}

export function fileCommentCounts(records: readonly InboxAnnotationRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.path, (counts.get(record.path) ?? 0) + 1);
  return counts;
}

export function annotationOf(record: InboxAnnotationRecord): Annotation {
  return record.annotation as unknown as Annotation;
}

/** The small tag beside a file in the chip's list: the element a pin is on ("button"), or the diagram part ("node B"). */
export function annotationTag(annotation: Annotation): string | null {
  const diagram = annotation.diagramAnchor;
  if (diagram) return diagram.kind === 'diagram' ? 'diagram' : `${diagram.kind}${'id' in diagram && diagram.id ? ` ${diagram.id}` : ''}`;
  const tag = annotation.elementContext?.tag ?? annotation.htmlAnchor?.tagName;
  return tag ? tag.toLowerCase() : null;
}

/** A quote as a sheet's title or a comment card names it: one line, cut at a word. */
export function shortLabel(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.lastIndexOf(' ') > 30 ? cut.slice(0, cut.lastIndexOf(' ')) : sliceText(line, 60)}…`;
}

/** The quoted text a row shows: the selection, or the element or part it names. */
export function annotationQuote(annotation: Annotation): string {
  return annotation.originalText ?? '';
}

/**
 * The words of a comment on an element of a live html block: the element's text, or its label when it has no
 * text (a chart's bar). The page's bridge writes such a label as `[element: Pro, W3]`; here it reads "Pro, W3".
 */
export function htmlBlockQuote(annotation: Pick<Annotation, 'originalText'>): string {
  const words = annotation.originalText ?? '';
  const label = /^\[element: ([^\]]*)\]$/.exec(words.trim());
  return label ? label[1]!.trim() || words : words;
}

/** A file's path as the agent knows it: an image in a message's text by its src as written; an attached file relative to its project when inside it, else the absolute path it attached. */
export function attachmentLabel(attachment: Pick<InboxAttachmentState, 'path' | 'name' | 'ref'>, projectRoot: string): string {
  if (attachment.ref !== undefined) return attachment.ref;
  const root = projectRoot.replace(/[\\/]+$/, '');
  if (attachment.path.startsWith(`${root}/`) || attachment.path.startsWith(`${root}\\`)) return attachment.path.slice(root.length + 1);
  return attachment.path || attachment.name;
}

/** Where an attachment's bytes are served: an image for `<img src>`, and any kind as a download. By id only. */
export function attachmentImageUrl(attachment: Pick<InboxAttachmentState, 'id'> & Partial<Pick<InboxAttachmentState, 'sent_sha256' | 'current'>>, version: 'current' | 'sent' = 'current'): string {
  if (attachment.id.startsWith('upl_')) return inboxUrl(`/uploads/${encodeURIComponent(attachment.id)}/image`, undefined, machineOf(attachment.id));
  const url = inboxUrl(`/attachments/${encodeURIComponent(attachment.id)}/image${version === 'sent' ? '?version=sent' : ''}`, undefined, machineOf(attachment.id));
  // The bytes it draws, when known: the blob sent, or the file as the window's record last saw it.
  return namedImageUrl(url, version === 'sent' ? attachment.sent_sha256 : attachment.current?.sha256, attachment.id);
}

/** A video's bytes for `<video src>`, a recording's for `<audio src>` (its `audio` route, by its kind): HTTP Range, by id only. */
export function attachmentVideoUrl(attachment: Pick<InboxAttachmentState, 'id'> & { kind?: unknown }, version: 'current' | 'sent' = 'current'): string {
  const route = readInboxAttachmentKind(attachment.kind) === 'audio' ? 'audio' : 'video';
  return inboxUrl(`/attachments/${encodeURIComponent(attachment.id)}/${route}${version === 'sent' ? '?version=sent' : ''}`, undefined, machineOf(attachment.id));
}

export function attachmentDownloadUrl(attachment: Pick<InboxAttachmentState, 'id'>, version: 'current' | 'sent' = 'current'): string {
  return inboxUrl(`/attachments/${encodeURIComponent(attachment.id)}/download${version === 'sent' ? '?version=sent' : ''}`, undefined, machineOf(attachment.id));
}

/** An attached HTML page in a tab of its own, sandboxed, from its own folder ("Open in" → Browser). */
export function attachmentPageUrl(attachment: Pick<InboxAttachmentState, 'id'>, version: 'current' | 'sent' = 'current'): string {
  return inboxUrl(`/attachments/${encodeURIComponent(attachment.id)}/page${version === 'sent' ? '?version=sent' : ''}`, undefined, machineOf(attachment.id));
}

/** Wider than this width-to-height ratio, an image is a panorama: a message shows it whole at its full width, the viewer scrolls it sideways. */
export const WIDE_IMAGE_RATIO = 4;

/**
 * How Fit fits an image of this size, in the viewer and in the swipe's neighbour picture alike (one rule, so a
 * picture never slides in at one Fit and snaps to another): a panorama keeps a readable height (read from the left),
 * except on a phone, where it fits whole (its height there would crop most of it off the right; a pinch reads it
 * closer); a tall screenshot (taller than twice its width) fits its width (read from the top); anything else fits whole.
 */
export function imageFitAxis(natural: { width: number; height: number }, phone: boolean): FitAxis {
  if (natural.width > natural.height * WIDE_IMAGE_RATIO) return phone ? 'contain' : 'height';
  return natural.height > natural.width * 2 ? 'width' : 'contain';
}

/**
 * Whether an image fits in a `box`-pixel square at its own size, by the size
 * its header gave: a thumbnail draws it as it is rather than blown up (a 1×1
 * image is a dot, not a block of one colour).
 */
export function imageFitsWithin(attachment: Pick<InboxAttachmentState, 'width' | 'height'>, box: number): boolean {
  const { width, height } = attachment;
  return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 && width <= box && height <= box;
}

/** The version a thumbnail or download should read: the sent one when the file on disk cannot be read. */
export function readableVersion(attachment: Pick<InboxAttachmentState, 'unavailable'>): 'current' | 'sent' {
  return attachment.unavailable ? 'sent' : 'current';
}

/** The bytes a file shows at a version. */
export function shownSha(file: Pick<InboxAttachmentState, 'sent_sha256' | 'current'>, version: 'current' | 'sent'): string {
  return version === 'sent' ? file.sent_sha256 : (file.current?.sha256 ?? file.sent_sha256);
}

/** What a comment on code lines keeps beside Plannotator's annotation fields. */
export interface InboxCodeRange {
  lineStart: number;
  lineEnd: number;
  /**
   * The lines as they read when the comment was made, cut to
   * CODE_EXCERPT_MAX_CHARS when longer (a minified file's one line can be
   * hundreds of KB): then `length` and `hash` name the whole.
   */
  code: string;
  /** The whole lines' length, when `code` is an excerpt. */
  length?: number;
  /** `codeHash` of the whole lines, when `code` is an excerpt. */
  hash?: string;
}

/** The most of a comment's lines kept in its record and shown in the export; longer lines keep a hash of the whole. */
export const CODE_EXCERPT_MAX_CHARS = 4096;

/** A short hash of code lines (FNV-1a, 64 bits as two 32-bit halves with different seeds), to tell whether long lines still read the same. */
export function codeHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** Whether the file's lines still read as a comment's: by hash for an excerpt, by the text itself for a record that kept it whole (every record before excerpts). */
export function codeRangeMatches(range: InboxCodeRange, lines: string): boolean {
  if (range.hash !== undefined) return lines.length === range.length && codeHash(lines) === range.hash;
  return lines === range.code;
}

/**
 * Where a kept line comment's lines are in the file now: where they were when they still read the same, else the
 * nearest place they do (the file was edited above them), else null (they changed: the words wait, on nothing).
 */
export function relocateCodeRange(range: InboxCodeRange, text: string): { lineStart: number; lineEnd: number } | null {
  const lines = text.split('\n');
  const count = range.lineEnd - range.lineStart + 1;
  const matchesAt = (start: number) => start >= 1 && start + count - 1 <= lines.length && codeRangeMatches(range, lines.slice(start - 1, start - 1 + count).join('\n'));
  // Every start, nearest first: a file cut far shorter still finds lines that moved a long way up.
  const reach = Math.max(range.lineStart, lines.length);
  for (let distance = 0; distance <= reach; distance++) {
    for (const start of distance === 0 ? [range.lineStart] : [range.lineStart - distance, range.lineStart + distance]) {
      if (matchesAt(start)) return { lineStart: start, lineEnd: start + count - 1 };
    }
  }
  return null;
}

type CodeCommentAnnotation = Annotation & { inboxCode?: InboxCodeRange };

/** The line range a code comment is on, or null for any other annotation. */
export function codeRangeOf(annotation: Annotation): InboxCodeRange | null {
  const range = (annotation as CodeCommentAnnotation).inboxCode;
  if (!range || !Number.isInteger(range.lineStart) || !Number.isInteger(range.lineEnd) || range.lineStart < 1 || range.lineEnd < range.lineStart) return null;
  return range;
}

/** A line comment made in the code view, as the annotation the Inbox stores: the export reads its lines from `blockId` and `inboxCode`. */
export function codeCommentAnnotation(input: { id: string; lineStart: number; lineEnd: number; text: string; code: string; author?: string; createdA?: number }): CodeCommentAnnotation {
  const lines = input.code.split('\n');
  const first = lines.find((line) => line.trim() !== '')?.trim() ?? '';
  const quote = `${cutText(first, 120)}${lines.length > 1 ? ' …' : ''}`;
  return {
    id: input.id,
    blockId: `code-L${input.lineStart}-${input.lineEnd}`,
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text: input.text,
    originalText: quote,
    createdA: input.createdA ?? Date.now(),
    ...(input.author ? { author: input.author } : {}),
    inboxCode:
      input.code.length > CODE_EXCERPT_MAX_CHARS
        ? { lineStart: input.lineStart, lineEnd: input.lineEnd, code: cutText(input.code, CODE_EXCERPT_MAX_CHARS), length: input.code.length, hash: codeHash(input.code) }
        : { lineStart: input.lineStart, lineEnd: input.lineEnd, code: input.code },
  };
}

/** A stored code comment as the code view draws it inline. */
export function codeAnnotationOf(annotation: Annotation, filePath: string): CodeAnnotation | null {
  const range = codeRangeOf(annotation);
  if (!range) return null;
  return {
    id: annotation.id,
    type: 'comment',
    scope: 'line',
    filePath,
    lineStart: range.lineStart,
    lineEnd: range.lineEnd,
    side: 'new',
    text: annotation.text,
    originalCode: range.code,
    createdAt: annotation.createdA,
    ...(annotation.author ? { author: annotation.author } : {}),
  } as CodeAnnotation;
}

/** One block per code comment's lines, so the export labels each "(line 12)" / "(lines 12–14)". */
export function codeCommentBlocks(annotations: readonly Annotation[]): Block[] {
  const blocks: Block[] = [];
  for (const annotation of annotations) {
    const range = codeRangeOf(annotation);
    if (!range || blocks.some((b) => b.id === annotation.blockId)) continue;
    blocks.push({
      id: annotation.blockId,
      type: 'paragraph',
      content: range.code,
      order: blocks.length + 1,
      startLine: range.lineStart,
      sourceLineCount: range.lineEnd - range.lineStart + 1,
    });
  }
  return blocks;
}

/** A comment on a whole image, with the person's marked-up copy when they drew on it. */
export function imageCommentAnnotation(input: { id: string; name: string; text: string; markup?: ImageAttachment | null; author?: string; createdA?: number }): Annotation {
  return {
    id: input.id,
    blockId: 'image',
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text: input.text,
    originalText: input.name,
    createdA: input.createdA ?? Date.now(),
    ...(input.author ? { author: input.author } : {}),
    ...(input.markup ? { images: [input.markup] } : {}),
  };
}

/** A comment's moment kept to the millisecond (contract 4: seconds, millisecond precision). */
export function videoTimeOf(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1000) / 1000);
}

/** The frame's name as a comment carries it: "launch-cut-v3 at 1:42". */
export function videoFrameName(name: string, time: number): string {
  return `${name.replace(/\.[^.]+$/, '') || name} at ${formatInboxVideoTime(time)}`;
}

/**
 * A comment at a moment of a video (contract 4): `blockId: "video"`,
 * `inboxVideo: { time }` in seconds, `inboxVideo.mark` where on the frame it
 * points (a pin or a line, decision 0046), and the frame the window grabbed
 * (the mark drawn on it) as `images[0]`. On a stretch, `inboxVideo.end` is
 * where it ends and its last frame is `images[1]`.
 */
export function videoCommentAnnotation(input: { id: string; name: string; time: number; end?: number | null; text: string; frame?: ImageAttachment | null; endFrame?: ImageAttachment | null; mark?: InboxVideoMark | null; author?: string; createdA?: number }): Annotation {
  const time = videoTimeOf(input.time);
  const end = input.end != null && videoTimeOf(input.end) > time ? videoTimeOf(input.end) : null;
  const frames = [input.frame, end === null ? null : input.endFrame].filter((frame) => frame != null);
  return {
    id: input.id,
    blockId: INBOX_VIDEO_BLOCK_ID,
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text: input.text,
    originalText: `${input.name} at ${formatInboxVideoStretch(time, end)}`,
    createdA: input.createdA ?? Date.now(),
    ...(input.author ? { author: input.author } : {}),
    ...(frames.length > 0 ? { images: frames } : {}),
    inboxVideo: { time, ...(end !== null ? { end } : {}), ...(input.mark ? { mark: input.mark } : {}) },
  } as Annotation;
}

/** Video comments by the moment they are at (the panel, the rail, the export); a comment with no time sorts last. */
export function compareVideoTimes(a: unknown, b: unknown): number {
  return (readInboxVideoTime(a) ?? Number.POSITIVE_INFINITY) - (readInboxVideoTime(b) ?? Number.POSITIVE_INFINITY) || 0;
}

/** "102.4 s", or "14 s" (one decimal, none when whole). */
function secondsLabel(seconds: number): string {
  const tenths = Math.round(seconds * 10) / 10;
  return `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)} s`;
}

/** The location line the export prints under a video comment: "At 1:42 (102.4 s of 7:41)" (without "of …" when the length is unknown), or a stretch, "From 0:42 to 0:51 (42.3 s to 51 s of 7:41)"; a mark on the (first) frame follows it. */
export function videoLocationLine(time: number, durationMs?: number, mark?: InboxVideoMark | null, end?: number | null): string {
  const of = typeof durationMs === 'number' && durationMs > 0 ? ` of ${formatInboxVideoTime(durationMs / 1000)}` : '';
  const when = end == null ? `At ${formatInboxVideoTime(time)} (${secondsLabel(time)}` : `From ${formatInboxVideoStretch(time, end)} (${secondsLabel(time)} to ${secondsLabel(end)}`;
  return `${when}${of})${mark ? `, ${inboxVideoMarkWords(mark)}` : ''}`;
}

/** What an agent is told of a stretch whose frames could not be read (a slow linked computer): it has the times alone. */
function stretchFramesMissing(annotation: Annotation): string {
  const [time, end] = [readInboxVideoTime(annotation), readInboxVideoEnd(annotation)];
  if (time === null || end === null) return '';
  const frames = (annotation.images ?? []).filter((image) => / at [\d:]+(, marked up)?$/.test(image.name));
  if (frames.length >= 2) return '';
  if (frames.length === 0) return '; no frames could be read';
  const first = frames[0]!.name.replace(/, marked up$/, '').endsWith(` at ${formatInboxVideoTime(time)}`);
  return `; no frame of its ${first ? 'end' : 'start'} could be read`;
}

/** A comment on a guided review's diff, as the review app made it, or null for an attachment's annotation. */
export function guideCommentOf(record: InboxAnnotationRecord): CodeAnnotation | null {
  return record.guide ? (record.annotation as unknown as CodeAnnotation) : null;
}

/** "line 12" / "lines 12-14", as the review app's cards read. */
function lineRangeLabel(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}-${end}`;
}

/** A global comment on a guided review: on the whole review, not a line or a file. */
export function isGuideGlobalComment(record: InboxAnnotationRecord): boolean {
  return record.guide?.scope === 'general';
}

/** The small tag beside a row in the chip's list: the element, diagram part, or a guided-review comment's lines ("global" for a global comment). */
export function recordTag(record: InboxAnnotationRecord): string | null {
  if (isGuideGlobalComment(record)) return 'global';
  if (record.guide) return lineRangeLabel(record.guide.line_start, record.guide.line_end);
  // A comment on a message's words has no tag; one on a diagram part in the message names the part, and one on an
  // element of a live html block names the element ("HTML · rect").
  if (record.message && annotationOf(record).htmlBlockAnchor != null) {
    const tag = annotationTag(annotationOf(record));
    // No-break spaces: the tag stays on one line in a narrow list (a phone), and the name beside it is cut instead.
    return tag ? `HTML\u00a0·\u00a0${tag}` : 'HTML';
  }
  if (record.message && annotationOf(record).diagramAnchor == null) return null;
  return annotationTag(annotationOf(record));
}

/**
 * What each comment on part of a picture is called ("Pin 1", "Region 2 · 356 × 486 px"), by id: the number the picture
 * shows on it, so `records` are all of the thread's waiting comments, not only those a list or a Send takes.
 */
export function pictureMarks(records: readonly InboxAnnotationRecord[]): Map<string, string> {
  const pictures = new Map<string, string>();
  const parts = records.flatMap((record) => {
    const annotation = annotationOf(record);
    if (record.message || record.guide || record.live || !annotation.imageRegion) return [];
    const key = JSON.stringify([record.path, record.version]);
    if (!pictures.has(key)) pictures.set(key, `picture ${pictures.size}`);
    return [{ id: record.id, createdA: annotation.createdA, imageRegion: { ...annotation.imageRegion, src: pictures.get(key)! } }];
  });
  const numbers = imageRegionNumbers(parts);
  return new Map(parts.flatMap(({ id, imageRegion }) => (numbers.has(id) ? [[id, imageRegionTitle(numbers.get(id)!, imageRegion.box)] as const] : [])));
}

/** The quoted text a row shows: a guided-review comment's first commented line, else the annotation's quote. */
export function recordQuote(record: InboxAnnotationRecord): string {
  const comment = guideCommentOf(record);
  if (!comment && record.message && annotationOf(record).htmlBlockAnchor != null) return htmlBlockQuote(annotationOf(record));
  if (!comment) return annotationQuote(annotationOf(record));
  const lines = (comment.selectedText ?? comment.anchorText ?? comment.originalCode ?? '').split('\n');
  const first = lines.find((line) => line.trim() !== '')?.trim() ?? '';
  return `${cutText(first, 120)}${lines.length > 1 && first ? ' …' : ''}`;
}

export const GUIDE_FEEDBACK_TITLE = INBOX_GUIDE_FEEDBACK_TITLE;

/** Quoted code in a fence no line of it can close (the review app's `fenced`). */
function fenced(code: string): string {
  const fence = codeFenceFor(code);
  return `${fence}\n${code}\n${fence}\n`;
}

/**
 * The review app's conventional prefix ("**issue (blocking):** "). Read
 * defensively: a record written before the store checked its fields may hold
 * a label or decorations of another kind, and must not break a Send.
 */
function conventionalPrefix(comment: CodeAnnotation): string {
  const label = comment.conventionalLabel;
  if (typeof label !== 'string' || label === '') return '';
  const decorations = Array.isArray(comment.decorations) ? comment.decorations.filter((d) => typeof d === 'string') : [];
  return `**${label}${decorations.length ? ` (${decorations.join(', ')})` : ''}:** `;
}

/** Heading suffix of a comment on lines outside the diff, as the review app's export writes it. */
/** The lines an expand arrow opened, as a comment on them quotes: its own side's text, since the two sides number apart. */
export function openedLinesQuote(contents: { oldContent: string | null; newContent: string | null }, side: 'old' | 'new', lineStart: number, lineEnd: number): string {
  const text = side === 'new' ? contents.newContent : contents.oldContent;
  return text ? text.split('\n').slice(lineStart - 1, lineEnd).join('\n') : '';
}

const OUTSIDE_DIFF_LABEL = '(not in the diff)';

/**
 * One comment as the review app's export writes it (exportReviewFeedback in
 * packages/review-editor/utils/exportFeedback.ts, line scope): the line range
 * and side, the comment, the lines it is on, any suggested code. Kept equal
 * to it by guideFeedback.test.ts.
 */
function guideCommentEntry(comment: CodeAnnotation, heading: string): string {
  const range = comment.lineStart === comment.lineEnd ? `Line ${comment.lineStart}` : `Lines ${comment.lineStart}-${comment.lineEnd}`;
  const token = comment.tokenText
    ? ` — \`\`${comment.tokenText.replace(/`/g, '\\`')}\`\`${comment.charStart != null ? ` (chars ${comment.charStart}-${comment.charEnd})` : ''}`
    : '';
  const prefix = conventionalPrefix(comment);
  let output = `${heading} ${range} (${comment.side})${token}${comment.outsideDiff ? ` ${OUTSIDE_DIFF_LABEL}` : ''}\n`;
  if (comment.outdated) output += '[Outdated — the code changed after this comment]\n';
  if (comment.text) output += `${prefix}${comment.text}\n`;
  else if (prefix) output += `${prefix.trimEnd()}\n`;
  if (comment.selectedText) output += `\n**Highlighted text:**\n${fenced(comment.selectedText)}`;
  const opened = comment.outsideDiff ? (comment.anchorText ?? comment.originalCode) : '';
  if (opened) output += `\n**Code:**\n${fenced(opened)}`;
  // The code block already quotes the lines; a suggestion still shows what it replaces.
  if (comment.outsideDiff && !hasSuggestion(comment)) return `${output}\n`;
  // An emptied suggestion (#4797): remove the lines (the review app's removalBlock).
  if (suggestsRemoval(comment)) return `${output}\n**Suggested change:** remove ${range.toLowerCase()}:\n${fenced(comment.originalCode!)}\n`;
  if ((comment.suggestedCode || comment.text) && comment.originalCode) output += `\n**Replaces:**\n${fenced(comment.originalCode)}`;
  if (comment.suggestedCode) output += `\n**Suggested code:**\n${fenced(comment.suggestedCode)}`;
  return `${output}\n`;
}

/** The heading the global comments go under, ahead of the per-file sections (the review app's `GLOBAL_COMMENTS_HEADING`). */
export const GUIDE_GLOBAL_COMMENTS_HEADING = 'Global comments';

/** A comment on the whole review (the review app's `scope: 'general'`), not a line or a file. */
function isGlobalComment(comment: CodeAnnotation): boolean {
  return comment.scope === 'general';
}

/**
 * The review app's sections for a set of comments: the global comments first,
 * under "Global comments", in the order they were made; then `## path` for
 * each file, each comment by line.
 */
export function guideCommentSections(comments: readonly CodeAnnotation[]): string {
  const global = comments.filter(isGlobalComment).sort((a, b) => a.createdAt - b.createdAt);
  const byFile = new Map<string, CodeAnnotation[]>();
  for (const comment of comments) {
    if (isGlobalComment(comment)) continue;
    byFile.set(comment.filePath, [...(byFile.get(comment.filePath) ?? []), comment]);
  }
  let output = '';
  if (global.length > 0) {
    output += `## ${GUIDE_GLOBAL_COMMENTS_HEADING}\n\n`;
    for (const comment of global) {
      const prefix = conventionalPrefix(comment);
      if (comment.text) output += `${prefix}${comment.text}\n`;
      else if (prefix) output += `${prefix.trimEnd()}\n`;
      output += pictureLines(comment);
      output += '\n';
    }
  }
  for (const [file, list] of byFile) {
    output += `## ${file}\n\n`;
    for (const comment of [...list].sort((a, b) => a.lineStart - b.lineStart)) output += guideCommentEntry(comment, '###');
  }
  return output;
}

/**
 * The comments on guided reviews' diffs, as the feedback text a Send carries:
 * one section per guided review, under "Feedback on the guided review", with
 * the review app's export of its comments (file path, line numbers and side,
 * the comment, the commented lines).
 */
export function guideFeedback(records: readonly InboxAnnotationRecord[]): string {
  const byMessage = new Map<string, { title: string; comments: CodeAnnotation[] }>();
  for (const record of records) {
    const comment = guideCommentOf(record);
    if (!comment || !record.guide) continue;
    // The agent's title, as one line of at most 120 characters: it can never add lines to the person's reply.
    const entry = byMessage.get(record.message_id) ?? { title: inboxReviewTitleLine(record.guide.title), comments: [] };
    entry.comments.push(comment);
    byMessage.set(record.message_id, entry);
  }
  return [...byMessage.values()]
    .map(({ title, comments }) => `# ${GUIDE_FEEDBACK_TITLE}\n\n${guideFeedbackIntro(title, comments)}\n\n${guideCommentSections(comments)}`.trim())
    .join('\n\n');
}

export const LINE_NUMBERS_NOTE = "Line numbers are the file's own: (new) the changed file, (old) the original.";

/**
 * The line under the heading. Without global comments it is as it always was;
 * with them it says they come first and are on the whole review, and keeps
 * the line-number note only when there are comments on lines.
 */
function guideFeedbackIntro(title: string, comments: readonly CodeAnnotation[]): string {
  const global = comments.some(isGlobalComment);
  const onLines = comments.some((comment) => !isGlobalComment(comment));
  if (!global) return `The following comments are on the diffs of the guided review "${title}" you sent, one section per file. ${LINE_NUMBERS_NOTE}`;
  if (!onLines) return `The following comments are on the guided review "${title}" you sent, under "${GUIDE_GLOBAL_COMMENTS_HEADING}": they are on the whole review, not on a line or a file.`;
  return `The following comments are on the guided review "${title}" you sent: first the ${GUIDE_GLOBAL_COMMENTS_HEADING.toLowerCase()}, on the whole review, then the comments on its diffs, one section per file. ${LINE_NUMBERS_NOTE}`;
}

/**
 * A file's heading in the export: an attached file by its path; an image the
 * message's text shows by its src as written plus the message it was in, so
 * the agent knows which picture it was: `design/checkout-b.png (image in
 * your 11:22 AM message)`. When another message of `others` shows the same
 * src within the same minute, the time carries its seconds (`11:22:41 AM`),
 * and when that still ties, the message's place among them (`message 2`), so
 * two pictures never share one heading.
 */
export function exportFileLabel(
  attachment: Pick<InboxAttachmentState, 'path' | 'name' | 'ref' | 'sent_at'> & { message_id?: string; kind?: InboxAttachmentState['kind'] },
  projectRoot: string,
  others: readonly Pick<InboxAttachmentState, 'ref' | 'sent_at' | 'message_id'>[] = [],
  /** The image is in the person's own message: "(image in my … message)", never "your". */
  mine = false,
): string {
  const label = attachmentLabel(attachment, projectRoot);
  if (attachment.ref === undefined) return label;
  const whose = mine ? 'my' : 'your';
  // A sound or video the text plays: "(video in your … message)", "(sound in …)"; a picture keeps "image".
  const noun = inlineNoun(attachment.kind);
  // The agent reads these words ("in your 8:47 PM message"): its fixed en-US form, as the seconds below.
  const minute = agentWhenTime(attachment.sent_at);
  const sameRef = others.filter((o) => o.ref === attachment.ref && o.message_id !== attachment.message_id && agentWhenTime(o.sent_at) === minute);
  if (sameRef.length === 0) return `${label} (${noun} in ${whose} ${minute ? `${minute} ` : ''}message)`;
  const secondsOf = (iso: string) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  };
  const second = secondsOf(attachment.sent_at);
  const tied = sameRef.filter((o) => secondsOf(o.sent_at) === second);
  if (tied.length === 0) return `${label} (${noun} in ${whose} ${second} message)`;
  const order = [...tied, { sent_at: attachment.sent_at, message_id: attachment.message_id ?? '' }]
    .map((o) => `${o.sent_at}\0${o.message_id ?? ''}`)
    .filter((key, index, all) => all.indexOf(key) === index)
    .sort();
  const place = order.indexOf(`${attachment.sent_at}\0${attachment.message_id ?? ''}`) + 1;
  return `${label} (${noun} in ${whose} ${second} message ${place})`;
}

/** What a file a message's text shows is called in the export: a picture "image", a film "video", a recording "sound". */
function inlineNoun(kind: InboxAttachmentState['kind'] | undefined): 'image' | 'video' | 'sound' {
  const read = kind === undefined ? 'image' : readInboxAttachmentKind(kind);
  return read === 'video' ? 'video' : read === 'audio' ? 'sound' : 'image';
}

/** A comment on the text of an agent's message (approval "inbox-message-comments"), or false for any other annotation. */
export function isMessageComment(record: InboxAnnotationRecord): boolean {
  return record.message !== undefined;
}

/** A comment on a file (not a guided review's diff, not a message's text): what the file viewers list. */
export function isFileComment(record: InboxAnnotationRecord): boolean {
  return !record.guide && !record.message && !record.live;
}

/** The heading of comments on running apps (a question's prototypes), and what each section is ("this site"). */
export const LIVE_SITE_FEEDBACK_HEADING = {
  title: INBOX_LIVE_SITE_FEEDBACK_TITLE,
  intro:
    "The following feedback is on the running app your question's options named as prototypes, made on the live pages through Plannotator's local proxy, one section per prototype. Each comment names the page it was made on and the element it is on.",
  subject: 'site',
};

/**
 * Comments on running apps as the feedback text a Send carries: one section
 * per site, named for the option whose prototype it is when `names` knows it
 * (`## Prototype of "B · Total first": http://localhost:5173/checkout`), else
 * by its address (`## http://localhost:5173/ (live site)`), the entries
 * grouped by page (`### Page: /settings`) by the shared renderer in the order
 * they were made, each with the element's context block (selector, path,
 * role, name, text, a collapsed outline) as annotate's live export prints
 * it. The page is the one the store kept (`live.page_url`); a comment on the
 * whole site has none.
 */
/** The heading of the person's notes on web pages they marked in Plannotator Desktop's browser panel. */
export const BROWSER_FEEDBACK_HEADING = {
  title: INBOX_BROWSER_FEEDBACK_TITLE,
  intro:
    "The following feedback is on web pages I marked in Plannotator's browser, one section per site. Each comment names the page it was made on and the element it is on.",
  subject: 'site',
};

export function liveSiteFeedback(records: readonly InboxAnnotationRecord[], names?: PrototypeNames): string {
  const live = records.filter((record) => record.live);
  return [
    liveFeedback(live.filter((record) => record.live!.opened_by !== 'person'), LIVE_SITE_FEEDBACK_HEADING, names),
    liveFeedback(live.filter((record) => record.live!.opened_by === 'person'), BROWSER_FEEDBACK_HEADING),
  ].filter(Boolean).join('\n\n');
}

function liveFeedback(records: readonly InboxAnnotationRecord[], heading: typeof LIVE_SITE_FEEDBACK_HEADING, names?: PrototypeNames): string {
  const live = [...records].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  if (live.length === 0) return '';
  const groups = new Map<string, { annotations: Annotation[]; globalAttachments: []; blocks: Block[] }>();
  for (const record of live) {
    const named = names?.sites.get(record.live!.site_id);
    const label = named ? `${named}: ${record.live!.url}` : record.live!.opened_by === 'person' ? record.live!.url : `${record.live!.url} (live site)`;
    const group = groups.get(label) ?? { annotations: [], globalAttachments: [], blocks: [] };
    // Never a client's `exportLocation` or page: the page is the store's.
    const { exportLocation: _stored, pageUrl: _page, ...annotation } = annotationOf(record) as Annotation & { exportLocation?: unknown };
    // Comments keep the order they were made in (the exporter orders a section by offset).
    const index = group.annotations.length;
    group.annotations.push({ ...annotation, startOffset: index, endOffset: index, ...(record.live!.page_url ? { pageUrl: record.live!.page_url } : {}) } as Annotation);
    groups.set(label, group);
  }
  return exportLinkedDocAnnotations(groups, heading).trim();
}

export const MESSAGE_FEEDBACK_HEADING = {
  title: INBOX_MESSAGE_FEEDBACK_TITLE,
  intro: 'The following feedback is on the text of your messages in this thread, one section per message. Each quote is the words I selected (as shown on screen) in your message.',
  /** Added to the intro only when a comment is on a diagram part. */
  diagrams: 'A quote with a "Diagram" line under it is a part of a diagram in the message; its lines count from the top of the message.',
  /** Added to the intro only when a comment is on an element of a live html block. */
  htmlBlocks: 'A quote with an "HTML block" line under it is an element of an HTML block in the message; its lines count from the top of the message.',
};

/** Where a comment on an element of a live html block sits: "HTML block 2 in the message, lines 14–31". A malformed anchor prints none. */
export function messageHtmlBlockLocation(annotation: Annotation): string | null {
  const anchor = annotation.htmlBlockAnchor === undefined ? null : parseHtmlBlockAnchor(annotation.htmlBlockAnchor);
  if (anchor === null) return null;
  const lines = htmlBlockAnchorLines(anchor);
  return `HTML block ${anchor.index} in the message${lines ? `, ${lines}` : ''}`;
}

/** A Delete on a message's words, as plan review's export words one ("Remove this", "I don't want this in the plan."). */
export const MESSAGE_DELETION = {
  heading: 'Remove this',
  line: "I don't want this in your message.",
};

/**
 * The person's notes on their OWN earlier messages (approval "inbox-annotate-own-and-questions", words approved
 * "Yes, as written"): a section of their own, after the one on the agent's messages.
 */
export const OWN_MESSAGE_FEEDBACK = {
  title: INBOX_OWN_MESSAGE_FEEDBACK_TITLE,
  intro: 'The following are notes on what I wrote earlier in this thread, one section per message. Each quote is the words I selected in my own message.',
  /** Each message's heading (after "## "): "Feedback on my message from 9:58 AM (msg_…)". */
  label: (at: string, id: string) => `Feedback on my message${at ? ` from ${at}` : ''} (${id})`,
  /** Each note's heading: `### 1. Note on: "…"`. */
  entry: 'Note on',
} as const;

/** The person-facing name of a note on their own message in the reply box's list: "Your message, 9:58 AM". */
export const OWN_MESSAGE_COMMENT_ROW = 'Your message,';

/**
 * The line under a comment on a question's words (approval "inbox-annotate-own-and-questions", words approved "Yes,
 * as written"): which question it is in, and which choice when its words are a choice's.
 */
export const QUESTION_COMMENT_LINE = {
  question: (number: number, prompt: string) => `In question ${number}: "${prompt}"`,
  choice: (number: number, label: string) => `In question ${number}, choice "${label}":`,
} as const;

/** Text as a comparison key: no markup characters, no whitespace (a selection reads the rendered text). */
function plainKey(text: string): string {
  return text.replace(/[*_`~\\]/g, '').replace(/\s+/g, '');
}

/** One line of a question's own words, for the line under a comment: no markup, one line, cut. */
function questionWords(text: string): string {
  return cutText(text.replace(/[*_`~]/g, '').replace(/\s+/g, ' ').replace(/"/g, "'").trim(), 300);
}

const questionOwnWords = (q: IndexedQuestion) => plainKey(`${q.question.prompt} ${q.question.context ?? ''}`);
const choiceWords = (c: IndexedQuestion['question']['choices'][number]) => plainKey(`${c.label} — ${c.description ?? ''}`);

/**
 * The question a comment on a message's text is in, or null. It is the one in the comment's block; when no block
 * matches (the body was drawn otherwise), the one question whose words hold the comment's.
 */
export function questionOfComment(annotation: Pick<Annotation, 'blockId' | 'originalText'>, body: string): IndexedQuestion | null {
  const words = plainKey(annotation.originalText ?? '');
  if (words === '' || !body.includes(':::question')) return null;
  let indexed: IndexedQuestion[];
  try {
    indexed = indexQuestionBlocks(parseMarkdownToBlocks(body, { frontmatter: false }), { decisionLines: false });
  } catch {
    return null;
  }
  const candidates = indexed.filter((q) => questionOwnWords(q).includes(words) || q.question.choices.some((c) => choiceWords(c).includes(words)));
  return indexed.find((q) => q.blockId === annotation.blockId) ?? (candidates.length === 1 ? candidates[0]! : null);
}

/**
 * Where a comment on a message's text sits when it is in a question (the whole card takes comments): its line,
 * "In question 1: "<prompt>"", or "In question 1, choice "<label>":" when the words are one choice's (its label
 * or description) and not the prompt's or its context's. Null when the comment is not in a question.
 */
export function questionCommentLine(annotation: Pick<Annotation, 'blockId' | 'originalText'>, body: string): string | null {
  const question = questionOfComment(annotation, body);
  if (!question) return null;
  const words = plainKey(annotation.originalText ?? '');
  const choices = questionOwnWords(question).includes(words) ? [] : question.question.choices.filter((c) => choiceWords(c).includes(words));
  if (choices.length === 1) return QUESTION_COMMENT_LINE.choice(question.number, questionWords(choices[0]!.label));
  return QUESTION_COMMENT_LINE.question(question.number, questionWords(question.question.prompt));
}

/** The location a comment on a diagram part prints: core's line on one line, as ui's export writes it. A malformed anchor prints none. */
function messageDiagramLocation(annotation: Annotation): string | null {
  const anchor = annotation.diagramAnchor === undefined ? null : parseDiagramAnchor(annotation.diagramAnchor);
  if (anchor === null) return null;
  return cutText(diagramAnchorLocationLine(anchor).replace(/\s+/g, ' ').trim().replace(/`+/g, "'"), 600);
}

/**
 * A message comment's section heading: "Feedback on your message from 2:58 PM (msg_…)", the time in the person's own
 * time zone and always the agent's fixed en-US form (the agent reads it), whatever the person's locale.
 */
export function messageFeedbackLabel(record: Pick<InboxAnnotationRecord, 'message_id' | 'message'>): string {
  const at = record.message ? agentWhenTime(record.message.at) : '';
  return `Feedback on your message${at ? ` from ${at}` : ''} (${record.message_id})`;
}

/**
 * One comment on a message's text: "Feedback on" the words selected, then
 * the comment, every line of it quoted. The words are the rendered text, so
 * they can span paragraphs and hold anything a message can (a code block, a
 * line starting with `#`): words on one line sit inline in quotes, words on
 * several lines go in a fenced block no line of theirs can close
 * (`codeFenceFor`, as the guided-review export quotes code), so nothing in
 * them reads as a heading or leaves a fence open. A comment on a diagram part
 * has the part's label for its words, and its location line under them. A
 * comment on an element of a live html block has the element's label for its
 * words, then its block's location line and the element as Plannotator's
 * export describes one on an attached page (`elementContextExportBlock`: the
 * fenced outline, the selector and the identity lines), then the comment.
 */
function messageCommentEntry(annotation: Annotation, number: number, options: { entry?: string; question?: string | null } = {}): string {
  const words = annotation.htmlBlockAnchor != null ? htmlBlockQuote(annotation) : (annotation.originalText ?? '');
  // A Delete on the words (approval "inbox-toolbar-delete"): plan review's "Remove this", and its "I don't want this" line.
  const deletion = annotation.type === AnnotationType.DELETION;
  const label = annotation.isQuickLabel && annotation.text ? `[${annotation.text}] ` : '';
  const multiline = /[\r\n]/.test(words);
  let out = `### ${number}. ${label}${deletion ? MESSAGE_DELETION.heading : (options.entry ?? 'Feedback on')}${multiline ? ':' : `: "${words}"`}\n`;
  if (multiline) {
    const fence = codeFenceFor(words);
    out += `${fence}\n${words.replace(/\r\n?/g, '\n')}\n${fence}\n`;
  }
  const location = messageDiagramLocation(annotation);
  if (location !== null) out += `${location}\n\n`;
  const htmlBlock = messageHtmlBlockLocation(annotation);
  if (htmlBlock !== null) out += `${htmlBlock}\n${elementContextExportBlock(annotation, { includeRoute: false })}${additionalTargetsExportBlock(annotation)}\n`;
  // A comment on a question's words: which question, and which choice (approval "inbox-annotate-own-and-questions").
  if (options.question) out += `${options.question}\n`;
  // A label's words are its heading; its tip is quoted under it, as the main export writes it (#2626).
  if (annotation.isQuickLabel) out += quickLabelTipLine(annotation);
  else if (annotation.text) out += `${annotation.text.split(/\r\n|\r|\n/).map((line) => `> ${line}`).join('\n')}\n`;
  else if (deletion) out += `> ${MESSAGE_DELETION.line}\n`;
  out += pictureLines(annotation);
  return `${out}\n`;
}

/** Comments in the order their words come in the message: by block, then by where in it. */
function compareInMessage(a: Annotation, b: Annotation): number {
  return String(a.blockId ?? '').localeCompare(String(b.blockId ?? ''), undefined, { numeric: true }) || (a.startOffset ?? 0) - (b.startOffset ?? 0);
}

/**
 * The comments on the text of agents' messages, as the feedback text a Send
 * carries (approval "inbox-message-comments"): one section per message,
 * oldest message first, under "Feedback on your message from <time> (<id>)",
 * each comment quoting the words selected, then the comment. No line
 * numbers: the words are what find the place.
 */
export function messageFeedback(
  records: readonly InboxAnnotationRecord[],
  options: {
    /** The person's own messages: their notes go in a section of their own (approval "inbox-annotate-own-and-questions"). */
    personMessageIds?: ReadonlySet<string>;
    /** Each message's body by id: a comment on a question's words names the question (and the choice). */
    bodies?: ReadonlyMap<string, string>;
  } = {},
): string {
  const messages = records.filter((record) => record.message);
  if (messages.length === 0) return '';
  const byMessage = new Map<string, { at: string; annotations: Annotation[] }>();
  for (const record of messages) {
    const entry = byMessage.get(record.message_id) ?? { at: record.message!.at, annotations: [] };
    entry.annotations.push(annotationOf(record));
    byMessage.set(record.message_id, entry);
  }
  const ordered = [...byMessage].sort(([idA, a], [idB, b]) => a.at.localeCompare(b.at) || idA.localeCompare(idB));
  const mine = (id: string) => options.personMessageIds?.has(id) === true;
  const theirs = ordered.filter(([id]) => !mine(id));
  const own = ordered.filter(([id]) => mine(id));
  const sections: string[] = [];
  if (theirs.length > 0) {
    const onDiagrams = theirs.some(([, entry]) => entry.annotations.some((annotation) => messageDiagramLocation(annotation) !== null));
    const onHtmlBlocks = theirs.some(([, entry]) => entry.annotations.some((annotation) => messageHtmlBlockLocation(annotation) !== null));
    let out = `# ${MESSAGE_FEEDBACK_HEADING.title}\n\n${MESSAGE_FEEDBACK_HEADING.intro}${onDiagrams ? ` ${MESSAGE_FEEDBACK_HEADING.diagrams}` : ''}${onHtmlBlocks ? ` ${MESSAGE_FEEDBACK_HEADING.htmlBlocks}` : ''}\n\n`;
    for (const [id, entry] of theirs) {
      const list = [...entry.annotations].sort(compareInMessage);
      const body = options.bodies?.get(id);
      out += `## ${messageFeedbackLabel({ message_id: id, message: { at: entry.at } })}\n\n`;
      out += `I've reviewed this message and have ${list.length} piece${list.length === 1 ? '' : 's'} of feedback:\n\n`;
      list.forEach((annotation, index) => {
        // A comment on a plan's key decision names the decision, as one in a question names the question.
        out += messageCommentEntry(annotation, index + 1, { question: body === undefined ? null : (questionCommentLine(annotation, body) ?? planDecisionCommentLine(annotation, body)) });
      });
    }
    sections.push(`${out}---`);
  }
  if (own.length > 0) {
    let out = `# ${OWN_MESSAGE_FEEDBACK.title}\n\n${OWN_MESSAGE_FEEDBACK.intro}\n\n`;
    for (const [id, entry] of own) {
      const at = agentWhenTime(entry.at);
      out += `## ${OWN_MESSAGE_FEEDBACK.label(at, id)}\n\n`;
      [...entry.annotations].sort(compareInMessage).forEach((annotation, index) => {
        out += messageCommentEntry(annotation, index + 1, { entry: OWN_MESSAGE_FEEDBACK.entry });
      });
    }
    sections.push(`${out}---`);
  }
  return sections.join('\n\n');
}

export const ATTACHMENT_FEEDBACK_HEADING = {
  title: INBOX_ATTACHMENT_FEEDBACK_TITLE,
  intro: 'The following feedback is on the files you attached, one section per file and version.',
};

/**
 * What a file's heading in the export adds when the comments are on a version
 * that was sent rather than the file as it is now. The thread reads them back
 * to link the heading in the person's sent reply (replyFileLinks.ts).
 */
export const SENT_VERSION_SUFFIX = {
  /** An image the store captured the first time the thread was read. */
  firstSaw: ' (the version I first saw)',
  /** An image in the person's own message. */
  mine: ' (the version I sent)',
  yours: ' (the version you sent)',
} as const;

/** The same heading when the feedback covers an image your message's text showed. */
export const ATTACHMENT_AND_IMAGE_FEEDBACK_HEADING = {
  title: ATTACHMENT_FEEDBACK_HEADING.title,
  intro: 'The following feedback is on the files you attached and the images your messages showed, one section per file and version.',
};

/**
 * The heading's intro for the files a message's text shows, by what they are: pictures only keep
 * ATTACHMENT_AND_IMAGE_FEEDBACK_HEADING as it was; with a video or a sound, only the kinds there are ("the images and
 * videos your messages showed", "the videos and sounds your messages showed or played").
 */
function inlineFeedbackHeading(nouns: ReadonlySet<'image' | 'video' | 'sound'>): typeof ATTACHMENT_AND_IMAGE_FEEDBACK_HEADING {
  if (!nouns.has('video') && !nouns.has('sound')) return ATTACHMENT_AND_IMAGE_FEEDBACK_HEADING;
  const names = (['image', 'video', 'sound'] as const).filter((noun) => nouns.has(noun)).map((noun) => `${noun}s`);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const verb = nouns.has('image') || nouns.has('video') ? (nouns.has('sound') ? 'showed or played' : 'showed') : 'played';
  return { title: ATTACHMENT_FEEDBACK_HEADING.title, intro: `The following feedback is on the files you attached and the ${list} your messages ${verb}, one section per file and version.` };
}

/** An export copy that says which pin or area it is, over its Image: and Point: lines. */
const withMark = (annotation: Annotation, mark: string | undefined): Annotation => (mark ? ({ ...annotation, exportLocation: mark } as Annotation) : annotation);

/**
 * The feedback text a Send carries after the picks: the comments on the text
 * of agents' messages (`messageFeedback`), then Plannotator's export of the
 * files' annotations (the same entry renderer `exportAnnotations` uses), one
 * section per file and version, then the comments on guided reviews' diffs
 * (`guideFeedback`). `texts` holds each version's text, keyed
 * `<attachment id>\0<version>`, so line numbers name the lines the person read.
 */
export function attachmentFeedback(
  records: readonly InboxAnnotationRecord[],
  attachments: readonly InboxAttachmentState[],
  texts: ReadonlyMap<string, string>,
  projectRoot: string,
  /** The person's own messages (their images are named "image in my … message"). */
  options: {
    personMessageIds?: ReadonlySet<string>;
    /** Each message's body by id: a comment on a question's words names the question and the choice (`questionCommentLine`). */
    messageBodies?: ReadonlyMap<string, string>;
    /**
     * The names of the agents a comment tags with `@` (approval "inbox-tag-agents"): the export marks
     * which comment carried a tag ("Tagged Pi"). Absent: tags are not named.
     */
    tagNames?: (ids: readonly string[]) => string[];
    /**
     * The names of the thread's prototypes (prototypes.ts `prototypeNames`): a comment on one is filed under the
     * option it shows ("Prototype of "B · Total first": proto/b.html"), not only its address. Absent: by address.
     */
    prototypeNames?: PrototypeNames;
    /** All of the thread's waiting comments, where `records` are some of them: the numbers on a picture count every one. */
    all?: readonly InboxAnnotationRecord[];
  } = {},
): string {
  if (records.length === 0) return '';
  const messages = messageFeedback(records, { personMessageIds: options.personMessageIds, bodies: options.messageBodies });
  const marks = pictureMarks(options.all ?? records);
  const inlineNouns = new Set<'image' | 'video' | 'sound'>();
  const groups = new Map<string, { annotations: Annotation[]; markdown?: string; blocks: Block[]; video?: { durationMs?: number; film: boolean } }>();
  for (const record of records) {
    // Comments on a guided review's diff go in their own section, after the files'; a message's text has its own, before them.
    if (record.guide || record.message || record.live) continue;
    const attachment = attachments.find((a) => a.id === record.attachment_id) ?? attachments.find((a) => a.path === record.path);
    const sent = record.version !== 'current';
    if (!attachment) {
      // A file the caller does not list (an image a message shows, on a phone app older than
      // `inline_images`): its comment still rides the Send, under the path it was made on.
      const label = `${record.path}${sent ? SENT_VERSION_SUFFIX.yours : ''}`;
      const group = groups.get(label) ?? { annotations: [], blocks: [] };
      groups.set(label, group);
      const { exportLocation: _dropped, ...annotation } = annotationOf(record) as Annotation & { exportLocation?: unknown };
      group.annotations.push(withPictureFiles(withMark(annotation as Annotation, marks.get(record.id))));
      continue;
    }
    if (attachment.ref !== undefined) inlineNouns.add(inlineNoun(attachment.kind));
    const mine = attachment.ref !== undefined && options.personMessageIds?.has(attachment.message_id) === true;
    const sentLabel = attachment.captured === 'on_open' ? SENT_VERSION_SUFFIX.firstSaw : mine ? SENT_VERSION_SUFFIX.mine : SENT_VERSION_SUFFIX.yours;
    const fileLabel = `${exportFileLabel(attachment, projectRoot, attachments, mine)}${sent ? sentLabel : ''}`;
    const prototype = options.prototypeNames?.attachments.get(attachment.id);
    const label = prototype ? `${prototype}: ${fileLabel}` : fileLabel;
    let group = groups.get(label);
    if (!group) {
      const text = texts.get(`${attachment.id}\0${record.version}`) ?? '';
      // Code comments name their own lines; an image has no lines.
      const kind = readInboxAttachmentKind(attachment.kind);
      group = {
        annotations: [],
        blocks: kind === 'code' ? [] : attachmentBlocks(kind, text, attachment.name),
        // A video's or a recording's comments are at moments.
        ...(kind === 'video' || kind === 'audio' ? { video: { durationMs: attachment.duration_ms, film: kind === 'video' } } : {}),
      };
      groups.set(label, group);
    }
    // Never a client's `exportLocation` (a record from before the store dropped it): only the line computed below prints.
    const { exportLocation: _stored, ...annotation } = annotationOf(record) as Annotation & { exportLocation?: unknown };
    // A box on a picture names the picture as the agent knows it (the exporter prints its Image: and Region: lines).
    const region = annotation.imageRegion ? { ...annotation.imageRegion, src: attachmentLabel(attachment, projectRoot) } : null;
    group.annotations.push(withPictureFiles(withMark((region ? { ...annotation, imageRegion: region } : annotation) as Annotation, marks.get(record.id))));
  }
  for (const group of groups.values()) {
    const code = codeCommentBlocks(group.annotations);
    if (code.length > 0) group.blocks = [...group.blocks, ...code];
    // A video's (and a recording's) comments go by the moment they are at, each with its "At 1:42 (102.4 s of 7:41)" line.
    // Export copies only: the exporter orders same-block entries by offset, and prints `exportLocation`.
    if (group.video) {
      const durationMs = group.video.durationMs;
      group.annotations = [...group.annotations].sort(compareVideoTimes).map((annotation, index) => {
        const time = readInboxVideoTime(annotation);
        return { ...annotation, startOffset: index, endOffset: index, ...(time !== null ? { exportLocation: `${videoLocationLine(time, durationMs, inboxVideoMarkOf(annotation), readInboxVideoEnd(annotation))}${group.video!.film ? stretchFramesMissing(annotation) : ''}` } : {}) } as Annotation;
      });
    }
  }
  // A comment that tags agents says so under its heading, after a video's moment (export copies only).
  if (options.tagNames) {
    for (const group of groups.values()) {
      group.annotations = group.annotations.map((annotation) => {
        const ids = Array.isArray(annotation.mentions) ? annotation.mentions : [];
        const names = ids.length > 0 ? options.tagNames!(ids) : [];
        if (names.length === 0) return annotation;
        const line = `Tagged ${names.join(', ')}: this comment sends the reply to ${names.length === 1 ? 'it' : 'them'} too.`;
        const before = (annotation as Annotation & { exportLocation?: string }).exportLocation;
        return { ...annotation, exportLocation: before ? `${before} · ${line}` : line } as Annotation;
      });
    }
  }
  const entries = new Map([...groups].map(([label, group]) => [label, { annotations: group.annotations, globalAttachments: [], blocks: group.blocks }]));
  const files = records.some(isFileComment) ? exportLinkedDocAnnotations(entries, inlineNouns.size > 0 ? inlineFeedbackHeading(inlineNouns) : ATTACHMENT_FEEDBACK_HEADING).trim() : '';
  return [messages, files, liveSiteFeedback(records, options.prototypeNames), guideFeedback(records)].filter(Boolean).join('\n\n');
}

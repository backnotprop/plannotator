/**
 * Plannotator Inbox: artifacts the person pinned (approval
 * "inbox-artifact-stars", .product/approved/inbox-artifact-stars/; the word
 * is Pin). A pin marks one artifact of one thread, so the person can come
 * back to it: the thread's Artifacts grid shows its pinned artifacts first
 * ("Pinned N"), and the Artifacts wall (the sidebar's Artifacts row) can show
 * only the pinned ones. Kept per person on the server, in
 * `inbox/artifact-pins.json`, outside the event log (shared/inbox/artifact-pins.ts),
 * so every window and phone of the person sees the same pins and agents never do.
 *
 * Not the sidebar's thread pins (`pins.json`, "Starred" threads): a different file,
 * different routes and different names, so the two never mix.
 *
 * Pure: the wire types, the Wall's types, and the one rule both the server and the window use to name a
 * thread's artifacts (`inboxThreadArtifactRefs`, the same keys as packages/inbox/artifacts.ts `artifactKey`).
 */

import { isPersonAuthor } from "./inbox-author";
import type { InboxAttachment, InboxAttachmentKind, InboxAttachmentState, InboxInlineImage } from "./inbox-attachments";
import { readInboxAttachmentKind, readInboxDiagramId } from "./inbox-attachments";
import type { InboxAuthor, InboxGuideRef } from "./inbox-types";
import type { InboxArtifactRowMark } from "./inbox-artifact-marks";
import { inboxHtmlArtifactKey, inboxMessageHtmlBlocks, type InboxHtmlBlock } from "./inbox-html-blocks";

/** One pinned artifact: its key (an attachment id, `guide:<message id>`, or `html:<message id>:<hash>`), its thread, and when it was pinned. */
export interface InboxArtifactPin {
  key: string;
  thread_id: string;
  pinned_at: string;
  /** The linked machine that keeps it (its thread's own), in the merged read (`?machines=1`); absent for this Inbox's own. */
  machine?: string;
}

/** The Wall's type chips. */
export const INBOX_ARTIFACT_TYPES = ["images", "videos", "pages", "documents", "other"] as const;
export type InboxArtifactType = (typeof INBOX_ARTIFACT_TYPES)[number];

export function inboxArtifactTypeOf(kind: InboxAttachmentKind | "guide"): InboxArtifactType {
  if (kind === "guide") return "documents";
  const k = readInboxAttachmentKind(kind);
  if (k === "image") return "images";
  if (k === "video") return "videos";
  if (k === "html") return "pages";
  if (k === "file" || k === "audio") return "other";
  return "documents";
}

/** The key of a guided review: one per message that carries one. */
export function inboxGuideArtifactKey(messageId: string): string {
  return `guide:${messageId}`;
}

/** What a thread's artifact is made of, as the store holds it. */
export interface InboxArtifactRef<M> {
  key: string;
  /** Every send of the same diagram, or of a file attached again, in this thread (`inboxArtifactEditions`), first send first. */
  revisionKeys?: readonly string[];
  message: M;
  /** A file (an attachment or an image the text shows); null for a guided review and an html block. */
  attachment: InboxAttachment | null;
  /** An image the message's text shows (`inline_images`), or an html block (always in the text). */
  inline: boolean;
  guide: InboxGuideRef | null;
  /** A live html block of an agent's text (inbox-html-blocks.ts): not a file. */
  html: InboxHtmlBlock | null;
  /** The attached twin's id when the same file is also shown in the text (one artifact): a pin under it is this one's. */
  also: readonly string[];
}

/** The messages whose html blocks are artifacts: an agent's (the person's own text is theirs, and quotes what it answers). */
export function inboxHtmlBlocksOf(message: { body?: string | null; author?: { kind: string } | null }): readonly InboxHtmlBlock[] {
  return message.author?.kind === "agent" && typeof message.body === "string" ? inboxMessageHtmlBlocks(message.body) : [];
}

/** Group revisions in reading order. A path is evidence within a session; a verified file on a known host survives an agent restart or rename. */
export function inboxDiagramRevisions(entries: readonly {attachment: InboxAttachment; author?: InboxAuthor}[]) {
  type Family = { ids: string[]; path: string; file?: string };
  const byPath = new Map<string, Family>();
  const byFile = new Map<string, Family>();
  const families = new Set<Family>();
  for (const {attachment, author} of entries) {
    const diagram = readInboxDiagramId(attachment.diagram_id);
    if (attachment.kind !== "plannotator-diagram" || !diagram || !attachment.path || !author) continue;
    if (author.kind === "agent" && !author.session) continue;
    const sender = isPersonAuthor(author) ? ["person"] : ["agent", author.host, author.session];
    const path = JSON.stringify([sender, diagram, attachment.path]);
    const fileOwner = author.kind === "agent" && author.host ? ["agent", author.host] : sender;
    const file = attachment.diagram_file_id && /^[a-f0-9]{64}$/.test(attachment.diagram_file_id)
      ? JSON.stringify([fileOwner, diagram, attachment.diagram_file_id]) : undefined;
    const family: Family = (file && byFile.get(file)) || byPath.get(path) || { ids: [], path, file };
    if (family.path !== path && byPath.get(family.path) === family) byPath.delete(family.path);
    if (family.file && family.file !== file && byFile.get(family.file) === family) byFile.delete(family.file);
    family.ids.push(attachment.id);
    family.path = path;
    family.file = file;
    byPath.set(path, family);
    if (file) byFile.set(file, family);
    families.add(family);
  }
  const byAttachment = new Map<string, readonly string[]>();
  for (const {ids} of families) {
    if (ids.length > 1) for (const id of ids) byAttachment.set(id, ids);
  }
  return byAttachment;
}

/**
 * The editions of one artifact, in reading order, by each of their ids: a diagram's revisions (`inboxDiagramRevisions`),
 * and a file attached again by a later message (#4108), the same path on disk: agents re-send a plan or a mock as it
 * changes. An image a message's text shows is not folded this way (`inline`).
 */
export function inboxArtifactEditions(entries: readonly {attachment: InboxAttachment; author?: InboxAuthor; inline: boolean}[], ends: ReadonlySet<string> = new Set()) {
  const editions = new Map(inboxDiagramRevisions(entries));
  const byPath = new Map<string, string[]>();
  for (const {attachment, inline} of entries) {
    if (inline || attachment.kind === "plannotator-diagram" || !attachment.path) continue;
    const ids = byPath.get(attachment.path) ?? [];
    ids.push(attachment.id);
    byPath.set(attachment.path, ids);
  }
  for (const ids of byPath.values()) {
    if (ids.length > 1) for (const id of ids) editions.set(id, ids);
  }
  if (ends.size === 0) return editions;
  // A send that ends an artifact (its trash: core inbox-artifact-marks.ts `cut`) ends its family: a later send of the file is a new artifact.
  const split = new Map<string, readonly string[]>();
  for (const family of new Set(editions.values())) {
    let part: string[] = [];
    for (const [at, id] of family.entries()) {
      part.push(id);
      if (!ends.has(id) && at < family.length - 1) continue;
      if (part.length > 1) for (const each of part) split.set(each, part);
      part = [];
    }
  }
  return split;
}

/**
 * A thread's artifacts in reading order, as the window's Artifacts grid counts
 * them (packages/inbox/artifacts.ts `threadArtifacts`): message by message,
 * the images its text shows, then the live html blocks of an agent's text,
 * then its attached files, then its guided review.
 * An image both shown and attached (the same path, the same message) is one
 * artifact under the shown image's id, the attached record's id in `also`: a
 * pin made under that id (before a read captured the shown copy) is this
 * artifact's pin (the store moves it to `key`). A key that appears twice is kept once.
 * A diagram's revisions and a file attached again are one artifact (`inboxArtifactEditions`): the newest send, under
 * the first send's key, every send in `revisionKeys`.
 */
export function inboxThreadArtifactRefs<
  M extends { id: string; body?: string | null; author?: InboxAuthor | null; attachments?: readonly InboxAttachment[] | null; inline_images?: readonly InboxInlineImage[] | null; guide?: InboxGuideRef | null },
>(messages: readonly M[], ends?: ReadonlySet<string>): InboxArtifactRef<M>[] {
  const out: InboxArtifactRef<M>[] = [];
  const placed = new Set<string>();
  for (const message of messages) {
    const shown: { path: string; also: string[] }[] = [];
    for (const image of message.inline_images ?? []) {
      if (placed.has(image.id)) continue;
      placed.add(image.id);
      const also: string[] = [];
      shown.push({ path: image.path, also });
      out.push({ key: image.id, message, attachment: image, inline: true, guide: null, html: null, also });
    }
    for (const html of inboxHtmlBlocksOf(message)) {
      const key = inboxHtmlArtifactKey(message.id, html.hash);
      if (placed.has(key)) continue;
      placed.add(key);
      out.push({ key, message, attachment: null, inline: true, guide: null, html, also: [] });
    }
    for (const attachment of message.attachments ?? []) {
      if (placed.has(attachment.id)) continue;
      placed.add(attachment.id);
      const twin = shown.find((image) => image.path === attachment.path);
      if (twin) {
        twin.also.push(attachment.id);
        continue;
      }
      out.push({ key: attachment.id, message, attachment, inline: false, guide: null, html: null, also: [] });
    }
    if (message.guide) out.push({ key: inboxGuideArtifactKey(message.id), message, attachment: null, inline: false, guide: message.guide, html: null, also: [] });
  }
  const revisions = inboxArtifactEditions(out.flatMap((ref) => ref.attachment ? [{ attachment: ref.attachment, author: ref.message.author ?? undefined, inline: ref.inline }] : []), ends);
  return out.flatMap((ref) => {
    const family = revisions.get(ref.key);
    if (!family) return [ref];
    return ref.key === family.at(-1) ? [{ ...ref, key: family[0]!, revisionKeys: family }] : [];
  });
}

/** A row of the Wall (`GET /api/inbox/artifacts`): one artifact, its thread, its message, and its pin. */
export interface InboxArtifactRow {
  key: string;
  thread_id: string;
  /** The thread's name as the list shows it (`thread_name`, else the subject). */
  thread_title: string;
  project: { id: string; name: string };
  /** The message it came in. */
  message_id: string;
  at: string;
  author: InboxAuthor;
  type: InboxArtifactType;
  /** A file: the attachment as the window reads it (`/threads/:id/attachments`), `inline` for an image the text shows. */
  attachment: InboxAttachmentState | null;
  inline: boolean;
  guide: InboxGuideRef | null;
  /** A live html block of the message's text (`attachment` and `guide` null): its heading and size. Absent from an older Inbox. */
  html?: InboxArtifactHtml | null;
  /** Archived thread (resolved, no agent message since). */
  archived: boolean;
  /** When the person pinned it, or null. */
  pinned_at: string | null;
  /** Key, archived, trash (inbox-artifact-marks.ts). Absent from an Inbox before them: it offers no Trash. */
  mark?: InboxArtifactRowMark;
  /** The linked machine its thread lives on, in the merged read (`?machines=1`); absent for this Inbox's own. */
  machine?: string;
}

/** What the Wall's row says of an html block: the page's first heading (null: none) and its source's size in bytes. */
export interface InboxArtifactHtml {
  title: string | null;
  size: number;
}

/** The Wall's page (`GET /api/inbox/artifacts`). */
export interface InboxArtifactsPage {
  artifacts: InboxArtifactRow[];
  /** The next page's `cursor`, or null at the end. */
  next_cursor: string | null;
  /** Every artifact the filters match (every page). */
  total: number;
  /** The counts the filter bar shows, under the same `archived` and `type`: all, and pinned. Per type: under the same `archived` and `pinned`. */
  counts: { all: number; pinned: number; types: Record<InboxArtifactType, number> };
}

/** The Wall's page size: the default and the most one read takes. */
export const INBOX_ARTIFACTS_PAGE = 60;
export const INBOX_ARTIFACTS_PAGE_MAX = 200;
/** At most this many thread ids in the Wall read's `threads=` (a coordinator's newest; the address stays under the server's 16 KB line). */
export const INBOX_ARTIFACTS_THREADS_MAX = 300;

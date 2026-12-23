/**
 * The message's other files, as a Decision mode card counts them (the owner, 2026-11-29: "Almost on every decision
 * mode card, there's all these … attachments, they're just bombarded"; 2026-12-01, "One quiet line": no file chips,
 * one line such as "51 files in this message" that opens the thread at that message).
 *
 * A card counts its own message's files and nothing else (the decision carries no other: shared store
 * `openDecisions`). Each file once: the same file on disk attached twice is one file, as the thread's artifacts count
 * it (artifacts.ts `threadArtifacts`, by path). What the question already draws in place is not counted: its
 * `Shows:` file, a picture choice, a `Prototype:` page (the block's or a choice's), matched the way the card's own
 * links match an attachment (links.ts `attachmentForLink`).
 *
 * Pure: no DOM, no fetch.
 */
import type { InboxAttachment, InboxDecision } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { attachmentForLink } from '../links';

export type DecisionCardFile = InboxDecision['pictures']['attachments'][number];

/** The card's one line for `count` other files: null for none, so the card draws nothing. */
export function cardFilesLine(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? '1 file in this message' : `${formatCount(count)} files in this message`;
}

/** Where the question's relative srcs start: the project root and the folder the agent sent from (links.ts). */
export interface DecisionCardPlace {
  root?: string | null;
  base?: string | null;
  /** What the card brings from around the block (core inbox-question-alone.ts): drawn in place too. */
  around?: readonly string[];
}

/** The srcs the question draws in place: its `Shows:` lines, its picture choices, its `Prototype:` pages. */
export function drawnInPlace(question: InboxDecision['question']): string[] {
  return [
    question.shows?.src,
    // Every thing to look at: the card lists them, so they are not counted again.
    ...(question.looks ?? []).map((look) => look.src),
    question.prototype?.target,
    ...(question.choices ?? []).flatMap((choice) => [choice.image?.src, choice.prototype?.target]),
  ].filter((src): src is string => typeof src === 'string' && src.trim() !== '');
}

export function decisionCardFiles(decision: Pick<InboxDecision, 'question' | 'pictures'>, place: DecisionCardPlace = {}): DecisionCardFile[] {
  const all = decision.pictures.attachments;
  // The same file on disk: its real path (an older Inbox sends no paths: each record is its own file).
  const keyOf = (file: DecisionCardFile) => (file.paths?.[0] ? `path:${file.paths[0]}` : `id:${file.attachment_id}`);
  // One record per file, so a bare name still names the one file when it was attached twice.
  const linkable = all
    .filter((file, i) => !!file.paths?.[0] && all.findIndex((f) => f.paths?.[0] === file.paths![0]) === i)
    .map((file) => ({ id: file.attachment_id, path: file.paths![0]!, named_path: file.paths![1], name: file.name, kind: file.kind as InboxAttachment['kind'] }));
  // Shown in place: every record of that file, so a second copy of it is not left as a chip.
  const seen = new Set<string>();
  for (const src of [...drawnInPlace(decision.question), ...(place.around ?? [])]) {
    const hit = attachmentForLink(src, { attachments: linkable, root: place.root ?? '', base: place.base ?? null });
    const file = hit ? all.find((f) => f.attachment_id === hit.id) : undefined;
    if (file) seen.add(keyOf(file));
  }
  const out: DecisionCardFile[] = [];
  for (const file of all) {
    const key = keyOf(file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

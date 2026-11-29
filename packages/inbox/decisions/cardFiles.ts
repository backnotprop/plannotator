/**
 * The files a Decision mode card lists under its question (the owner, 2026-11-29: "Almost on every decision mode
 * card, there's all these … attachments, they're just bombarded").
 *
 * A card lists its own message's files and nothing else (the decision carries no other: shared store
 * `openDecisions`). Each file once: the same file on disk attached twice is one chip, as the thread's artifacts count
 * it (artifacts.ts `threadArtifacts`, by path). What the question already draws in place is not listed again: its
 * `Shows:` file, a picture choice, a `Prototype:` page (the block's or a choice's), matched the way the card's own
 * links match an attachment (links.ts `attachmentForLink`). A message with many files shows the first few, the rest
 * behind "Show N more" (the words of Combine's list, CombineDialog.tsx).
 *
 * Pure: no DOM, no fetch.
 */
import type { InboxAttachment, InboxDecision } from '@plannotator/core/inbox-types';
import { attachmentForLink } from '../links';

export type DecisionCardFile = InboxDecision['pictures']['attachments'][number];

/** Up to this many files a card shows them all; past it, the first `CARD_FILES_FIRST` and "Show N more". */
export const CARD_FILES_ALL_UP_TO = 6;
export const CARD_FILES_FIRST = 4;

/** How many of a card's `count` files show before "Show N more" (all of a few; never "Show 1 more"). */
export function cardFilesShown(count: number): number {
  return count <= CARD_FILES_ALL_UP_TO ? count : CARD_FILES_FIRST;
}

/** Where the question's relative srcs start: the project root and the folder the agent sent from (links.ts). */
export interface DecisionCardPlace {
  root?: string | null;
  base?: string | null;
}

/** The srcs the question draws in place: its `Shows:`, its picture choices, its `Prototype:` pages. */
function drawnInPlace(question: InboxDecision['question']): string[] {
  return [
    question.shows?.src,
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
  for (const src of drawnInPlace(decision.question)) {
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

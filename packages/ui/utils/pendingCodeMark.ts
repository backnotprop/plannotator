/**
 * A highlight inside a `<code>` element, kept by its text so it survives a
 * syntax highlight swap.
 *
 * `applyHighlight` writes the colours by REPLACING the `<code>` element's
 * children: on a cold load the plain text is drawn first and the token spans
 * land when the grammar is attached (a palette change swaps them again). A
 * highlight's marks are children of that element, so the swap takes them
 * away: a selection waiting in the comment box lost its highlight, and the
 * comment saved from it found no block (empty block id, offset 0). The mark
 * below is measured while the marks are there (block id and text offsets
 * inside the code), and `repaintCodeMark` paints the same highlight id over
 * the same text after the swap.
 */
import type Highlighter from '@plannotator/web-highlighter';

export interface CodeMark {
  id: string;
  blockId: string;
  /** Text offsets inside the `<code>` element's text. */
  start: number;
  end: number;
  /** The code's text between the offsets, to tell a swap that changed the code. */
  text: string;
  /** A mark as last painted: its classes (comment, deletion, draft, focused) go onto the new marks. */
  first: HTMLElement;
}

const textBefore = (code: Element, node: Node, after: boolean): number => {
  const range = document.createRange();
  range.setStart(code, 0);
  if (after) range.setEndAfter(node);
  else range.setEndBefore(node);
  return range.toString().length;
};

/** Where the marks of highlight `id` sit in their `<code>`, or null when they are not all inside one. */
export function measureCodeMark(highlighter: Highlighter, id: string): CodeMark | null {
  let doms: HTMLElement[] = [];
  try {
    doms = highlighter.getDoms(id) ?? [];
  } catch {
    return null;
  }
  const first = doms[0];
  const last = doms[doms.length - 1];
  const code = first?.closest('code');
  if (!first || !last || !code || !code.contains(last)) return null;
  const blockId = code.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
  if (!blockId) return null;
  try {
    const start = textBefore(code, first, false);
    const end = textBefore(code, last, true);
    const text = (code.textContent ?? '').slice(start, end);
    return end > start ? { id, blockId, start, end, text, first } : null;
  } catch {
    return null;
  }
}

/**
 * After a swap wrote `codeEl`, paint `mark` again under its own id when it was
 * in this block and is gone. Returns the new marks, or null when nothing was
 * painted (another block, still there, or the code's text changed).
 */
export function repaintCodeMark(
  highlighter: Highlighter,
  root: HTMLElement,
  codeEl: HTMLElement,
  mark: CodeMark,
): HTMLElement[] | null {
  if (codeEl.closest<HTMLElement>('[data-block-id]')?.dataset.blockId !== mark.blockId) return null;
  if ((codeEl.textContent ?? '').slice(mark.start, mark.end) !== mark.text) return null;
  if (highlighter.getDoms(mark.id).length > 0) return null;
  const tag = codeEl.tagName;
  const index = Array.prototype.indexOf.call(root.getElementsByTagName(tag), codeEl);
  if (index < 0) return null;
  // Positions relative to the code element itself, measured now, so the
  // painter resolves them against the new token spans. A store paint keeps
  // the id and is not a new selection (the CREATE handlers skip 'from-store').
  highlighter.fromStore(
    { parentTagName: tag, parentIndex: index, textOffset: mark.start },
    { parentTagName: tag, parentIndex: index, textOffset: mark.end },
    mark.text,
    mark.id,
  );
  const doms = highlighter.getDoms(mark.id);
  if (doms.length === 0) return null;
  const classes = mark.first.className;
  if (classes) for (const dom of doms) dom.className = classes;
  mark.first = doms[0]!;
  return doms;
}

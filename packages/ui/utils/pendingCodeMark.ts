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

/**
 * Where the marks of highlight `id` sit, one entry per `<code>` holding some
 * of them. A highlight that crosses into or out of code gets an entry for
 * each code part; its marks outside code are not touched by a swap.
 */
export function measureCodeMarks(highlighter: Highlighter, id: string): CodeMark[] {
  const byCode = new Map<Element, HTMLElement[]>();
  try {
    for (const dom of highlighter.getDoms(id) ?? []) {
      const code = dom.closest('code');
      if (code) byCode.set(code, [...(byCode.get(code) ?? []), dom]);
    }
  } catch {
    return [];
  }
  const marks: CodeMark[] = [];
  for (const [code, doms] of byCode) {
    const blockId = code.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    const first = doms[0]!;
    if (!blockId) continue;
    try {
      const start = textBefore(code, first, false);
      const end = textBefore(code, doms[doms.length - 1]!, true);
      const text = (code.textContent ?? '').slice(start, end);
      if (end > start) marks.push({ id, blockId, start, end, text, first });
    } catch {}
  }
  return marks;
}

/**
 * After a swap wrote `codeEl`, paint `mark` again under its own id when it was
 * in this block and is gone. Returns all the highlight's marks, or null when
 * nothing was painted (another block, still there, or the code's text changed).
 */
export function repaintCodeMark(
  highlighter: Highlighter,
  root: HTMLElement,
  codeEl: HTMLElement,
  mark: CodeMark,
): HTMLElement[] | null {
  if (codeEl.closest<HTMLElement>('[data-block-id]')?.dataset.blockId !== mark.blockId) return null;
  if ((codeEl.textContent ?? '').slice(mark.start, mark.end) !== mark.text) return null;
  if (highlighter.getDoms(mark.id).some((dom) => codeEl.contains(dom))) return null;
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
  const painted = doms.filter((dom) => codeEl.contains(dom));
  if (painted.length === 0) return null;
  const classes = mark.first.className;
  if (classes) for (const dom of painted) dom.className = classes;
  mark.first = painted[0]!;
  return doms;
}

/**
 * The GFM footnote rules the block splitter (`./markdown-blocks`) needs: what
 * a definition line is, how labels match, and which `[^label]:` lines the
 * document cites (only those become notes). Pure. `@plannotator/ui/utils/footnotes`
 * re-exports these and adds the drawing side (numbering, the notes list).
 */
import type { Block } from './markdown-blocks';

/** A definition's first line: up to three spaces, `[^label]:`. */
export const FOOTNOTE_DEF_RE = /^ {0,3}\[\^([^\]\s]{1,64})\]:/;

/** Labels match without regard to case, as GFM's do. */
export const footnoteKey = (label: string): string => label.toLowerCase();

/** A continuation line of a definition: indented four spaces or a tab. */
export const FOOTNOTE_INDENTED_RE = /^(?: {4}|\t)/;

const CODE_SPAN = /(`+)[\s\S]*?\1/g;

/** A link or image whose label is not itself a reference, one level of brackets deep: `[see [^1]](u)`. */
const LINK_SPAN = /!?\[(?!\^)(?:[^\[\]]|\[[^\[\]]*\])*\]\([^)]*\)/g;
/** A reference the way `InlineMarkdown` draws one: not escaped (`\[^1]` is text). */
const CITED_REF = /(?<!\\)\[\^([^\]\s]{1,64})\]/g;

/**
 * Labels cited in a block's text, in order: what `InlineMarkdown` draws as
 * a reference. Code spans, link and image labels (`[see [^1]](u)`),
 * escaped `\[^1]` and a definition's own marker are not citations.
 */
export function referencedFootnoteKeys(text: string, out: string[]): void {
  if (!text.includes('[^')) return;
  let prose = text.includes('`') ? text.replace(CODE_SPAN, '') : text;
  if (prose.includes('](')) prose = prose.replace(LINK_SPAN, ' ');
  for (const line of prose.split('\n')) {
    for (const m of line.replace(FOOTNOTE_DEF_RE, '').matchAll(CITED_REF)) out.push(footnoteKey(m[1]));
  }
}

/** The block types whose text can cite a note. */
export const FOOTNOTE_SCANNED_TYPES: ReadonlySet<Block['type']> = new Set(['paragraph', 'heading', 'blockquote', 'list-item', 'table', 'directive']);

/**
 * The labels (`footnoteKey`) of the `[^label]:` lines in a parse WITHOUT
 * notes (`blocks`, where every such line is paragraph text) that the
 * document also cites outside code: the ones the parser makes notes of.
 * Null when there is none, the usual case, which costs one `includes`.
 */
export function referencedDefinitionLabels(blocks: readonly Block[]): Set<string> | null {
  let defined: Set<string> | null = null;
  for (const block of blocks) {
    if (block.type !== 'paragraph' || !block.content.includes(']:')) continue;
    for (const line of block.content.split('\n')) {
      const m = FOOTNOTE_DEF_RE.exec(line);
      if (m) (defined ??= new Set()).add(footnoteKey(m[1]));
    }
  }
  if (!defined) return null;
  const cited: string[] = [];
  for (const block of blocks) if (FOOTNOTE_SCANNED_TYPES.has(block.type)) referencedFootnoteKeys(block.content, cited);
  const notes = new Set(cited.filter((key) => defined!.has(key)));
  return notes.size > 0 ? notes : null;
}

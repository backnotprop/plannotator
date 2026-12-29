/** Newer text that only rewords blocks goes into the document as drawn: rebuilding 2,000 blocks for one sentence is a stall the person feels. */
import type { Block } from '@plannotator/ui/types';

const WORDS = new Set<Block['type']>(['paragraph', 'heading', 'list-item', 'blockquote']);
const shape = ({ content: _content, startLine: _line, sourceLineCount: _count, ...rest }: Block) => JSON.stringify(rest);

/** The newer blocks, each unchanged one the very block drawn now; null when the document has to be drawn again. */
export function keptBlocks(drawn: readonly Block[], newer: readonly Block[], fixed: (block: Block) => boolean): Block[] | null {
  if (drawn.length !== newer.length) return null;
  const out: Block[] = [];
  for (let i = 0; i < newer.length; i += 1) {
    const [was, is] = [drawn[i]!, newer[i]!];
    if (shape(was) !== shape(is)) return null;
    if (was.content !== is.content && (!WORDS.has(is.type) || fixed(was))) return null;
    out.push(was.content === is.content && was.startLine === is.startLine && was.sourceLineCount === is.sourceLineCount ? was : is);
  }
  return out;
}

/** Newer text went into a document as drawn where it must not: a comment's marked words, a block that came or went. */
import { expect, test } from 'bun:test';
import { attachmentBlocks } from '../attachments';
import { keptBlocks } from './keep';

const blocks = (text: string) => attachmentBlocks('markdown', text, 'plan.md');
const text = '# Night\n\nThey swap at ten.\n\n- One lamp\n- Two lamps\n\n```\ncode\n```\n';

test('a reworded paragraph keeps every other block as drawn', () => {
  const drawn = blocks(text);
  const kept = keptBlocks(drawn, blocks(text.replace('ten', 'ten, and again at midnight')), () => false)!;
  expect(kept.map((block, i) => block === drawn[i])).toEqual([true, false, true, true, true]);
});

test('a marked block, a new block, another kind and new code are drawn again', () => {
  const drawn = blocks(text);
  const next = (to: string) => blocks(to);
  expect(keptBlocks(drawn, next(text.replace('ten', 'nine')), (block) => block.content.includes('swap'))).toBeNull();
  expect(keptBlocks(drawn, next(text.replace('- Two lamps', '- Two lamps\n- Three')), () => false)).toBeNull();
  expect(keptBlocks(drawn, next(text.replace('# Night', 'Night')), () => false)).toBeNull();
  expect(keptBlocks(drawn, next(text.replace('code', 'more')), () => false)).toBeNull();
});

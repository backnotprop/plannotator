/**
 * Saved comments are anchored to the parser's blocks (`block-N` ids, content,
 * start lines). This pins `parseMarkdownToBlocks`' whole output for the
 * fixture corpus to what it was before footnote definitions became blocks of
 * their own, so a parser change that renumbers or rewrites the blocks of a
 * document WITHOUT footnotes (and so moves its existing comments) fails here.
 *
 * A deliberate change to how these fixtures parse updates the hash, with the
 * reason in the commit: the old hash is what existing comments were saved on.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMarkdownToBlocks } from './parser';

const FIXTURES = join(import.meta.dir, '../../../tests/test-fixtures');

const PARSE_HASHES: Record<string, string> = {
  '01-reported-issue': 'dd4701362abcf291',
  '02-list-continuations': '2f0013909e330d69',
  '03-hard-line-breaks': '03179ff460819df4',
  '04-unchanged-baseline': '4aba47c207fa75ab',
  '05-real-world-plan': '6f17991f9266fe3a',
  '06-ordered-list-plan': '1ac8ca955d920689',
  '07-blockquotes': '4e258b64a24489dc',
  '08-ordered-edge-cases': 'deed9bdbab76dc69',
  '09-quoted-list-regression': '3b5439e762f985d7',
  '10-inline-gaps-and-bullets': '446fea6f49e3d13c',
  '11-html-blocks': 'd23317e2ce977cc3',
  '12-gfm-and-inline-extras': 'ef3ecfcf95138f05',
  '13-known-issues': 'f02fcd928ab12556',
  '14-anchor-links': 'bcde3ea5784e61a0',
  '15-loose-list-items': 'a3f3f3a2445b2ee4',
};

describe('parser output for documents without footnotes', () => {
  for (const [name, hash] of Object.entries(PARSE_HASHES)) {
    test(`${name} parses to the same blocks as before`, () => {
      const markdown = readFileSync(join(FIXTURES, `${name}.md`), 'utf8');
      const blocks = parseMarkdownToBlocks(markdown);
      expect(blocks.some((b) => b.footnoteLabel !== undefined)).toBe(false);
      expect(createHash('sha256').update(JSON.stringify(blocks)).digest('hex').slice(0, 16)).toBe(hash);
    });
  }
});

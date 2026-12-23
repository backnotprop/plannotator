/**
 * A comment can be only a picture (the owner, 2026-11-29: "I shouldn't have to
 * actually write text for it to actually work"). The agent's text for one has
 * no empty `> ` quote: its pictures follow the heading. A comment with words
 * reads as it always did.
 */
import { describe, expect, test } from 'bun:test';
import type { Annotation, Block } from '../types';
import { exportAnnotationEntry, exportAnnotations } from './parser';

const blocks: Block[] = [{ id: 'block-0', type: 'paragraph', content: 'Ship the new header.', order: 0, startLine: 1 }];
const picture = { path: '/tmp/shots/header.png', name: 'header' };

function comment(text: string, extra: Partial<Annotation> = {}): Annotation {
  return { id: `c-${text || 'none'}`, blockId: 'block-0', startOffset: 0, endOffset: 4, type: 'COMMENT' as Annotation['type'], text, originalText: 'Ship', createdA: 1, images: [picture], ...extra } as Annotation;
}

function global(text: string): Annotation {
  return { id: `g-${text || 'none'}`, blockId: '', startOffset: 0, endOffset: 0, type: 'GLOBAL_COMMENT' as Annotation['type'], text, originalText: '', createdA: 2, images: [picture] } as Annotation;
}

describe('a comment that is only a picture', () => {
  test('the export names the picture under the heading, with no empty quote', () => {
    const out = exportAnnotations(blocks, [comment(''), global('')], []);
    expect(out).toContain('Feedback on: "Ship"\n**Attached images:**\n- [header] `/tmp/shots/header.png`\n');
    expect(out).toContain('General feedback about the plan\n**Attached images:**\n- [header] `/tmp/shots/header.png`\n');
    expect(out).not.toMatch(/^>\s*$/m);
  });

  test('a standalone entry reads the same way', () => {
    expect(exportAnnotationEntry(comment(''))).not.toMatch(/^>\s*$/m);
    expect(exportAnnotationEntry(global(''))).toBe('General feedback\n**Attached images:**\n- [header] `/tmp/shots/header.png`\n');
  });

  test('a comment with words still quotes them above its pictures', () => {
    const out = exportAnnotations(blocks, [comment('Too tall.'), global('Looks close.')], []);
    expect(out).toContain('Feedback on: "Ship"\n> Too tall.\n**Attached images:**\n');
    expect(out).toContain('General feedback about the plan\n> Looks close.\n**Attached images:**\n');
  });
});

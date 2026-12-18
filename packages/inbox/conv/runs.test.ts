import { describe, expect, test } from 'bun:test';
import { messageKind, reportOutline, runWalk, startsRun, withoutBlocks } from './runs';

const m = (id: string, at: string, session = 's1', kind = 'agent') => ({ id, created_at: at, author: { kind, host: 'claude', session } });

describe('runs', () => {
  test('same sender within ten minutes on one day continues; a new sender, a gap or a new day starts', () => {
    const a = m('a', '2026-12-18T12:58:00');
    expect(startsRun(null, a)).toBe(true);
    expect(startsRun(a, m('b', '2026-12-18T13:04:00'))).toBe(false);
    expect(startsRun(a, m('b', '2026-12-18T13:04:00', 's2'))).toBe(true);
    expect(startsRun(a, m('b', '2026-12-18T13:04:00', 's1', 'person'))).toBe(true);
    expect(startsRun(a, m('b', '2026-12-18T13:09:01'))).toBe(true);
    expect(startsRun(m('a', '2026-12-18T23:58:00'), m('b', '2026-12-19T00:01:00'))).toBe(true);
  });

  test('a fold or a message not drawn between two of one sender breaks the run', () => {
    const [a, b, c] = [m('a', '2026-12-18T12:58:00'), m('b', '2026-12-18T12:59:00'), m('c', '2026-12-18T13:00:00')];
    const walk = runWalk();
    expect(walk(a, undefined, false)).toBe('start');
    expect(walk(b, a, false)).toBe('more');
    expect(walk(c, b, true)).toBe('start');
    const skipped = runWalk();
    skipped(a, undefined, false);
    expect(skipped(c, b, false)).toBe('start');
  });
});

describe('report or update', () => {
  test('one-liners and a short answer with a list are updates', () => {
    expect(messageKind('Read both drawer designs and the phone traces.')).toBe('update');
    expect(messageKind('Done:\n\n- moved the export\n- kept the old one for a week')).toBe('update');
    expect(messageKind('Which one ships?\n\n:::question\nWhich one ships Thursday?\n- Slide-over\n- Full page\n:::')).toBe('update');
  });
  test('headings, a table or length make a report; a question block or code does not count as length', () => {
    expect(messageKind('## What I measured\n\nText.\n\n## Speed\n\nMore.')).toBe('report');
    expect(messageKind('Numbers:\n\n| phone | ms |\n| --- | --- |\n| A | 180 |')).toBe('report');
    expect(messageKind('x '.repeat(500))).toBe('report');
    expect(messageKind('Short.\n\n```\n' + 'line\n'.repeat(40) + '```')).toBe('update');
  });
  test('the outline is the first heading, the opening words and the other headings', () => {
    const o = reportOutline('## Checkout drawer: what I measured\n\nThe slide-over is **faster**.\nIt keeps the cart.\n\n### Speed\n\n| a | b |\n| --- | --- |\n\n### Keyboard\n\nText');
    expect(o).toEqual({ title: 'Checkout drawer: what I measured', opening: 'The slide-over is faster. It keeps the cart.', sections: ['Speed', 'Keyboard'] });
  });
  test('a moved block leaves the words around it', () => {
    expect(withoutBlocks('Before\n\n:::question\nQ?\n- a\n:::\n\nAfter', [{ startLine: 3, endLine: 6 }])).toBe('Before\n\nAfter');
  });
});

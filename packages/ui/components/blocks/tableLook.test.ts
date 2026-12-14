import { describe, expect, test } from 'bun:test';
import { tableLook } from './tableLook';
import { tableShape } from './tableShape';

const headers = ['Name', 'Notes', 'Owner', 'Size'];
const shape = tableShape(headers, [['api', 'the server', 'sam', '12'], ['ui', 'the page', 'kim', '30']]);
const SHADOW = 'shadow-[8px_0_8px_-8px_rgba(0,0,0,0.28)]';
const tokens = (className: string | undefined) => (className ?? '').split(/\s+/).filter(Boolean);

describe('the scrolled table pins its first column', () => {
  for (const start of [false, true]) {
    const look = tableLook('scroll', headers, shape, false, { start, end: true, bottom: false });
    for (const [part, attrs] of [['header', look.th(0)], ['cell', look.td(0, 'api')]] as const) {
      test(`the first ${part} stays pinned to the left${start ? ' with its shadow once a column is under it' : ''}`, () => {
        const cls = tokens(attrs.className);
        expect(cls).toContain('sticky');
        expect(cls).toContain('left-0');
        if (start) expect(cls).toContain(SHADOW);
        else expect(cls).not.toContain(SHADOW);
      });
    }
  }
});

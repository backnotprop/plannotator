/**
 * The thread bar's counts off a phone ride on their icons' corners (the owner, 2026-12-13, "Number on the corner"); a
 * phone keeps its count after the icon. What regresses if these fail: a count back in the button's flow (the bar shifts
 * when 9 becomes 10), a screen that gets both looks or neither (a phone bar fitted for counts after the icons, drawn with
 * corner counts), or a title squeezed to two letters beside a file instead of stepping down.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSheet } from '../../ui/scripts/build-inbox-thread-css';

const sheet = parseSheet(readFileSync(resolve(import.meta.dir, '../inbox.css'), 'utf8'));

/** The first rule for a selector (that sets `prop`, when given): its declarations and its @media's params ('' at the top). */
function ruleOf(selector: string, prop?: string): { at: string; decls: Record<string, string> } {
  let found: { at: string; decls: Record<string, string> } | null = null;
  sheet.walkRules((rule) => {
    if (found || !rule.selectors.map((s) => s.replace(/\s+/g, ' ')).includes(selector)) return;
    const decls: Record<string, string> = {};
    rule.walkDecls((decl) => void (decls[decl.prop] = decl.value));
    if (prop && !(prop in decls)) return;
    const parent = rule.parent as { type: string; name?: string; params?: string };
    found = { at: parent.type === 'atrule' && parent.name === 'media' ? parent.params!.replace(/\s+/g, ' ') : '', decls };
  });
  if (!found) throw new Error(`no rule ${selector}`);
  return found;
}

type Screen = { width: number; height: number; pointer: 'fine' | 'coarse' };
/** A media query list of `(feature: value)` terms joined by `and`, matched against a screen. */
function matches(query: string, screen: Screen): boolean {
  return query.split(',').some((part) =>
    [...part.matchAll(/\(([\w-]+):\s*([\w.]+)\)/g)].every(([, name, value]) => {
      const n = parseFloat(value!);
      if (name === 'min-width') return screen.width >= n;
      if (name === 'max-width') return screen.width <= n;
      if (name === 'min-height') return screen.height >= n;
      if (name === 'max-height') return screen.height <= n;
      if (name === 'pointer') return screen.pointer === value;
      throw new Error(`feature ${name}`);
    }),
  );
}

const corner = ruleOf('.pn-inbox .ib-phead .ib-iconbtn.ib-artbtn > .ib-artbtn-n');
const phone = ruleOf('.ib-phead[data-fit~="count"] .ib-artbtn-n');

test('off a phone a count takes no width: its button is a 30 px square and the count is out of the flow, in tabular figures', () => {
  expect(corner.at).not.toBe('');
  expect(corner.decls).toMatchObject({ position: 'absolute', 'pointer-events': 'none' });
  const button = ruleOf('.pn-inbox .ib-phead .ib-iconbtn.ib-artbtn');
  expect(button.at).toBe(corner.at);
  expect(button.decls).toMatchObject({ width: '30px', 'min-width': '30px', padding: '0' });
  expect(ruleOf('.ib-artbtn-n').decls['font-variant-numeric']).toBe('tabular-nums');
});

test('every screen gets exactly one look: corner counts, or a phone bar with its count after the icon', () => {
  expect(phone.at).not.toBe('');
  for (const width of [320, 390, 700, 767, 768, 900, 1000, 1023, 1024, 1440])
    for (const height of [400, 500, 501, 844, 900])
      for (const pointer of ['fine', 'coarse'] as const) {
        const screen = { width, height, pointer };
        expect(matches(corner.at, screen), JSON.stringify(screen)).toBe(!matches(phone.at, screen));
      }
});

test('a short title steps down a size, then another, and keeps its line box so it stays centred in the bar', () => {
  expect(ruleOf('.ib-phead h2.ib-phsubj', 'container').decls.container).toBe('ib-bartitle / inline-size');
  const steps: Array<{ room: number; size: number; lineHeight?: string }> = [];
  sheet.walkAtRules('container', (at) => {
    const room = /^ib-bartitle \(max-width: (\d+)px\)$/.exec(at.params.replace(/\s+/g, ' '));
    if (!room) return;
    at.walkDecls((decl) => {
      if (decl.prop === 'font-size') steps.push({ room: Number(room[1]), size: parseFloat(/(\d+(?:\.\d+)?)px/.exec(decl.value)![1]!) });
      if (decl.prop === 'line-height') steps.at(-1)!.lineHeight = decl.value;
    });
  });
  const full = parseFloat(/(\d+(?:\.\d+)?)px/.exec(ruleOf('.ib-phead h2.ib-phsubj', 'font-size').decls['font-size']!)![1]!);
  expect(steps.length).toBe(2);
  const [wide, narrow] = [...steps].sort((a, b) => b.room - a.room);
  expect(wide!.size).toBeLessThan(full);
  expect(narrow!.size).toBeLessThan(wide!.size);
  expect(wide!.lineHeight).toBe('1lh');
});

/**
 * The thread foot as one system (the owner's pick "Uniform A"), read from the window's real sheet. What regresses if
 * this fails: reaching (the pointer or keyboard focus) or opening any control in the foot moves or resizes the row;
 * reaching one control fills its neighbours too, or leaves a seam or hairline against its pill; a line (seam or group
 * hairline) has more room on one side than the other, or the boxes beside it overlap in the tight fit; a hover pill sticks after a tap;
 * the 👍's words leave its accessible name; a pressed 👍 (its undo window) gets a seam beside it; or a mouse click's
 * lingering focus keeps a fill after the pointer leaves.
 * The rest look (no fill, no edge) is checked on the cascade in packages/inbox/phoneFootOneRow.test.tsx; the real
 * boxes are measured in tests/e2e/inbox-ack.spec.ts.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Rule } from 'postcss';
import { INBOX_CSS_PATH, parseSheet } from '../packages/ui/scripts/build-inbox-thread-css';

const rules: Rule[] = [];
parseSheet(readFileSync(INBOX_CSS_PATH, 'utf8')).walkRules((rule) => {
  rules.push(rule);
});
const props = (rule: Rule) => rule.nodes.flatMap((n) => (n.type === 'decl' ? [n.prop] : []));
const decl = (rule: Rule, prop: string) => rule.nodes.find((n) => n.type === 'decl' && n.prop === prop)?.toString();
const foot = (selector: string) => selector.includes('.ib-pfoot') || selector.includes('.ib-footrow') || selector.includes('.ib-footbtns');
const reached = (selector: string) => /:hover|:focus-visible|:focus-within|\[aria-expanded="true"\]|\[data-popup-open\]/.test(selector);
const thumb = (selector: string) => selector.includes('.ib-footbtns') && /\.ib-ack\b|\.ib-react\b/.test(selector);

/** Paint only: what a reached or open control may change without moving anything. */
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color', 'z-index', 'opacity']);
const inHoverMedia = (rule: Rule) => rule.parent?.type === 'atrule' && /\(hover: hover\)/.test((rule.parent as unknown as { params: string }).params);
/** `selector`'s compounds, cut at the combinators outside brackets and parentheses. */
const compounds = (selector: string) => {
  const out = [''];
  let depth = 0;
  for (const c of selector) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(c)) {
      if (out[out.length - 1]) out.push('');
    } else out[out.length - 1] += c;
  }
  return out.filter(Boolean);
};
/** A seam beside the reached control: the reach sits on a sibling before a `+` or `~`. */
const besideReached = (selector: string) => /:hover|:focus-visible/.test(selector.split(/\s[+~]\s/).slice(0, -1).join(' '));

describe('the uniform foot', () => {
  test('reaching or opening any control in the foot changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => foot(s) && reached(s)));
    expect(reach.length).toBeGreaterThan(5);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p) && decl(rule, p) !== 'position: relative'), rule.selector).toEqual([]);
  });

  test('a tap leaves no pill behind: every hover fill or hidden seam in the foot holds only where the device can hover', () => {
    const hovers = rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(':hover')) && props(r).some((p) => p.startsWith('background') || p === 'opacity'));
    expect(hovers.length).toBeGreaterThanOrEqual(3);
    for (const rule of hovers) expect(inHoverMedia(rule), rule.selector).toBe(true);
  });

  test('reaching a control fills that control alone: no fill follows a reached sibling, and no segment has square corners', () => {
    const fills = rules.filter((r) => r.selectors.some((s) => foot(s) && /:hover|:focus-visible/.test(s)) && props(r).some((p) => p.startsWith('background')));
    expect(fills.length).toBeGreaterThanOrEqual(3);
    for (const rule of fills)
      for (const s of rule.selectors) {
        const parts = compounds(s);
        expect(/:hover|:focus-visible/.test(parts.slice(0, -1).join(' ')), s).toBe(false);
        expect(/:hover|:focus-visible/.test(parts.at(-1)!.replace(/:has\(.*\)/, '')), s).toBe(true);
      }
    const square = rules.filter((r) => r.selectors.some(foot) && props(r).some((p) => /^border-(start|end)-(start|end)-radius$/.test(p)));
    expect(square.map((r) => r.selector)).toEqual([]);
  });

  test('the seams stay at rest, and the ones touching a reached control step aside by paint only', () => {
    const seams = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith('::before') && !reached(s)) && decl(r, 'content'));
    expect(seams.length).toBeGreaterThanOrEqual(1);
    const aside = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith('::before') && /:hover|:focus-visible/.test(s)));
    for (const rule of aside) expect(rule.nodes.map(String), rule.selector).toEqual(['opacity: 0']);
    // Both seams, for the pointer and for the keyboard: the reached control's own (before it) and its neighbour's (after it).
    for (const how of [':hover', ':focus-visible'])
      for (const beside of [false, true]) expect(aside.flatMap((r) => r.selectors).some((s) => s.includes(how) && besideReached(s) === beside), `${how} ${beside}`).toBe(true);
  });

  test("a focused segment's ring is drawn over the segments that overlap it", () => {
    const ring = rules.find((r) => r.selectors.some((s) => foot(s) && s.endsWith('.ib-btn:focus-visible')) && props(r).includes('outline'));
    expect([decl(ring!, 'position'), decl(ring!, 'z-index')]).toEqual(['position: relative', 'z-index: 2']);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test("the 👍 sits centred between its seams: one padding both sides, its words take no width, and its glyph's empty right side is trimmed", () => {
    const own = (part: string) => rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith(part)));
    const pads = own('.ib-ack').flatMap((r) => r.nodes.flatMap((n) => (n.type === 'decl' && n.prop.startsWith('padding') ? [n.toString()] : [])));
    expect(pads).toEqual(['padding-inline: 10px']);
    expect(own('.ib-ack-l').map((r) => decl(r, 'position'))).toEqual(['position: absolute']);
    // Apple's 👍 inks the left ~0.04em to ~0.98em of its 1.27em advance (measured in the window, 2026-12-14).
    const trim = own('.ib-ack-emoji').map((r) => decl(r, 'margin-inline')).find(Boolean);
    const [start, end] = (trim ?? '').replace('margin-inline: ', '').split(' ').map(parseFloat);
    expect(start).toBeLessThan(0);
    expect(end).toBeLessThan(start!);
  });

  test('every group hairline has the same room on both sides: the control beside it pads 10 px inside its 1 px edge, like the 👍 and the step line', () => {
    const pads = (side: 'start' | 'end', last: RegExp, also = '') =>
      rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(also) && last.test(compounds(s).at(-1)!))).flatMap((r) => decl(r, `padding-inline-${side}`) ?? []);
    // Today's buttons pad 13 px: before the step line or an ended session's actions, at both ends of those actions,
    // and before the draft note, each would sit 3 px farther from its hairline than the 👍 does.
    expect(pads('end', /^\.ib-btn:has\(\+ :is\(\.ib-footended, \.ib-st-edge\)\)$/)).toEqual(['padding-inline-end: 10px']);
    expect(pads('end', /^\.ib-btn:last-child$/, '.ib-footended')).toEqual(['padding-inline-end: 10px']);
    expect(pads('start', /^\.ib-btn:first-child$/, '.ib-footended')).toEqual(['padding-inline-start: 10px']);
    expect(pads('end', /^\.ib-btn:last-child$/, ':has(+ .ib-footstatus)')).toEqual(['padding-inline-end: 10px']);
    expect(pads('start', /^\.ib-footstatus$/)).toEqual(['padding-inline-start: 11px']);
    expect(rules.find((r) => r.selector === '.pn-inbox .ib-btn.ib-st-line')?.toString()).toContain('padding: 0 8px 0 10px');
  });

  test('every line, seam or group hairline, sits on the edge its two controls share, so it has the same room on both sides at every fit', () => {
    const lines = rules.filter((r) => decl(r, 'content') === 'content: ""' && r.selectors.some((s) => foot(s) && s.endsWith('::before') && !reached(s)));
    const hosts = lines.flatMap((r) => r.selectors.map((s) => s.replace(/:has\(.*\)::before$|::before$/, '')));
    for (const group of ['.ib-footended', '.ib-st-edge', '.ib-footstatus']) expect(hosts.some((h) => h.includes(group)), group).toBe(true);
    for (const rule of lines) expect(decl(rule, 'inset-inline-start'), rule.selector).toBe('inset-inline-start: -0.5px');
    // Each control after a line overlaps the row's gap exactly: a 24 px group gap (a hairline 23 px from the words on
    // each side) or a 6 px tight gap under an 8 px take-back (boxes 2 px over each other) both fail here.
    const takeBack = rules.filter((r) => decl(r, 'margin-inline-start') === 'margin-inline-start: calc(-1 * var(--ib-foot-gap))').flatMap((r) => r.selectors);
    const unpack = (s: string) => {
      const m = /^(.*):is\(([^()]*)\)$/.exec(s);
      return m ? m[2]!.split(', ').map((part) => m[1] + part) : [s];
    };
    for (const host of hosts.flatMap(unpack)) expect(takeBack.flatMap(unpack), host).toContain(host);
    const gap = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => decl(r, 'gap') ?? decl(r, 'column-gap') ?? decl(r, '--ib-foot-gap'));
    expect([gap('.ib-footbtns'), gap('.ib-acts'), gap('.pn-inbox .ib-pfoot .ib-footrow')].flat().map((d) => d?.split(': ')[1])).toEqual(['8px', '8px', '8px']);
    const tight = ['.pn-inbox .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-footrow[data-fit~="tight"] .ib-footbtns', '.pn-inbox .ib-footbtns:has(> [data-fit-tight])'];
    const tightToken = ['.pn-inbox .ib-pfoot .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-pfoot .ib-footbtns:has(> [data-fit-tight])'];
    expect([...tight, ...tightToken].flatMap(gap).map((d) => d?.split(': ')[1])).toEqual(['6px', '6px', '6px', '6px', '6px']);
  });

  test('a group hairline steps aside like a seam when the control on either side of it is pointed at or keyboard-focused', () => {
    const aside = rules.filter((r) => decl(r, 'opacity') === 'opacity: 0').flatMap((r) => r.selectors);
    for (const how of [':hover', ':focus-visible'])
      for (const group of ['.ib-footended', '.ib-st-edge', '.ib-footstatus']) {
        const mine = aside.filter((s) => s.includes(how) && s.endsWith('::before') && compounds(s).at(-1)!.replace(/:has\(.*\)/, '').includes(group));
        // The control before it (a sibling's reach before the `+`), and the group's own first control (its own `:has`).
        expect(mine.some(besideReached), `${how} before ${group}`).toBe(true);
        if (group !== '.ib-footstatus') expect(mine.some((s) => !besideReached(s) && compounds(s).at(-1)!.includes(how)), `${how} after ${group}`).toBe(true);
        // ReactionTray.tsx renders its live region (`.ib-sr`) right after the 👍's group: a `+` straight from the 👍
        // never reaches the line after it (the hairline stayed against the 👍's pill).
        for (const s of mine.filter((s) => /\.ib-react:has/.test(s) && besideReached(s))) expect(s, s).toContain(' + .ib-sr + ');
        if (group !== '.ib-footstatus') expect(mine.some((s) => s.includes('.ib-react:has') && besideReached(s)), `${how} 👍 before ${group}`).toBe(true);
      }
  });

  test('beside the open questions, a waiting step drops its whole tail, so no gap is left before its chevron', () => {
    const once = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns:has(> .ib-oq-btn)') && s.includes('[data-steps-state="waiting"]')));
    expect(once.map((r) => [compounds(r.selector).at(-1), decl(r, 'display')])).toEqual([['.ib-st-trail', 'display: none']]);
  });

  test('a pressed 👍 is its own pill: the seam on it, and its reach hiding the seams beside it, hold only while it is unpressed', () => {
    const thumbReached = (s: string) => compounds(s).some((c) => /\.ib-(ack|react)\b/.test(c) && /:hover|:focus-visible/.test(c));
    const joins = rules.flatMap((r) => r.selectors.filter((s) => s.endsWith('::before') && ((thumb(s) && decl(r, 'content')) || thumbReached(s))));
    expect(joins.length).toBeGreaterThanOrEqual(5);
    for (const s of joins) expect(s, s).toContain('.ib-ack:not([aria-pressed="true"])');
  });

  test('the step line never shows a cut letter: the name keeps a few letters and its "…", or leaves the line whole with its "·"', () => {
    const one = (selector: string) => {
      const rule = rules.find((r) => r.selectors.includes(selector));
      expect(rule, selector).toBeDefined();
      return (prop: string) => decl(rule!, prop)?.split(':').slice(1).join(':').trim();
    };
    // What does not fit goes to a second line that is never shown, not under the clip at the line's end.
    const words = one('.ib-st-words');
    expect([words('flex-wrap'), words('overflow')]).toEqual(['wrap', 'hidden']);
    expect(`${words('line-height')}em`).toBe(words('height')!);
    // The name with its "·" is one piece that never shrinks below its few letters, and grows no wider than its words.
    const lead = one('.ib-st-lead');
    expect(lead('flex')).toMatch(/^1 0 [1-9][\d.]*em$/);
    expect(lead('max-width')).toBe('max-content');
    expect(one('.ib-st-trail')('flex')).toBe('none');
  });

  test("the reached pill is a tint of the text, so it shows on every theme (GitHub light's --muted is paler than its --card)", () => {
    const tints = rules.flatMap((r) => r.nodes.flatMap((n) => (n.type === 'decl' && /^--ib-foot-reach(-on)?$/.test(n.prop) ? [n.value] : [])));
    // Both strengths, in the dark and the light scheme.
    expect(tints.length).toBeGreaterThanOrEqual(4);
    for (const value of tints) expect(value).toMatch(/^color-mix\(in oklab, var\(--foreground\) [\d.]+%, transparent\)$/);
  });

  test("a mouse click's lingering focus does not fill the group: it fills on keyboard focus (focus-visible) only", () => {
    const fills = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns')) && /background/.test(props(r).join()));
    expect(fills.length).toBeGreaterThan(0);
    for (const rule of fills) expect(rule.selector).not.toContain(':focus-within');
  });
});

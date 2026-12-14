/**
 * The thread foot as one system (the owner's pick "Uniform A"), read from the window's real sheet. What regresses if
 * this fails: reaching (the pointer or keyboard focus) or opening any control in the foot moves or resizes the row;
 * the 👍's words leave its accessible name; a pressed 👍 (its undo window) keeps the group's square corners or seam
 * and reads as a selected segment; or a mouse click's lingering focus keeps the group filled after the pointer leaves.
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
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color', 'z-index']);
const inHoverMedia = (rule: Rule) => rule.parent?.type === 'atrule' && /\(hover: hover\)/.test((rule.parent as unknown as { params: string }).params);

describe('the uniform foot', () => {
  test('reaching or opening any control in the foot changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => foot(s) && reached(s) && !s.includes('::')));
    expect(reach.length).toBeGreaterThan(5);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p) && decl(rule, p) !== 'position: relative'), rule.selector).toEqual([]);
  });

  test('a tap leaves no fill behind: every hover fill in the foot holds only where the device can hover', () => {
    const fills = rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(':hover')) && props(r).includes('background'));
    expect(fills.length).toBeGreaterThanOrEqual(3);
    for (const rule of fills) expect(inHoverMedia(rule), rule.selector).toBe(true);
  });

  test("a focused segment's ring is drawn over the segments that overlap it", () => {
    const ring = rules.find((r) => r.selectors.some((s) => foot(s) && s.endsWith('.ib-btn:focus-visible')) && props(r).includes('outline'));
    expect([decl(ring!, 'position'), decl(ring!, 'z-index')]).toEqual(['position: relative', 'z-index: 2']);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test("a pressed 👍 is its own pill: the group's square corners and seam on or beside it hold only while it is unpressed", () => {
    const joins = rules.filter(
      (r) => r.selectors.some(thumb) && (props(r).some((p) => /^border-(start|end)-(start|end)-radius$/.test(p)) || r.selectors.some((s) => s.endsWith('::before') && decl(r, 'content'))),
    );
    expect(joins.length).toBeGreaterThanOrEqual(3);
    for (const rule of joins) for (const s of rule.selectors.filter(thumb)) expect(s, s).toContain('.ib-ack:not([aria-pressed="true"])');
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

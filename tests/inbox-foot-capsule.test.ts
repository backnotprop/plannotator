/**
 * The thread foot's answers off a phone, "↩ Reply R │ 👍" (the owner's pick "D · Ghost capsule"), read from the
 * window's real sheet. What regresses if this fails: reaching for Reply or 👍 moves or resizes the row; the 👍's words
 * leave its accessible name; or the hairline stays behind when the 👍 leaves the foot (it is the 👍's own `::before`,
 * so it goes with it). The real boxes are measured in tests/e2e/inbox-ack.spec.ts.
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
const answers = (selector: string) => /\[data-reply-button\]|\.ib-ack\b/.test(selector);
const reached = (selector: string) => /:hover|:focus-visible|:focus-within/.test(selector);

/** Paint only: what a reached half may change without moving anything. */
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color']);

describe('the ghost capsule', () => {
  test('reaching either half changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => answers(s) && reached(s) && s.includes('.ib-footbtns')));
    expect(reach.length).toBeGreaterThan(0);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p)), rule.selector).toEqual([]);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const hide = rules.filter((r) => r.selectors.some((s) => s.includes('[data-reply-button] + .ib-react') && s.endsWith('.ib-ack-l')));
    expect(hide.length).toBe(1);
    expect(decl(hide[0]!, 'position')).toBe('position: absolute');
    expect(decl(hide[0]!, 'clip')).toBeDefined();
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test("the hairline is the 👍's own: drawn only on the 👍's element, never on Reply", () => {
    const drawn = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && /::?(before|after)$/.test(s)) && decl(r, 'background'));
    expect(drawn.length).toBeGreaterThan(0);
    for (const rule of drawn) for (const s of rule.selectors) expect(s).toMatch(/\[data-reply-button\] \+ \.ib-react::before$/);
  });

  test('each half has its own focus ring', () => {
    const rings = rules.filter((r) => decl(r, 'outline')?.includes('solid') && r.selectors.some((s) => answers(s) && s.includes(':focus-visible')));
    const ringed = rings.flatMap((r) => r.selectors);
    expect(ringed.some((s) => /\[data-reply-button\]:focus-visible$/.test(s))).toBe(true);
    expect(ringed.some((s) => /\.ib-ack:focus-visible$/.test(s))).toBe(true);
  });
});

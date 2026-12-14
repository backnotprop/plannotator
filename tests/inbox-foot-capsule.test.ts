/**
 * The thread foot's answers off a phone, "↩ Reply R │ 👍" (the owner's pick "D · Ghost capsule"), read from the
 * window's real sheet. What regresses if this fails: reaching for Reply or 👍 moves or resizes the row; the 👍's words
 * leave its accessible name; a pressed 👍 (its undo window) keeps the capsule's square corners or hairline and reads as
 * a selected segment; or a mouse click's lingering focus keeps the capsule filled after the pointer leaves. The real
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
const answers = (selector: string) => /\[data-reply-button\]|\.ib-ack\b/.test(selector);
const reached = (selector: string) => /:hover|:focus-visible|:focus-within/.test(selector);
const capsule = (selector: string) => selector.includes('.ib-footbtns') && answers(selector);

/** Paint only: what a reached half may change without moving anything. */
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color']);

describe('the ghost capsule', () => {
  test('reaching either half changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => answers(s) && reached(s) && s.includes('.ib-footbtns')));
    expect(reach.length).toBeGreaterThan(0);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p)), rule.selector).toEqual([]);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test('a pressed 👍 is its own pill: the square inner corners and the hairline hold only while it is unpressed', () => {
    const joins = rules.filter(
      (r) => r.selectors.some(capsule) && (props(r).some((p) => /^border-(start|end)-(start|end)-radius$/.test(p)) || r.selectors.some((s) => s.endsWith('::before') && decl(r, 'content'))),
    );
    expect(joins.length).toBeGreaterThanOrEqual(3);
    for (const rule of joins) for (const s of rule.selectors.filter(capsule)) expect(s, s).toContain('.ib-ack:not([aria-pressed="true"])');
  });

  test("a mouse click's lingering focus does not fill the capsule: it fills on keyboard focus (focus-visible) only", () => {
    const fills = rules.filter((r) => r.selectors.some(capsule) && /background/.test(props(r).join()));
    expect(fills.length).toBeGreaterThan(0);
    for (const rule of fills) expect(rule.selector).not.toContain(':focus-within');
  });
});

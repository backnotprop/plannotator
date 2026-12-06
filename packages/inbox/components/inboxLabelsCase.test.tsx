/**
 * Small labels the Inbox draws in sentence case (its Soft labels and question card switches), not in spaced capitals:
 * a replaced question card's eyebrow, the empty state's lead label ("Next step", "All set"), a file's kind chip in
 * search, and "Closes" / "Closed by" in ui's hover card on a PR or issue reference. What regresses if this fails: one
 * of them back in capitals in the Inbox, or, with the switches off, no longer today's capitals.
 *
 * happy-dom computes no styles, so the real inbox.css is cascaded here: every top-level rule whose selector matches
 * the element, the last of the highest specificity winning, its value followed through the Inbox's tokens with the
 * Soft switches as shipped (on) and all set to `initial` (off). The replaced card is the real component; the others
 * are their labels' markup (class or data hook) inside the Inbox's root.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { INBOX_CSS_PATH, parseSheet } from '@plannotator/ui/scripts/build-inbox-thread-css';
import { ReplacedQuestionCard } from './ReplacedQuestion';

const hasDom = typeof document !== 'undefined';
const sheet = parseSheet(readFileSync(INBOX_CSS_PATH, 'utf8'));

/** The Inbox's custom properties (its top-level `.pn-inbox` rules); `off`: every Soft switch `initial`. */
function tokens(off: boolean): Map<string, string> {
  const out = new Map<string, string>();
  sheet.each((node) => {
    if (node.type !== 'rule' || !node.selectors.map((s) => s.trim()).includes('.pn-inbox')) return;
    node.walkDecls(/^--/, (decl) => void out.set(decl.prop, off && decl.prop.startsWith('--ib-soft-') ? 'initial' : decl.value.trim()));
  });
  return out;
}

const INVALID = Symbol('invalid');
/** A value with each var() substituted; a switch at `initial` makes its token invalid, so the var() falls back. */
function resolveValue(value: string, map: Map<string, string>): string | typeof INVALID {
  const start = value.indexOf('var(');
  if (start === -1) return value.trim();
  let depth = 0;
  let comma = -1;
  let end = -1;
  for (let i = start + 3; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && --depth === 0) { end = i; break; }
    else if (value[i] === ',' && depth === 1 && comma === -1) comma = i;
  }
  const name = value.slice(start + 4, comma === -1 ? end : comma).trim();
  const fallback = comma === -1 ? undefined : value.slice(comma + 1, end);
  const own = map.get(name);
  let got = own === undefined ? INVALID : own === 'initial' ? INVALID : resolveValue(own, map);
  if (got === INVALID && fallback !== undefined) got = resolveValue(fallback, map);
  if (got === INVALID) return INVALID;
  const rest = resolveValue(value.slice(end + 1), map);
  return rest === INVALID ? INVALID : `${value.slice(0, start)}${got} ${rest}`.replace(/\s+/g, ' ').trim();
}

/** Rough specificity, enough for these flat selectors: [ids, classes and attributes, elements]. */
const specificity = (selector: string): number => {
  const ids = (selector.match(/#/g) ?? []).length;
  const classes = (selector.match(/\.|\[|:(?!:)/g) ?? []).length;
  const elements = (selector.replace(/\[[^\]]*\]|\([^)]*\)/g, '').match(/(^|[\s>+~])[a-z]/gi) ?? []).length;
  return ids * 10_000 + classes * 100 + elements;
};

/** The value inbox.css gives `prop` on `el` (top-level rules only), followed through the tokens. */
function cascaded(el: Element, prop: string, off: boolean): string | typeof INVALID | null {
  let best: { spec: number; value: string } | null = null;
  sheet.each((node) => {
    if (node.type !== 'rule') return;
    const spec = Math.max(-1, ...node.selectors.map((s) => { try { return el.matches(s) ? specificity(s) : -1; } catch { return -1; } }));
    if (spec < 0) return;
    node.walkDecls(prop, (decl) => { if (!best || spec >= best.spec) best = { spec, value: decl.value }; });
  });
  return best ? resolveValue((best as { value: string }).value, tokens(off)) : null;
}

const question = {
  key: 'q-00000001', position: 0, kind: 'single', prompt: 'Keep 1,000 accounts a page, or try 5,000?', context: '',
  choices: [{ label: '1,000', description: '', checked: false, recommended: false }],
  recommendation: null, suggested_text: null, stopped: null, holds_up: [], asked_by_agent_id: 'ses_a', orphaned: false,
  state: 'superseded', answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: 'msg_1', superseded_by: null,
} as unknown as InboxQuestion;

test.skipIf(!hasDom)('each label is sentence case and unspaced in the Inbox, and today\'s capitals with the switches off', () => {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  host.innerHTML = [
    `<div class="ib-body">${renderToStaticMarkup(createElement(ReplacedQuestionCard, { question, number: 1, total: 1, replacement: { by: null, message: { id: 'msg_2', created_at: '2026-12-06T10:00:00.000Z', author: { kind: 'agent', name: 'Codex' } as never } }, answer: null, onJump: () => {}, refRepo: null }))}</div>`,
    '<div class="ib-empty"><div class="ib-cn"><div class="ib-cn-eb"><span class="ib-cn-ebl">All set</span></div></div></div>',
    '<dialog class="ib-sp" open><span class="ib-sp-chip ib-sp-kind">md</span></dialog>',
    '<div data-ref-card=""><div data-ref-card-linked-label="" class="uppercase tracking-wide">Closed by</div></div>',
  ].join('');
  document.body.appendChild(host);
  try {
    const labels: [string, Element][] = [
      ['replaced card', host.querySelector('.ib-q-eye')!],
      ['empty state', host.querySelector('.ib-cn-ebl')!],
      ['search kind chip', host.querySelector('.ib-sp-kind')!],
      ['ref card', host.querySelector('[data-ref-card-linked-label]')!],
    ];
    expect(labels.every(([, el]) => el !== null)).toBe(true);
    expect(host.querySelector('.ib-q-eye')!.textContent).toContain('Question 1 of 1');
    const caseOf = (off: boolean) => Object.fromEntries(labels.map(([name, el]) => [name, cascaded(el, 'text-transform', off)]));
    expect(caseOf(false)).toEqual({ 'replaced card': 'none', 'empty state': 'none', 'search kind chip': 'none', 'ref card': 'none' });
    expect(caseOf(true)).toEqual({ 'replaced card': 'uppercase', 'empty state': 'uppercase', 'search kind chip': 'uppercase', 'ref card': 'uppercase' });
    // No spacing added (the empty state's label takes its eyebrow's), and today's spacing when off.
    const tracked: [string, Element][] = [['replaced card', labels[0]![1]], ['empty state', host.querySelector('.ib-cn-eb')!], ['ref card', labels[3]![1]]];
    expect(Object.fromEntries(tracked.map(([name, el]) => [name, cascaded(el, 'letter-spacing', false)]))).toEqual({ 'replaced card': '0', 'empty state': '0', 'ref card': '0' });
    expect(Object.fromEntries(tracked.map(([name, el]) => [name, cascaded(el, 'letter-spacing', true)]))).toEqual({ 'replaced card': '0.08em', 'empty state': '0.02em', 'ref card': '0.025em' });
  } finally {
    host.remove();
  }
});

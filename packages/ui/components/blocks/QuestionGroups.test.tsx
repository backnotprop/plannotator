/**
 * The question card's grouped layout (QuestionGroups.tsx; the owner's pick "A · Stakes, then choices", 2026-12-09).
 *
 * What regresses if this fails: a plain question gains a node; a part lands in the wrong place (the context directly
 * under the question; then Goal, Stakes, Holds up and Stopped; the choices under "Your options"; only the previews and
 * Details under "Based on", and no "Based on" without them); "Can't be undone" leaves the end of the Stakes line; Why
 * and the assumptions leave the recommended choice (or move with the person's pick); a caption shows on a card with no
 * groups; "Not true?" stops filling the note; the Details fold stops opening, or stops being reachable from the
 * keyboard; Why under picture tiles stops looking like the other Why lines.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { ImageResolverContext, type ImageResolver } from '../ImageResolverContext';
import { QuestionBlock } from './QuestionBlock';
import { expectFocusOn } from '../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

const PLAIN = [':::question', 'Which port should the dev server use?', '', 'The old one clashes with the **proxy**.', '', '- [ ] 5173 — the Vite default', '- [ ] 8080', '', 'Recommended: 5173', ':::'].join('\n');
const STAKES_ONLY = PLAIN.replace('use?\n', "use?\nStakes: every developer's local setup\n");
const WHY_ONLY = PLAIN.replace('Recommended: 5173', 'Recommended: 5173\nWhy: 5173 is free on every laptop we use.');
const HARBOR = [
  ':::question',
  'Delete the old prototype on Cloudflare?',
  'Goal: Stop paying for the old prototype without touching the new app',
  'Stakes: frees the old addresses and ends the $5 a month bill; the new app is not touched.',
  'Holds up: Closing the old Cloudflare account',
  'Reversible: no — deleted Workers and buckets cannot be brought back',
  'Assumes: Nobody outside the team still opens the old addresses; Nothing in harbor-old-exports needs keeping',
  'Shows: ![Traffic, last 14 days](traffic.png) 0 requests to the old addresses',
  'Shows: ![November bill](bill.png) the $5 it costs each month',
  '',
  'The last 14 days show 0 requests to the old addresses.',
  '',
  'Details: What would be deleted: 4 Workers, 3 buckets, 1 cache, 1 connection',
  '- **4 Workers** and their addresses',
  '- **3 storage buckets**',
  '',
  '- [ ] Yes, delete everything listed',
  '- [ ] Delete the Workers and addresses, but keep the buckets and cache for now',
  "- [ ] Don't delete anything yet",
  '',
  'Recommended: Yes, delete everything listed',
  'Why: 0 requests in 14 days, and the database stays, so nothing you use is lost.',
  ':::',
].join('\n');

const LOADS: ImageResolver = (src) => ({ kind: 'src', src: `data:image/gif;name=${encodeURIComponent(src)};base64,R0lGODlhAQABAAAAACw=` });

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Card({ doc }: { doc: string }) {
  const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc), { contractLines: true, optionLines: true, changeLines: true })[0]!;
  const [answer, setAnswer] = useState<QuestionAnswer | undefined>();
  return (
    <ImageResolverContext.Provider value={LOADS}>
      <QuestionBlock blockId="b1" indexed={indexed} total={1} answer={answer} onAnswer={(_id, next) => setAnswer(next ?? undefined)} onImageClick={() => {}} />
    </ImageResolverContext.Provider>
  );
}

function mount(doc: string): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<Card doc={doc} />);
  });
  return host;
}

const NEW_PARTS = ['data-question-group', 'data-question-badge', 'data-question-row', 'data-question-reasoning', 'data-question-icon', 'data-question-details'];
const parts = (el: Element | null) => [...(el?.querySelectorAll('[data-question-part]') ?? [])].map((p) => p.getAttribute('data-question-part'));
const recommendedLabel = (el: HTMLElement) => el.querySelector('[data-question-tag="rec"]')!.closest('label')!;

describe.skipIf(!hasDom)('the grouped question card', () => {
  test('a plain question draws none of it: the context above the choices, exactly as before', () => {
    // The same question rendered by main and by this branch was compared byte for byte when this was built; here,
    // no new node or attribute may appear, and the parts keep their order.
    const el = mount(PLAIN);
    for (const attr of NEW_PARTS) expect([attr, el.innerHTML.includes(attr)]).toEqual([attr, false]);
    expect(el.textContent).not.toContain('Your options');
    expect(el.textContent).not.toContain('Based on');
    expect(parts(el)).toEqual(['prompt', 'context', 'choice', 'choice']);
    expect(el.querySelector('[role="radiogroup"]')!.className).toContain('mt-2.5');
  });

  test('Stakes alone: the context right under the question, then the badge row, then "Your options"; no "Based on"', () => {
    const el = mount(STAKES_ONLY);
    const context = el.querySelector('[data-question-part="prompt"]')!.nextElementSibling!;
    expect(context.getAttribute('data-question-part')).toBe('context');
    const rides = context.nextElementSibling!;
    expect(rides.getAttribute('data-question-group')).toBe('rides-on');
    expect([...rides.querySelectorAll('[data-question-row]')].map((r) => r.getAttribute('data-question-row'))).toEqual(['stakes']);
    expect(rides.querySelector('[data-question-badge]')!.textContent).toBe('Stakes');
    // With no previews and no Details, nothing at the bottom: no "Based on" caption or group.
    const captions = [...el.querySelectorAll('[data-question-group-caption]')].map((c) => c.textContent);
    expect(captions).toEqual(['Your options']);
    expect(el.querySelector('[data-question-group="based-on"]')).toBeNull();
    expect(el.querySelectorAll('[data-question-part="context"]')).toHaveLength(1);
    // The card is still described by the Stakes words and the context, as before.
    const fieldset = el.querySelector('fieldset')!;
    expect(fieldset.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.getAttribute('data-question-part'))).toEqual(['stakes', 'context']);
  });

  test('Why alone: under the recommended choice as a quiet line, with no caption and no group', () => {
    const el = mount(WHY_ONLY);
    expect(el.querySelector('[data-question-group-caption]')).toBeNull();
    expect(el.querySelector('[data-question-group]')).toBeNull();
    const reasoning = el.querySelector('[data-question-reasoning]')!;
    expect(reasoning.previousElementSibling).toBe(recommendedLabel(el));
    const why = reasoning.querySelector('[data-question-part="why"]')!;
    // No "Why <label>:" words on the face; a screen reader hears "Why:".
    expect(why.textContent).toBe('Why: 5173 is free on every laptop we use.');
    expect(why.querySelector('.sr-only')!.textContent).toBe('Why: ');
    expect(why.querySelector('[data-question-icon="Bulb"]')).not.toBeNull();
  });

  test('the harbor card: every part in its group, in order', () => {
    const el = mount(HARBOR);
    // The context sentence (no Holds up line, no Details lines) right under the question, then what rides on it.
    const context = el.querySelector('[data-question-part="prompt"]')!.nextElementSibling!;
    expect(context.textContent).toBe('The last 14 days show 0 requests to the old addresses.');
    // The pictures it shows, under that sentence.
    const seen = context.nextElementSibling!;
    expect([...seen.querySelectorAll('[data-question-seen-pick]')].map((b) => b.textContent)).toEqual([
      'Traffic, last 14 days0 requests to the old addresses',
      'November billthe $5 it costs each month',
    ]);
    const rides = seen.nextElementSibling!;
    expect(rides.getAttribute('data-question-group')).toBe('rides-on');
    expect([...rides.querySelectorAll('[data-question-row]')].map((r) => r.getAttribute('data-question-row'))).toEqual(['goal', 'stakes', 'holds-up']);
    expect([...rides.querySelectorAll('[data-question-badge]')].map((b) => [b.textContent, b.getAttribute('data-question-badge')])).toEqual([
      ['Goal', 'primary'],
      ['Stakes', 'neutral'],
      ['Holds up', 'warning'],
    ]);
    // Can't be undone ends the Stakes line; the eyebrow keeps only the status.
    expect(el.querySelectorAll('[data-question-irreversible]')).toHaveLength(1);
    expect(rides.querySelector('[data-question-row="stakes"] [data-question-irreversible]')).not.toBeNull();
    // Your options, then the choices.
    const caption = el.querySelector('[data-question-group-caption="options"]')!;
    // Why and the assumptions sit among the rows, so the rows' box is a plain group (a radiogroup holds radios only);
    // Why describes the recommended radio.
    expect(caption.parentElement!.nextElementSibling!.getAttribute('role')).toBe('group');
    expect(el.querySelector('[role="radiogroup"]')).toBeNull();
    const recInput = recommendedLabel(el).querySelector('input')!;
    expect(document.getElementById(recInput.getAttribute('aria-describedby')!)!.getAttribute('data-question-part')).toBe('why');
    // Why, then the two assumptions with Not true?, under the recommended choice.
    const reasoning = el.querySelector('[data-question-reasoning]')!;
    expect(reasoning.previousElementSibling).toBe(recommendedLabel(el));
    expect(parts(reasoning)).toEqual(['why', 'assumes']);
    expect([...reasoning.querySelectorAll('[data-question-assumption] [data-question-icon="Question"]')]).toHaveLength(2);
    // Based on, last: the Details fold, never the context or the pictures.
    const based = el.querySelector('[data-question-group="based-on"]')!;
    expect(based.querySelector('[data-question-part="context"]')).toBeNull();
    expect(based.querySelectorAll('[data-question-look]')).toHaveLength(0);
    expect(based.lastElementChild!.getAttribute('data-question-part')).toBe('details');
  });

  test('picking another choice: Why stays under the recommended one', () => {
    const el = mount(HARBOR);
    const other = el.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1]!;
    act(() => other.click());
    expect(other.checked).toBe(true);
    expect(el.querySelector('[data-question-reasoning]')!.previousElementSibling).toBe(recommendedLabel(el));
  });

  test('"Not true?" under the recommended choice still writes the line into the note', () => {
    const el = mount(HARBOR);
    const button = el.querySelector<HTMLButtonElement>('[data-question-reasoning] button[data-question-not-true]')!;
    act(() => button.click());
    expect(button.getAttribute('aria-pressed')).toBe('true');
    const note = el.querySelector<HTMLTextAreaElement>('textarea[aria-labelledby^="q-note-"]')!;
    expect(note.value).toBe('Not true: Nobody outside the team still opens the old addresses');
  });

  test('Details: one closed line, named by its words, that opens in place from the keyboard', () => {
    const el = mount(HARBOR);
    const toggle = el.querySelector<HTMLButtonElement>('button[data-question-details-toggle]')!;
    expect(toggle.textContent).toBe('Details: What would be deleted: 4 Workers, 3 buckets, 1 cache, 1 connection');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const body = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(body.hidden).toBe(true);
    expect(body.textContent).toBe('');
    // A real button in the tab order: focus reaches it, and Enter or Space press it (a native button's click).
    act(() => toggle.focus());
    expectFocusOn(toggle, 'the Details line');
    act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
    // The body is the card's markdown: the list and its bold words.
    expect(body.textContent).toContain('4 Workers and their addresses');
    expect(body.textContent).toContain('3 storage buckets');
    expect(body.querySelector('strong')!.textContent).toBe('4 Workers');
    expectFocusOn(toggle, 'the Details line after opening');
    act(() => toggle.click());
    expect(body.hidden).toBe(true);
  });

  test('a Stopped line after the Details list: the list only in the fold, Stopped only as its row', () => {
    const el = mount([':::question', 'Delete them?', '', 'Details: what goes', '', '- alpha', '- beta', '', 'Stopped: waiting on you', '', '- [ ] Yes', '- [ ] No', ':::'].join('\n'));
    expect(el.querySelector('[data-question-part="context"]')).toBeNull();
    const toggle = el.querySelector<HTMLButtonElement>('button[data-question-details-toggle]')!;
    act(() => toggle.click());
    const count = (words: string) => el.textContent!.split(words).length - 1;
    expect([count('alpha'), count('waiting on you')]).toEqual([1, 1]);
    expect(el.querySelector('[data-question-part="stopped"]')!.textContent).toBe('waiting on you');
  });

  test('Stopped is a warning row before Holds up', () => {
    const el = mount(PLAIN.replace('use?\n', 'use?\nStopped: cannot start the server\nHolds up: the demo; none\n'));
    const rows = [...el.querySelectorAll('[data-question-row]')];
    expect(rows.map((r) => [r.getAttribute('data-question-row'), r.querySelector('[data-question-badge]')!.getAttribute('data-question-badge')])).toEqual([
      ['stopped', 'warning'],
      ['holds-up', 'warning'],
    ]);
    expect(el.querySelector('[data-question-part="holds-up"]')!.textContent).toBe('the demo');
    expect(el.querySelector('[data-question-part="context"]')!.textContent).toBe('The old one clashes with the proxy.');
  });

  test('picture tiles on a grouped card: Why stays under the tiles naming the choice, as the same bulb line', () => {
    const el = mount([
      ':::question',
      'Which header?',
      'Stakes: every customer sees it first',
      '',
      '- [ ] ![Compact header](compact.png) Compact',
      '- [ ] ![Tall header](tall.png) Tall',
      '',
      'Recommended: Compact',
      'Why: it keeps the line items above the fold.',
      ':::',
    ].join('\n'));
    expect(el.querySelector('[data-question-reasoning]')).toBeNull();
    const why = el.querySelector('[data-question-part="why"]')!;
    expect(why.textContent).toBe('Why Compact: it keeps the line items above the fold.');
    expect(why.querySelector('[data-question-icon="Bulb"]')).not.toBeNull();
    // Not the plain card's bold label: the quiet weight the other grouped lines use.
    expect(why.querySelector('.font-semibold')).toBeNull();
  });
});

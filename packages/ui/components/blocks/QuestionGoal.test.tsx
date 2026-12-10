/**
 * A question card's Goal line, "You asked" and its assumptions with "Not true?" (QuestionGoal.tsx).
 *
 * What regresses if this fails: a small question stops looking exactly as it did, "You asked" shows on a question
 * that does not need it (or where the host gave no words), "Not true?" writes the wrong thing into the note the
 * agent gets back, takes the person's own note words with it, stays pressed after the line is deleted by hand, or
 * a read-only card offers a control that does nothing; a phone loses the 24 px target (or it overlaps the next line) or a screen reader loses which
 * assumption the control is about.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks, isQuestionAnswerEmpty, isQuestionAnswered, type QuestionAnswer } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { QuestionBlock } from './QuestionBlock';
import { QuestionAskedContext, isMarkedNotTrue, toggleNotTrue, youAskedLine } from './QuestionGoal';

const hasDom = typeof document !== 'undefined';

const BIG = `:::question
Which retry policy for the uploader?
Goal: Uploads finish on bad Wi-Fi without anyone pressing Retry.
Stakes: Every mobile upload. A wrong pick means a week of support tickets.

- [ ] A · Fixed 2 s, three tries
- [ ] B · Back off up to 5 minutes

Recommended: B · Back off up to 5 minutes
Why: It fixes the hotel case with two days of work and nothing new to store.
Assumes: Files are under 50 MB; The app stays open while uploading; Most drops end within 3 minutes
:::`;

const NO_GOAL = BIG.replace(/^Goal:.*\n/m, '');

const SMALL = `:::question
Log retries to the console or to a file?

- [ ] Console
- [ ] File

Recommended: Console
Why: The console is enough while we test; a file needs cleanup rules.
:::`;

const ASKED = 'Uploads keep failing on hotel Wi-Fi. Make them finish without me pressing Retry.';

const indexedOf = (doc: string) => indexQuestionBlocks(parseMarkdownToBlocks(doc))[0]!;

let root: Root | null = null;
let host: HTMLElement | null = null;
let answers: (QuestionAnswer | null)[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  answers = [];
});

function Harness({ doc, initial, readOnly = false }: { doc: string; initial?: QuestionAnswer; readOnly?: boolean }) {
  const indexed = indexedOf(doc);
  const [answer, setAnswer] = useState<QuestionAnswer | undefined>(initial);
  return (
    <QuestionBlock
      blockId="b1"
      indexed={indexed}
      total={1}
      answer={answer}
      onAnswer={
        readOnly
          ? undefined
          : (_id, next) => {
              answers.push(next);
              setAnswer(next ?? undefined);
            }
      }
    />
  );
}

function mount(node: React.ReactNode): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
  return host;
}

function markup(node: React.ReactNode): string {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const r = createRoot(el);
  act(() => r.render(node));
  // React's ids count up across roots: the same card mounted twice differs only there.
  const html = el.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
  act(() => r.unmount());
  el.remove();
  return html;
}

const notTrueButtons = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('button[data-question-not-true]')];
const note = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('textarea[aria-labelledby^="q-note-"]');

function typeInto(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('note helpers', () => {
  test('toggleNotTrue adds the line after the person\'s words and takes exactly it out again', () => {
    expect(toggleNotTrue('', 'a')).toBe('Not true: a');
    expect(toggleNotTrue('keep this', 'a')).toBe('keep this\nNot true: a');
    expect(toggleNotTrue(toggleNotTrue('keep this', 'a'), 'a')).toBe('keep this');
    expect(toggleNotTrue('Not true: a\nmine\nNot true: b', 'a')).toBe('mine\nNot true: b');
    expect(isMarkedNotTrue('mine\n  Not true: b  ', 'b')).toBe(true);
    expect(isMarkedNotTrue('Not true: bb', 'b')).toBe(false);
  });

  test('youAskedLine keeps one line and cuts a long message on a word with an ellipsis', () => {
    expect(youAskedLine('one\n\ntwo   three')).toBe('one two three');
    const cut = youAskedLine('word '.repeat(60));
    expect(cut!.length).toBeLessThanOrEqual(141);
    expect(cut!.endsWith('word…')).toBe(true);
  });

  test('pressing again takes out one line, the last, and leaves the same words the person typed above it', () => {
    expect(toggleNotTrue('Not true: a\nmine\nNot true: a', 'a')).toBe('Not true: a\nmine');
    expect(isMarkedNotTrue(toggleNotTrue('Not true: a\nmine\nNot true: a', 'a'), 'a')).toBe(true);
  });

  test('youAskedLine shows plain words: no markup, no picture path, nothing when no words are left', () => {
    expect(youAskedLine('# Fix **the** _upload_ `retry`\n\n> - [ ] see [the log](https://x.test/a.log)')).toBe('Fix the upload retry see the log');
    expect(youAskedLine('![](/Users/someone/shot.png)')).toBeNull();
    expect(youAskedLine('![/Users/someone/shot.png](/Users/someone/shot.png)')).toBeNull();
    expect(youAskedLine('Look ![the broken drawer](/abs/drawer.png) here')).toBe('Look the broken drawer here');
    expect(youAskedLine('```ts\nconst a = 1;\n```')).toBeNull();
    expect(youAskedLine('Before\n~~~\n/abs/secret/path\n~~~\nafter')).toBe('Before after');
    expect(youAskedLine('keep snake_case_names and 2 items')).toBe('keep snake_case_names and 2 items');
    for (const line of [youAskedLine('![a](/abs/x.png) b ![](/abs/y.png)'), youAskedLine('[x](/abs/z.png)')]) expect(line ?? '').not.toContain('/abs/');
  });

  test('youAskedLine never cuts inside an emoji', () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (let pad = 0; pad < 3; pad++) {
      const line = youAskedLine(`${'a'.repeat(130 + pad)}${'😀'.repeat(40)}`)!;
      expect(line.endsWith('…')).toBe(true);
      expect(lone.test(line)).toBe(false);
    }
  });
});

describe.skipIf(!hasDom)('Goal, You asked and Assumes on the card', () => {
  test('a Goal line sits under the prompt, above Stakes, and wins over You asked', () => {
    const el = mount(
      <QuestionAskedContext.Provider value={ASKED}>
        <Harness doc={BIG} />
      </QuestionAskedContext.Provider>,
    );
    const parts = [...el.querySelectorAll('[data-question-part]')].map((p) => p.getAttribute('data-question-part'));
    expect(parts.slice(0, 3)).toEqual(['prompt', 'goal', 'stakes']);
    // A badge row: the badge says the word, the part holds the agent's words, a screen reader hears "Goal: …" once.
    expect(el.querySelector('[data-question-part="goal"]')!.textContent).toBe('Uploads finish on bad Wi-Fi without anyone pressing Retry.');
    expect(el.querySelector('[data-question-row="goal"] [data-question-badge]')!.textContent).toBe('Goal');
    expect(el.querySelector('[data-question-part="goal"]')!.parentElement!.querySelector('.sr-only')!.textContent).toBe('Goal: ');
    expect(el.querySelector('[data-question-part="you-asked"]')).toBeNull();
  });

  test('with no Goal, a weighty question quotes the person\'s first message; without the host\'s words it shows nothing', () => {
    const el = mount(
      <QuestionAskedContext.Provider value={ASKED}>
        <Harness doc={NO_GOAL} />
      </QuestionAskedContext.Provider>,
    );
    expect(el.querySelector('[data-question-part="you-asked"]')!.textContent).toBe(`“${ASKED}”`);
    expect(el.querySelector('[data-question-row="you-asked"] [data-question-badge]')!.textContent).toBe('You asked');
    act(() => root!.render(<Harness doc={NO_GOAL} />));
    expect(el.querySelector('[data-question-part="you-asked"]')).toBeNull();
    expect(el.querySelector('[data-question-part="goal"]')).toBeNull();
  });

  test('a small question renders exactly the same markup with and without the host\'s words', () => {
    const plain = markup(<Harness doc={SMALL} />);
    const withAsked = markup(
      <QuestionAskedContext.Provider value={ASKED}>
        <Harness doc={SMALL} />
      </QuestionAskedContext.Provider>,
    );
    expect(withAsked).toBe(plain);
    expect(plain).not.toContain('You asked');
    expect(plain).not.toContain('data-question-part="assumes"');
  });

  test('"Not true?" adds its line to the note and opens it; again, it takes only that line out', () => {
    const el = mount(<Harness doc={BIG} />);
    expect(note(el)).toBeNull();
    const [first, second] = notTrueButtons(el);
    expect(first!.getAttribute('aria-pressed')).toBe('false');
    act(() => second!.click());
    expect(answers.at(-1)?.note).toBe('Not true: The app stays open while uploading');
    expect(note(el)!.value).toBe('Not true: The app stays open while uploading');
    expect(notTrueButtons(el)[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(notTrueButtons(el)[1]!.textContent).toBe('Not true');
    expect(notTrueButtons(el)[0]!.getAttribute('aria-pressed')).toBe('false');

    // The person's own words stay when a line is added and taken out around them.
    typeInto(note(el)!, 'Not true: The app stays open while uploading\nIt is a kiosk app.');
    act(() => notTrueButtons(el)[0]!.click());
    expect(note(el)!.value).toBe('Not true: The app stays open while uploading\nIt is a kiosk app.\nNot true: Files are under 50 MB');
    act(() => notTrueButtons(el)[1]!.click());
    expect(note(el)!.value).toBe('It is a kiosk app.\nNot true: Files are under 50 MB');
    expect(notTrueButtons(el)[1]!.getAttribute('aria-pressed')).toBe('false');
    expect(notTrueButtons(el)[0]!.getAttribute('aria-pressed')).toBe('true');
  });

  test('the control\'s accessible name stays "Not true" when pressed; aria-pressed carries the state', () => {
    const el = mount(<Harness doc={BIG} />);
    expect(notTrueButtons(el)[0]!.getAttribute('aria-label')).toBe('Not true');
    expect(notTrueButtons(el)[0]!.textContent).toBe('Not true?');
    act(() => notTrueButtons(el)[0]!.click());
    expect(notTrueButtons(el)[0]!.getAttribute('aria-label')).toBe('Not true');
    expect(notTrueButtons(el)[0]!.getAttribute('aria-pressed')).toBe('true');
  });

  test('marking an assumption with no pick is the same note-only draft typing those words in Add note makes', () => {
    const el = mount(<Harness doc={BIG} />);
    act(() => notTrueButtons(el)[0]!.click());
    const fromToggle = answers.at(-1)!;
    expect(fromToggle.selected).toEqual([]);
    expect(isQuestionAnswerEmpty(fromToggle)).toBe(false);
    expect(isQuestionAnswered(fromToggle)).toBe(false);
    // Clear it, then type the same words into the note box: the same answer.
    act(() => notTrueButtons(el)[0]!.click());
    expect(answers.at(-1)).toBeNull();
    act(() => root!.unmount());
    root = null;
    answers = [];
    const typed = mount(<Harness doc={BIG} initial={{ ...fromToggle, note: 'x' }} />);
    typeInto(note(typed)!, 'Not true: Files are under 50 MB');
    expect(answers.at(-1)).toEqual(fromToggle);
  });

  test('with the line typed by the person and added by the control, pressing again takes out only the added one', () => {
    const el = mount(<Harness doc={BIG} />);
    act(() => notTrueButtons(el)[0]!.click());
    // The person typed the same line above the one the control added.
    typeInto(note(el)!, 'Not true: Files are under 50 MB\nmine\nNot true: Files are under 50 MB');
    act(() => notTrueButtons(el)[0]!.click());
    expect(note(el)!.value).toBe('Not true: Files are under 50 MB\nmine');
  });

  test('the note is the record: deleting the line by hand un-presses the control', () => {
    const el = mount(<Harness doc={BIG} />);
    act(() => notTrueButtons(el)[2]!.click());
    expect(notTrueButtons(el)[2]!.getAttribute('aria-pressed')).toBe('true');
    typeInto(note(el)!, 'changed my mind');
    expect(notTrueButtons(el)[2]!.getAttribute('aria-pressed')).toBe('false');
    expect(el.querySelectorAll('[data-question-assumption][data-not-true]').length).toBe(0);
  });

  test('each control names its assumption for a screen reader and has a phone-sized target', () => {
    const el = mount(<Harness doc={BIG} />);
    const items = [...el.querySelectorAll('[data-question-assumption]')];
    expect(items.length).toBe(3);
    for (const [i, button] of notTrueButtons(el).entries()) {
      expect(button.type).toBe('button');
      const described = document.getElementById(button.getAttribute('aria-describedby')!)!;
      expect(items[i]!.contains(described)).toBe(true);
      expect(described.textContent).toBe(['Files are under 50 MB', 'The app stays open while uploading', 'Most drops end within 3 minutes'][i]!);
      // Touch: a 24 px box centred on the control, in a line padded to a 26 px pitch: no box reaches a neighbour.
      expect(button.className).toContain('pointer-coarse:before:inset-y-[calc(50%-12px)]');
      expect(items[i]!.className).toContain('pointer-coarse:py-1');
      // Two columns (icon | words): the control flows in the words' column, so a wrap never leaves the icon alone.
      expect([...items[i]!.children].map((c) => c.hasAttribute('aria-hidden') ? 'icon' : c.hasAttribute('data-question-assumption-words') ? 'words' : c.tagName)).toEqual(['icon', 'words']);
      expect(button.parentElement!.hasAttribute('data-question-assumption-words')).toBe(true);
    }
    const list = el.querySelector('[data-question-part="assumes"] ul')!;
    expect(document.getElementById(list.getAttribute('aria-labelledby')!)!.textContent).toBe('Assumes:');
  });

  test('a read-only (answered) card shows the assumptions as text, marking the ones its sent note says are not true', () => {
    const q = indexedOf(BIG).question;
    const sent: QuestionAnswer = { v: 1, key: q.key, kind: 'single', prompt: q.prompt, selected: ['A · Fixed 2 s, three tries'], note: 'Not true: Files are under 50 MB' };
    const el = mount(<Harness doc={BIG} readOnly initial={sent} />);
    expect(notTrueButtons(el).length).toBe(0);
    const marked = [...el.querySelectorAll('[data-question-assumption][data-not-true]')];
    expect(marked.length).toBe(1);
    expect(marked[0]!.textContent).toContain('Files are under 50 MB');
    expect(marked[0]!.querySelector('[data-question-not-true-sent]')!.textContent).toBe('Not true');
  });
});

/**
 * Right-to-left text in rendered markdown and the composer (#2295).
 *
 * What regresses if this fails:
 * - a Hebrew or Arabic paragraph, heading, list item, quote, alert or table cell stops taking its own direction
 *   (`dir="auto"` per block, so the browser reads it from the block's first letter) and reads left to right again;
 * - a code fence or an inline code span inside a Hebrew sentence is turned around with the sentence (code stays
 *   `dir="ltr"`, inline code isolated so a path keeps its punctuation in place);
 * - the composer's textarea and its highlight mirror lay lines out by different rules, so a mention or skill
 *   highlight drifts off its word in a right-to-left line;
 * - a grouped question card's agent-written lines (Stakes, Why, an assumption) stop taking their own direction;
 * - an English-only document draws anything other than it did before the change: its markup must equal what
 *   origin/main drew (rtlText.english.html, written by this file on main at 914d773bec) once the added `dir`
 *   attributes and bidi classes are removed and the logical spacing classes are read back as the physical ones.
 *
 * A change to the English markup made on purpose writes the fixture again: RTL_ENGLISH_WRITE=1 with DOM_TESTS=1.
 *
 * DOM-gated (DOM_TESTS=1), from tests/dom-test-list.txt.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComposerTokenTextareaProps } from './ComposerTokenTextarea';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from '../utils/parser';

const hasDom = typeof document !== 'undefined';
const { RenderedMarkdown } = (hasDom ? await import('./RenderedMarkdown') : {}) as typeof import('./RenderedMarkdown');
const { ComposerTokenTextarea } = (hasDom ? await import('./ComposerTokenTextarea') : {}) as typeof import('./ComposerTokenTextarea');

const { QuestionBlock } = (hasDom ? await import('./blocks/QuestionBlock') : {}) as typeof import('./blocks/QuestionBlock');

const ENGLISH_FIXTURE = join(import.meta.dir, 'rtlText.english.html');
const WRITE = process.env.RTL_ENGLISH_WRITE === '1';

/** A made-up message about the harbor project: Hebrew, Arabic and English blocks, mixed. */
const MIXED = [
  '## סיכום הפריסה',
  '',
  'הפריסה של harbor לסביבת הבדיקות הסתיימה. הגרסה החדשה רצה עכשיו על שלושה שרתים.',
  '',
  'The deploy of harbor to staging finished. Rollback is ready if needed.',
  '',
  '- בדקו את הקובץ `config/harbor.yml` לפני ההפצה.',
  '- Restart the queue worker after the deploy.',
  '- يجب تحديث ملف `deploy/harbor.sh` قبل الإصدار القادم.',
  '',
  '> تم الإبلاغ عن خطأ: الخادم يتوقف عند تحميل ملفات كبيرة.',
  '',
  '> [!WARNING]',
  '> אל תפעילו את harbor מחדש בזמן ההעברה.',
  '',
  '| רכיב | מצב |',
  '| --- | --- |',
  '| api | פועל |',
  '| worker | מושהה |',
  '',
  '```sh',
  'harbor deploy --env staging',
  '```',
].join('\n');

/** The same kinds of blocks, English only. */
const ENGLISH = [
  '# Harbor deploy notes',
  '',
  'The deploy of harbor to staging finished. Check `config/harbor.yml` and #a1b2c3 before the next run.',
  '',
  '1. Build the image',
  '2. Push it',
  '   - tag it `v2.4.1`',
  '- [x] Migrate the queue',
  '- [ ] Restart the worker',
  '',
  '> The worker stalls on large uploads.',
  '>',
  '> It recovers after a restart.',
  '',
  '> Before the fix:',
  '>',
  '> ```',
  '> harbor restart worker',
  '> ```',
  '',
  '> [!NOTE]',
  '> **Rollback ready**',
  '> Run the rollback script if needed:',
  '> - keep the logs',
  '> - tell the on-call',
  '',
  ':::warning',
  'Do not restart harbor during a migration.',
  ':::',
  '',
  '| Component | State | Uptime |',
  '| --- | --- | --- |',
  '| api | running | 99.9 |',
  '| worker | paused | 97.2 |',
  '',
  '```sh',
  'harbor deploy --env staging',
  '```',
].join('\n');

const draw = (markdown: string): HTMLElement => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(RenderedMarkdown, { markdown }));
  return host;
};

describe.skipIf(!hasDom)('right-to-left text in rendered markdown', () => {
  test('every block takes its own direction; code stays left to right', () => {
    const el = draw(MIXED);
    const auto = (node: Element | null) => node?.getAttribute('dir');

    expect(auto(el.querySelector('h2'))).toBe('auto');
    const paragraphs = [...el.querySelectorAll('p[data-block-id]')];
    expect(paragraphs.length).toBe(2);
    for (const p of paragraphs) expect(auto(p)).toBe('auto');

    const items = [...el.querySelectorAll('[data-rich-list-level]')] as HTMLElement[];
    expect(items.length).toBe(3);
    for (const item of items) {
      expect(auto(item)).toBe('auto');
      // The indent is on the item's starting side, not always the left.
      expect(item.getAttribute('style')).toContain('margin-inline-start');
      expect(item.getAttribute('style')).not.toContain('margin-left');
    }

    const quote = el.querySelector('blockquote')!;
    expect(auto(quote)).toBe('auto');
    expect(quote.className.split(' ')).toEqual(expect.arrayContaining(['border-s-2', 'ps-4']));

    const alert = el.querySelector('[data-block-type="alert"]')!;
    expect(auto(alert)).toBe('auto');
    // The English type word ("Warning") has a direction of its own, so it does not decide the alert's.
    expect(auto(alert.querySelector('.alert-title > span'))).toBe('auto');

    const cells = [...el.querySelectorAll('th, td')];
    expect(cells.length).toBe(6);
    for (const cell of cells) expect(auto(cell)).toBe('auto');
    // The columns keep their order: no direction on the table itself.
    expect(el.querySelector('table')!.hasAttribute('dir')).toBe(false);

    expect(auto(el.querySelector('pre'))).toBe('ltr');
    const codes = [...el.querySelectorAll('[data-rich-list-level] code')];
    expect(codes.map((c) => c.textContent)).toEqual(['config/harbor.yml', 'deploy/harbor.sh']);
    for (const code of codes) {
      expect(auto(code)).toBe('ltr');
      expect(code.className.split(' ')).toContain('[unicode-bidi:isolate]');
    }
  });

  test('an English-only document draws what main drew, but for the added direction attributes and classes', () => {
    const drawn = draw(ENGLISH).innerHTML;
    // The physical spacing classes main used and the logical ones that replace them (the same pixels left to right).
    const asMain: Record<string, string> = {
      'border-s-2': 'border-l-2', 'ps-4': 'pl-4', 'pe-3': 'pr-3', 'border-s-[3px]': 'border-l-[3px]', 'ps-5': 'pl-5', 'ps-6': 'pl-6', 'text-start': 'text-left',
    };
    // min-w-0: a long word in a list item wraps in WebKit (ListItemBody).
    const added = new Set(['[unicode-bidi:isolate]', 'min-w-0']);
    const normalized = drawn
      .replace(/ dir="(auto|ltr)"/g, '')
      .replace(/ class="([^"]*)"/g, (_, cls: string) => ` class="${cls.split(' ').filter((c) => !added.has(c)).map((c) => asMain[c] ?? c).join(' ')}"`)
      .replace(/margin-inline-start:/g, 'margin-left:')
      .replace(/ data-table-line-offset="\d+"/g, ''); // Where a row stands in the source, for feedback; not drawn.
    // The fixture holds main's markup, so a rewrite stores the normalized form.
    if (WRITE) {
      writeFileSync(ENGLISH_FIXTURE, normalized);
      return;
    }
    expect(existsSync(ENGLISH_FIXTURE)).toBe(true);
    const main = readFileSync(ENGLISH_FIXTURE, 'utf8');
    // Something was added (the check is not vacuous), and nothing else changed.
    expect(drawn).not.toBe(main);
    expect(normalized).toBe(main);
  });
});

describe.skipIf(!hasDom)('right-to-left text on a grouped question card', () => {
  test("the agent's Stakes, Why and assumption take their own direction; the spoken labels stay out of it", () => {
    const doc = [
      ':::question',
      'למחוק את אב הטיפוס הישן?',
      'Stakes: משחרר את הכתובות הישנות ומסיים את החיוב החודשי.',
      'Assumes: אף אחד מחוץ לצוות לא פותח את הכתובות הישנות',
      '',
      '- [ ] כן, למחוק הכול',
      '- [ ] לא עכשיו',
      '',
      'Recommended: כן, למחוק הכול',
      'Why: אין בקשות כבר 14 יום.',
      ':::',
    ].join('\n');
    const indexed = indexQuestionBlocks(parseMarkdownToBlocks(doc), { contractLines: true, optionLines: true, changeLines: true })[0]!;
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(createElement(QuestionBlock, { blockId: 'b1', indexed, total: 1, answer: undefined, onAnswer: () => {} }));

    const stakes = host.querySelector('[data-question-part="stakes"]')!;
    expect(stakes.textContent).toContain('משחרר');
    // The line's block holds the direction; the sr-only "Stakes:" before the words has its own, so it is skipped.
    const line = stakes.closest('p')!;
    expect(line.getAttribute('dir')).toBe('auto');
    expect(line.querySelector('.sr-only')!.getAttribute('dir')).toBe('auto');

    const why = host.querySelector('[data-question-part="why"]')!;
    expect(why.textContent).toContain('אין בקשות');
    const whyWords = [...why.querySelectorAll('[dir="auto"]')].find((el) => el.textContent!.includes('אין בקשות') && el.querySelector('.sr-only, .font-medium'));
    expect(whyWords).toBeDefined();

    const assumption = host.querySelector('[data-question-assumption-words]')!;
    expect(assumption.textContent).toContain('אף אחד');
    expect(assumption.getAttribute('dir')).toBe('auto');
  });
});

describe.skipIf(!hasDom)('right-to-left text in the composer', () => {
  const props = (over: Partial<ComposerTokenTextareaProps>): ComposerTokenTextareaProps => ({
    value: 'שלום @Dana, הפריסה של harbor מוכנה.\nThe rollback is ready.',
    onChange: () => {},
    onKeyDown: () => {},
    onSelectCaret: () => {},
    placeholder: 'Reply',
    sizeClassName: 'min-h-10',
    textareaRef: () => {},
    tokens: [],
    skillReferences: false,
    mentionChips: { people: [{ id: 'u1', kind: 'user', label: 'Dana', detail: null, canOpen: true }] },
    listboxId: 'list',
    listboxOpen: false,
    ...over,
  });
  const drawComposer = (over: Parameters<typeof props>[0] = {}): HTMLElement => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(createElement(ComposerTokenTextarea, props(over)));
    return host;
  };

  test('the textarea and its highlight mirror lay every line out by the same rules', () => {
    const el = drawComposer();
    const textarea = el.querySelector('textarea')!;
    const mirror = el.querySelector('[data-pn-mobile-editable-mirror]')!;
    expect(mirror).not.toBeNull();
    // The mention is highlighted in the mirror, on its own word.
    expect([...mirror.querySelectorAll('span')].some((s) => s.textContent === '@Dana')).toBe(true);
    for (const box of [textarea, mirror]) {
      expect(box.getAttribute('dir')).toBe('auto');
      expect(box.className.split(' ')).toContain('[unicode-bidi:plaintext]');
    }
  });

  test('a composer with nothing to highlight still gives each line its own direction', () => {
    const el = drawComposer({ mentionChips: null });
    expect(el.querySelector('[data-pn-mobile-editable-mirror]')).toBeNull();
    const textarea = el.querySelector('textarea')!;
    expect(textarea.getAttribute('dir')).toBe('auto');
    expect(textarea.className.split(' ')).toContain('[unicode-bidi:plaintext]');
  });
});

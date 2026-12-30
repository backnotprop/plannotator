/**
 * Who draws the words in the composer (ComposerTokenTextarea): the textarea itself whenever the mirror has nothing to
 * paint, the mirror only once a token is in the words.
 *
 * The caret is always the textarea's. When the mirror draws plain words, an engine that lays a textarea out a little
 * differently from a div (iOS insets a textarea's text a few px) wraps the two a line apart, and the caret sits ahead
 * of the words the person sees. With nothing to paint, the textarea's own glyphs show and the mirror only lays out.
 *
 * DOM-gated (DOM_TESTS=1), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SkillReferenceToken } from '../utils/skillReferences';
import type { ComposerMirrorPaint } from './ComposerTokenTextarea';

const hasDom = typeof document !== 'undefined';
const { ComposerTokenTextarea } = (hasDom ? await import('./ComposerTokenTextarea') : {}) as typeof import('./ComposerTokenTextarea');

const WORDS = 'give them life. Similar to $write-better';
const SKILL: SkillReferenceToken = {
  start: WORDS.indexOf('$'),
  end: WORDS.length,
  entry: { name: 'write-better', root: 'claude', description: 'Improve prose', humanOnly: false },
};

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function render(value: string, tokens: SkillReferenceToken[], mirrorPaint?: ComposerMirrorPaint) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(
      <ComposerTokenTextarea
        value={value}
        onChange={() => {}}
        onKeyDown={() => {}}
        onSelectCaret={() => {}}
        placeholder="Write a reply"
        sizeClassName=""
        textareaRef={() => {}}
        tokens={tokens}
        skillReferences
        mentionChips={{ people: [] }}
        listboxId="lb"
        listboxOpen={false}
        mirrorPaint={mirrorPaint}
      />,
    );
  });
}

const mirror = () => host!.querySelector<HTMLElement>('[data-pn-mobile-editable-mirror]')!;
const field = () => host!.querySelector('textarea')!;
/** Which layer shows the words: the textarea (its own glyphs, mirror hidden) or the mirror (textarea's transparent). */
const painter = () => {
  const own = field().classList.contains('pn-ref-composing');
  const hidden = mirror().style.visibility === 'hidden';
  if (own && hidden) return 'textarea';
  if (!own && !hidden) return 'mirror';
  return `mixed (textarea own glyphs ${own}, mirror hidden ${hidden})`;
};

describe.if(hasDom)('who draws the words', () => {
  test('plain words: the textarea draws them; a token switches the mirror on and back off', async () => {
    const plain = WORDS.slice(0, SKILL.start);
    await render(plain, []);
    expect(painter()).toBe('textarea');
    // The hidden mirror still holds the words, so anything measuring the caret from it still lines up.
    expect(mirror().textContent).toBe(`${plain}\n`);

    await render(WORDS, [SKILL]);
    expect(painter()).toBe('mirror');
    expect(mirror().querySelector('[data-skill-ref-token="write-better"]')?.textContent).toBe('$write-better');

    await render(plain, []);
    expect(painter()).toBe('textarea');
  });

  test('paint that is not in the words (the voice marker) keeps the mirror on', async () => {
    await render('Similar to', [], { at: 10, node: <span data-paint="" /> });
    expect(painter()).toBe('mirror');
  });

  test('composition draws in the textarea, with a token too', async () => {
    await render(WORDS, [SKILL]);
    await act(async () => {
      field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    expect(painter()).toBe('textarea');
    await act(async () => {
      field().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    expect(painter()).toBe('mirror');
  });
});

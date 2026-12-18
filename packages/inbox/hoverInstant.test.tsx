/**
 * A hover in the Inbox lands at once: the rows, choices and controls a person points at all day take their hover
 * fill and colour in the same frame, with no fade (owner, 2026-12-08, on the sent reply's feedback rows: a hover
 * that fades "feels slow").
 *
 * What this catches: ui's theme.css gives every element a 150 ms fade of its colour, fill, border and shadow (`*`).
 * The Inbox cancels it at zero specificity after theme.css: in inbox.css for the window, and in the app's own
 * apps/inbox/index.css for what is drawn on <body> (menus, dialogs); losing either rule, importing theme.css after
 * them, or a control growing its own colour transition again brings the fade back. The cascade
 * is worked out over the shipped sheets in apps/inbox/index.css's order (cssCascade.testing.ts); the rows are the
 * real components.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { loadCascade, type Cascade } from './cssCascade.testing';

const hasDom = typeof document !== 'undefined';
const { SentFeedbackRows } = (hasDom ? await import('./parts/SentFeedback/SentFeedback') : {}) as typeof import('./parts/SentFeedback/SentFeedback');
const { QuestionBlock } = (hasDom ? await import('@plannotator/ui/components/blocks/QuestionBlock') : {}) as typeof import('@plannotator/ui/components/blocks/QuestionBlock');
const { indexQuestionBlocks } = (hasDom ? await import('@plannotator/core/question-block') : {}) as typeof import('@plannotator/core/question-block');
const { parseMarkdownToBlocks } = (hasDom ? await import('@plannotator/ui/utils/parser') : {}) as typeof import('@plannotator/ui/utils/parser');
const { CopyFileButton } = (hasDom ? await import('./components/CopyFileButton') : {}) as typeof import('./components/CopyFileButton');

const repo = resolve(import.meta.dir, '../..');
const read = (rel: string) => readFileSync(join(repo, rel), 'utf8');
/** The colour properties a hover paints with, and `all`. */
const COLOUR = /(^|[\s,])(all|color|background-color|background|border-color|box-shadow)(?=$|[\s,])/;

/**
 * The Inbox app's cascade as apps/inbox/index.css builds it: theme.css, the app sheet's own rules (they sit right
 * after theme.css's import), then inbox.css and the feedback rows' own sheet.
 */
function shippedCss(): string {
  const index = read('apps/inbox/index.css');
  const theme = index.indexOf('@import "../../packages/ui/theme.css"');
  const inbox = index.indexOf('@import "../../packages/inbox/inbox.css"');
  expect(theme).toBeGreaterThan(-1);
  expect(inbox).toBeGreaterThan(theme);
  return [read('packages/ui/theme.css'), index, read('packages/inbox/inbox.css'), read('packages/inbox/parts/SentFeedback/sentFeedback.css')].join('\n');
}

/**
 * The colour transition `el` would run on a hover (empty: it lands at once). A control's own `transition` comes from a
 * class rule, which outranks the `*`-level `transition-property` rules; without one, the `*`-level rule decides.
 */
function fades(cascade: Cascade, el: Element): string[] {
  const own = cascade.resolved(el, 'transition')?.trim();
  if (own !== undefined) return own !== 'none' && COLOUR.test(own) ? [`transition: ${own}`] : [];
  const props = cascade.resolved(el, 'transition-property')?.trim();
  return props && props !== 'none' && COLOUR.test(props) ? [`transition-property: ${props}`] : [];
}

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

describe.skipIf(!hasDom)('a hover lands at once', () => {
  test('the feedback rows of a sent reply, its "Show more" and "What <agent> got" take no fade', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: `r${i}`, icon: 'comment' as const, anchor: `berth ${i}`, quoted: true, label: null, words: `Note ${i} for Bob Tully`, whole: `Note ${i} for Bob Tully`, muted: false, jump: null }));
    const el = await mount(<SentFeedbackRows groups={[{ id: 'g1', title: 'On your message', noun: 'comment', rows }]} onOpen={() => {}} />);
    const cascade = loadCascade(shippedCss());
    const row = el.querySelector('[data-sent-row]')!;
    expect(row).not.toBeNull();
    expect(fades(cascade, row)).toEqual([]);
    expect(fades(cascade, el.querySelector('[data-sent-more]')!)).toEqual([]);
  });

  test('a question card\'s choices take no fade', async () => {
    const [q] = indexQuestionBlocks(parseMarkdownToBlocks(':::question\nShip the overnight run tonight?\n\n- [ ] Yes, tonight\n- [ ] No, wait for Monday\n:::\n'));
    const el = await mount(<QuestionBlock blockId={q!.blockId} indexed={q!} total={1} />);
    const options = [...el.querySelectorAll('[data-question-option]')];
    expect(options.length).toBe(2);
    const cascade = loadCascade(shippedCss());
    for (const option of options) expect(fades(cascade, option)).toEqual([]);
  });

  test('a code pane\'s Copy file takes no fade', async () => {
    const el = await mount(<CopyFileButton text="export const berth = 4;" name="berth.ts" sent={false} announce={() => {}} />);
    const button = el.querySelector('.ib-copyfile');
    expect(button).not.toBeNull();
    expect(fades(loadCascade(shippedCss()), button!)).toEqual([]);
  });

  test('a menu or dialog drawn on <body>, outside the window, takes no fade', () => {
    // ui's dropdown menus, dialogs and the image lightbox portal to <body>, where no `.pn-inbox` rule reaches.
    const portal = document.createElement('div');
    portal.setAttribute('role', 'menu');
    portal.innerHTML = '<div role="menuitem" class="flex px-2 py-1.5 hover:bg-muted">Mark read</div><button type="button" class="hover:bg-muted">Cancel</button>';
    document.body.appendChild(portal);
    try {
      const cascade = loadCascade(shippedCss());
      for (const control of portal.querySelectorAll('[role="menuitem"], button')) expect(fades(cascade, control)).toEqual([]);
    } finally {
      portal.remove();
    }
  });

  test('the sidebar\'s rows, the list\'s bands and buttons take no fade', async () => {
    // Stand-ins with the real class names: these rows live inside the sidebar and list, too big to mount here.
    const el = await mount(
      <>
        <button type="button" className="ib-nav">Inbox</button>
        <button type="button" className="ib-pin">harbor</button>
        <button type="button" className="ib-side-sec">Projects</button>
        <button type="button" className="ib-band">Waiting on you</button>
        <button type="button" className="ib-iconbtn">⋯</button>
        <button type="button" className="ib-btn">Reply</button>
        <div className="ib-pfoot"><button type="button" className="ib-btn">Send</button></div>
        <div role="menu"><div role="menuitem" className="ib-pmi">Mark read</div></div>
      </>,
    );
    const cascade = loadCascade(shippedCss());
    for (const control of el.querySelectorAll('button, .ib-pmi')) {
      expect({ control: control.outerHTML, fades: fades(cascade, control) }).toEqual({ control: control.outerHTML, fades: [] });
    }
  });
});

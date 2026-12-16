/**
 * Assertions compare strings, never elements: a failed `expect(element)` makes bun print a happy-dom node, which can
 * take the test process down instead of failing the test.
 *
 * The panel's markup holds still while its comment card becomes its own export (components/AnnotationCard.tsx), so a
 * second host can lay cards out itself. The failure this catches: a move that drops, adds or reorders an element, a
 * class, a data attribute, an aria name or a role that Plannotator's plan review, annotate and the Inbox (and their
 * CSS and tests) rely on. For each state the panel is mounted with the same props, reached by the same steps, and its
 * outerHTML must equal, byte for byte, what the panel drew before the move
 * (test-setup/fixtures/annotation-panel-parity/<state>.html, captured on main at 9ecdd463c6). One thing is normalized
 * first: React's useId numbers (a page-wide counter). Times are relative ("5m"), so they read the same on every run.
 *
 * A change to the panel made on purpose writes them again: ANNOTATION_PANEL_PARITY_WRITE=1 with DOM_TESTS=1.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { AnnotationPanel } from './AnnotationPanel';
import { QuestionBlock } from './blocks/QuestionBlock';
import { AnnotationType, type Annotation, type CodeAnnotation, type EditorAnnotation } from '../types';
import { parseMarkdownToBlocks } from '../utils/parser';
import { buildQuestionPanelRows, questionAnswerToAnnotation } from '../utils/questionAnswers';
import type { MentionSource } from '../utils/mentions';

const hasDom = typeof document !== 'undefined';
const FIXTURES = join(import.meta.dir, '..', 'test-setup', 'fixtures', 'annotation-panel-parity');
const WRITE = process.env.ANNOTATION_PANEL_PARITY_WRITE === '1';

// Five minutes ago (and a little): every byline reads "5m" whenever the test runs.
const T = Date.now() - 5 * 60_000 - 5_000;

const ann = (over: Partial<Annotation> & { id: string }): Annotation => ({
  blockId: 'b1',
  startOffset: 0,
  endOffset: 5,
  type: AnnotationType.COMMENT,
  originalText: 'the retry loop',
  createdA: T,
  author: 'Ada Novak',
  ...over,
});

const ONE = ann({ id: 'a1', text: 'Back off two, four and eight seconds.' });
const SEVERAL: Annotation[] = [
  ONE,
  ann({ id: 'a2', type: AnnotationType.DELETION, originalText: 'strike this line', createdA: T + 1 }),
  ann({ id: 'a3', type: AnnotationType.GLOBAL_COMMENT, text: 'A note on the whole plan.', originalText: '', createdA: T + 2, author: 'Bob Tully' }),
  ann({ id: 'a4', text: 'With a picture.', createdA: T + 3, images: [{ path: '/tmp/shot.png', name: 'shot.png' }, { path: '/tmp/log.txt', name: 'log.txt', kind: 'file' }] }),
  ann({ id: 'a5', text: 'On a diff.', createdA: T + 4, diffContext: 'added', pageUrl: 'https://example.com/page' }),
];
const REPLIES: Annotation[] = [
  ONE,
  ann({ id: 'r1', text: 'Agreed, and cap it.', createdA: T + 1, inReplyTo: 'a1', author: 'Charlie Dunn' }),
  ann({ id: 'r2', text: 'Capped at thirty.', createdA: T + 2, inReplyTo: 'r1' }),
  ann({ id: 'a6', text: 'A second thread.', createdA: T + 3 }),
];
const REGION = ann({
  id: 'g1',
  text: 'This swatch is too dark.',
  originalText: '',
  imageRegion: { v: 1, src: 'figures/status-colors.png', sourceLine: 3, box: { x: 10, y: 10, w: 50, h: 50 }, naturalWidth: 2000, naturalHeight: 1000 },
});
const CODE: CodeAnnotation[] = [
  { id: 'c1', type: 'comment', filePath: 'src/retry.ts', lineStart: 4, lineEnd: 9, side: 'new', text: 'Name this constant.', originalCode: 'const n = 8;', createdAt: T, author: 'Ada Novak' } as CodeAnnotation,
];
const EDITOR: EditorAnnotation[] = [
  { id: 'e1', filePath: 'src/retry.ts', selectedText: 'const n = 8;', lineStart: 4, lineEnd: 4, comment: 'From the editor.', createdAt: T } as EditorAnnotation,
];

const DOC = `# Plan

:::question
Where should conflicts live?

- [ ] Local only
- [ ] Server-side
:::
`;
const docBlocks = parseMarkdownToBlocks(DOC);
const [q1] = indexQuestionBlocks(docBlocks);
const ANSWER = questionAnswerToAnnotation(q1.blockId, { v: 1, key: q1.question.key, kind: 'single', prompt: q1.question.prompt, selected: ['Local only'] }, T);

const MENTIONS: MentionSource = { people: [{ id: 'u1', kind: 'user', label: 'Charlie Dunn', detail: null, canOpen: true }] };

const base = {
  isOpen: true,
  blocks: [],
  annotations: [] as Annotation[],
  onSelect: () => {},
  onDelete: () => {},
  onEdit: () => {},
  selectedId: null as string | null,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(ui: React.ReactElement): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(ui);
  });
  await act(async () => {});
  return host;
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

/** React's useId numbers in order of first appearance, made the same on every run. */
function normalized(html: string): string {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-v]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `_r_${ids.size}_`);
    return ids.get(id)!;
  });
}

/** The panel as drawn now, against what main drew in the same state (or written, under the WRITE switch). */
function same(el: HTMLElement, state: string) {
  const html = `${normalized(el.innerHTML)}\n`;
  expect(html.length > 20).toBe(true);
  const file = join(FIXTURES, `${state}.html`);
  if (WRITE) {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(file, html);
    return;
  }
  expect(existsSync(file)).toBe(true);
  expect(html).toBe(readFileSync(file, 'utf8'));
}

async function clickPencil(el: HTMLElement, id: string) {
  const card = el.querySelector(`[data-annotation-id="${id}"]`);
  const pencil = card?.querySelector<HTMLButtonElement>('.ml-auto button');
  expect(!!pencil).toBe(true);
  await act(async () => pencil!.click());
  await act(async () => {});
}

test('normalized: useId numbers follow their first appearance', () => {
  expect(normalized('<a id="_r_1f_" aria-controls="_r_1f_ _r_2_"></a><b id="_r_2_"></b>')).toBe('<a id="_r_0_" aria-controls="_r_0_ _r_1_"></a><b id="_r_1_"></b>');
});

describe.if(hasDom)('AnnotationPanel draws what main drew', () => {
  test('empty', async () => {
    same(await mount(<AnnotationPanel {...base} />), 'empty');
  });

  test('one comment', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={[ONE]} />), 'one');
  });

  test('several kinds: comment, deletion, global, pictures and a file, diff and page chips', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={SEVERAL} />), 'several');
  });

  test('one selected', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={SEVERAL} selectedId="a4" />), 'selected');
  });

  test('editing a comment, and a global comment', async () => {
    const el = await mount(<AnnotationPanel {...base} annotations={SEVERAL} />);
    await clickPencil(el, 'a1');
    same(el, 'editing');
    await clickPencil(el, 'a3');
    same(el, 'editing-global');
  });

  test('editing with an @ mention source', async () => {
    const el = await mount(<AnnotationPanel {...base} annotations={[ONE]} mentionSource={MENTIONS} />);
    await clickPencil(el, 'a1');
    same(el, 'editing-mentions');
  });

  test('no onEdit: no pencil', async () => {
    same(await mount(<AnnotationPanel {...base} onEdit={undefined} annotations={SEVERAL} />), 'no-edit');
  });

  test('readOnly', async () => {
    same(await mount(<AnnotationPanel {...base} readOnly annotations={SEVERAL} renderCardFooter={(a) => <span>foot {a.id}</span>} />), 'read-only');
  });

  test('header, body and footer slots: a resolved stamp, replies and Resolve', async () => {
    same(
      await mount(
        <AnnotationPanel
          {...base}
          annotations={SEVERAL}
          renderCardHeader={(a) => (a.id === 'a1' ? <span data-stamp="">Resolved</span> : null)}
          renderCardBody={(a) => (a.id === 'a4' ? <p data-body="">Host body</p> : null)}
          renderCardFooter={(a) => (
            <div>
              <button type="button">Reply</button>
              <button type="button">Resolve {a.id}</button>
            </div>
          )}
        />,
      ),
      'slots',
    );
  });

  test('cardParts: text, quote and images off', async () => {
    same(
      await mount(
        <AnnotationPanel
          {...base}
          annotations={SEVERAL}
          cardParts={(a) => (a.id === 'a1' ? { text: false } : a.id === 'a4' ? { quote: false, images: false } : {})}
          renderCardBody={(a) => (a.id === 'a1' ? <p data-body="">Words drawn by the host</p> : null)}
        />,
      ),
      'card-parts',
    );
  });

  test('cardParts text:false, then editing: the box starts empty', async () => {
    const el = await mount(<AnnotationPanel {...base} annotations={[ONE]} cardParts={() => ({ text: false })} />);
    await clickPencil(el, 'a1');
    same(el, 'card-parts-editing');
  });

  test('a comment with a question card in its body', async () => {
    const card = (
      <div className="pn-inbox">
        <AnnotationPanel
          {...base}
          annotations={[ONE]}
          renderCardBody={() => <QuestionBlock blockId={q1.blockId} indexed={q1} total={1} />}
        />
      </div>
    );
    same(await mount(card), 'question-card');
  });

  test('the Questions section, with an answer', async () => {
    const annotations = [ANSWER, ONE];
    same(
      await mount(<AnnotationPanel {...base} blocks={docBlocks} annotations={annotations} questionRows={buildQuestionPanelRows(docBlocks, annotations)} />),
      'questions',
    );
  });

  test('replies thread under their parent', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={REPLIES} selectedId="r1" />), 'replies');
  });

  test('a region comment, numbered, with its crop', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={[REGION]} imageRegionSrc={(src) => `/img/${src}`} />), 'region');
  });

  test('unanchored chip', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={SEVERAL} unanchoredIds={new Set(['a1', 'a5'])} />), 'unanchored');
  });

  test('#Heading links in comment text', async () => {
    const blocks = parseMarkdownToBlocks('# Retry policy\n\nText.\n');
    const withRef = ann({ id: 'h1', text: 'See #Retry policy for the cap.' });
    same(await mount(<AnnotationPanel {...base} blocks={blocks} annotations={[withRef]} onNavigateAnchor={() => {}} />), 'section-refs');
  });

  test('code and editor comments', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={[ONE]} codeAnnotations={CODE} editorAnnotations={EDITOR} onEditCodeAnnotation={() => {}} />), 'code-editor');
  });

  test('reopenEdit puts words back in a card', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={SEVERAL} reopenEdit={{ id: 'a1', text: 'Kept words' }} />), 'reopen-edit');
  });

  test('All files, grouped', async () => {
    const groups = [
      { path: 'plan.md', label: 'plan.md', isCurrent: true, annotations: [ONE] },
      { path: 'notes/other.md', label: 'other.md', isCurrent: false, annotations: [ann({ id: 'o1', text: 'Elsewhere.' })] },
    ];
    same(
      await mount(
        <AnnotationPanel
          {...base}
          annotations={[ONE]}
          annotationScope="all"
          onAnnotationScopeChange={() => {}}
          documentGroups={groups}
          renderCardFooter={(a) => <span>foot {a.id}</span>}
        />,
      ),
      'all-files',
    );
  });

  test('embedded, with a title note, copy and share', async () => {
    same(
      await mount(<AnnotationPanel {...base} presentation="embedded" annotations={SEVERAL} title="Comments" titleNote="By time" onQuickCopy={async () => {}} onShare={() => {}} />),
      'embedded',
    );
  });

  test('panel header with a title note, copy and share', async () => {
    same(await mount(<AnnotationPanel {...base} annotations={SEVERAL} title="Comments" titleNote="By time" onQuickCopy={async () => {}} onShare={() => {}} />), 'header-foot');
  });
});

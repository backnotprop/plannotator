/**
 * A selection waiting in the comment box keeps its place when the syntax
 * colours arrive (DOM-gated, DOM_TESTS=1).
 *
 * On a cold load a code document (or a fenced block) is drawn as plain text
 * and the colours replace the `<code>` element's contents once the grammar is
 * attached. A selection made before that swap had its highlight inside the
 * replaced contents: the highlight disappeared, and the comment saved from the
 * still-open box had an empty block id and offset 0, attached to nothing.
 *
 * `@pierre/diffs` is stood in for (`__setCodeHighlightModuleForTests`) so each
 * test decides exactly when the swap lands: after the selection, while the
 * comment box is open.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotationType, type Annotation, type Block } from '../types';
import {
  __resetCodeHighlightCacheForTests,
  __setCodeHighlightModuleForTests,
} from '../utils/codeHighlight';

const hasDom = typeof document !== 'undefined';
// Viewer and web-highlighter read the DOM at module scope; load lazily so this
// file stays inert in the DOM-less default `bun test` run.
const viewerModule = hasDom ? await import('./Viewer') : null;
const parserModule = hasDom ? await import('../utils/parser') : null;

/** Stand-in for `@pierre/diffs` whose grammar attach waits for `release()`. */
function gatedPierre(): { mod: typeof import('@pierre/diffs'); release: () => void } {
  const waiting: Array<() => void> = [];
  const mod = {
    getSharedHighlighter: () => new Promise((resolve) => waiting.push(() => resolve(undefined))),
    getHighlighterIfLoaded: () => ({
      // Two tokens per line (first character, rest) so a line is split across
      // spans after the swap, as real tokens split it.
      codeToTokens: (code: string) => ({
        tokens: code.split('\n').map((line) =>
          line.length > 1
            ? [{ content: line.slice(0, 1), color: '#79c0ff' }, { content: line.slice(1), color: '#ff7b72' }]
            : [{ content: line, color: '#79c0ff' }]),
      }),
    }),
  };
  return {
    mod: mod as unknown as typeof import('@pierre/diffs'),
    release: () => waiting.splice(0).forEach((resolve) => resolve()),
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) {
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
    __resetCodeHighlightCacheForTests();
    __setCodeHighlightModuleForTests(undefined);
  }
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

/** `keepsAdded`: the host lists each saved comment, as an app does. `saved`: the ones it lists already. */
async function mountViewer(
  blocks: Block[],
  markdown: string,
  { keepsAdded = false, saved = [] }: { keepsAdded?: boolean; saved?: Annotation[] } = {},
): Promise<{ container: HTMLElement; added: Annotation[]; viewer: React.RefObject<import('./Viewer').ViewerHandle | null> }> {
  const Viewer = viewerModule!.Viewer;
  const viewer = React.createRef<import('./Viewer').ViewerHandle>();
  const added: Annotation[] = [];
  host = document.createElement('div');
  document.body.appendChild(host);
  const Host: React.FC = () => {
    const [annotations, setAnnotations] = React.useState<Annotation[]>(saved);
    return (
      <Viewer
        ref={viewer}
        blocks={blocks}
        markdown={markdown}
        annotations={annotations}
        onAddAnnotation={(ann) => {
          added.push(ann);
          if (keepsAdded) setAnnotations((prev) => [...prev, ann]);
        }}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
      />
    );
  };
  await act(async () => {
    root = createRoot(host!);
    root.render(<Host />);
  });
  await settle();
  return { container: host!, added, viewer };
}

/** Select `length` characters from `offset` of `scope`'s text and end the drag. */
async function selectAt(scope: Element, offset: number, length: number): Promise<void> {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const locate = (target: number, end: boolean): [Text, number] => {
    let seen = 0;
    for (const node of nodes) {
      if (end ? target <= seen + node.length : target < seen + node.length) return [node, target - seen];
      seen += node.length;
    }
    throw new Error(`offset ${target} is past the text`);
  };
  const range = document.createRange();
  range.setStart(...locate(offset, false));
  range.setEnd(...locate(offset + length, true));
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await act(async () => {
    (scope.closest('article') ?? scope).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  });
  await settle();
}

async function save(text: string): Promise<void> {
  const textarea = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
  if (!textarea) throw new Error('comment box did not open');
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;
  await act(async () => {
    setter?.call(textarea, text);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = [...document.querySelectorAll<HTMLButtonElement>('[data-comment-popover] button')]
    .find((b) => b.textContent?.trim() === 'Save');
  if (!button) throw new Error('Save button missing');
  await act(async () => { button.click(); });
  await settle();
}

const codeIn = (container: HTMLElement, blockId: string): HTMLElement => {
  const code = container.querySelector<HTMLElement>(`[data-block-id="${blockId}"] code`);
  if (!code) throw new Error(`no code in ${blockId}`);
  return code;
};

/** The pending highlight inside `code`: its text and where it starts in the code's text. */
function paintedIn(code: HTMLElement): { text: string; start: number } | null {
  const marks = [...code.querySelectorAll<HTMLElement>('[data-highlight-id], [data-bind-id]')];
  if (marks.length === 0) return null;
  const before = document.createRange();
  before.setStart(code, 0);
  before.setEndBefore(marks[0]!);
  return { text: marks.map((m) => m.textContent ?? '').join(''), start: before.toString().length };
}

/** Let the gated grammar attach land, and its swap with it. */
async function colorsArrive(release: () => void, code: HTMLElement): Promise<void> {
  await act(async () => {
    release();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
  await settle();
  // The swap really happened: the code is now token spans.
  expect(code.querySelector('span[style]')).not.toBeNull();
}

const QUOTE = 'enabled: true';
// `enabled: true` is line 2 and again line 4.
const YAML = 'a:\n  enabled: true\nb:\n  enabled: true\n';

describe.if(hasDom)('a pending selection in a code document survives the colours arriving', () => {
  test('the repeated line keeps the copy chosen (line 4), its block and offsets, and stays painted', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.codeDocumentBlocks(YAML, 'yaml');
    const { container, added } = await mountViewer(blocks, YAML);
    const code = codeIn(container, 'block-0');
    expect(code.querySelector('span[style]')).toBeNull();

    const at = YAML.lastIndexOf(QUOTE);
    await selectAt(code, at, QUOTE.length);
    await colorsArrive(release, code);

    expect(paintedIn(code)).toEqual({ text: QUOTE, start: at });
    await save('Turn this one off.');

    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ blockId: 'block-0', startOffset: at, endOffset: at + QUOTE.length, originalText: QUOTE });
    expect(parserModule!.exportAnnotations(blocks, added)).toContain(`(line 4) Feedback on: "${QUOTE}"`);
  });

  test('a selection across several lines keeps its block, offsets and highlight', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.codeDocumentBlocks(YAML, 'yaml');
    const { container, added } = await mountViewer(blocks, YAML);
    const code = codeIn(container, 'block-0');

    const quote = 'true\nb:\n  enabled';
    const at = YAML.indexOf(quote);
    await selectAt(code, at, quote.length);
    await colorsArrive(release, code);

    expect(paintedIn(code)).toEqual({ text: quote, start: at });
    await save('Why both?');

    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ blockId: 'block-0', startOffset: at, endOffset: at + quote.length, originalText: quote });
    const exported = parserModule!.exportAnnotations(blocks, added);
    expect(exported).toContain('(lines 2–4)');
  });
});

describe.if(hasDom)('a comment saved before the colours arrive keeps its highlight', () => {
  test('the saved line comment is still painted on the line chosen after the swap', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.codeDocumentBlocks(YAML, 'yaml');
    const { container, added } = await mountViewer(blocks, YAML, { keepsAdded: true });
    const code = codeIn(container, 'block-0');

    const at = YAML.lastIndexOf(QUOTE);
    await selectAt(code, at, QUOTE.length);
    await save('Turn this one off.');
    expect(added[0]).toMatchObject({ blockId: 'block-0', startOffset: at });
    await colorsArrive(release, code);

    expect(paintedIn(code)).toEqual({ text: QUOTE, start: at });
    // Still the saved comment's own highlight, drawn as a comment.
    const mark = code.querySelector<HTMLElement>(`[data-highlight-id="${added[0]!.id}"]`);
    expect(mark?.classList.contains('comment')).toBe(true);
  });

  test('a host that lists the comment only once it is saved keeps the highlight in between', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.codeDocumentBlocks(YAML, 'yaml');
    const { container, added } = await mountViewer(blocks, YAML);
    const code = codeIn(container, 'block-0');

    const at = YAML.lastIndexOf(QUOTE);
    await selectAt(code, at, QUOTE.length);
    await save('Turn this one off.');
    expect(added).toHaveLength(1);
    await colorsArrive(release, code);

    expect(paintedIn(code)).toEqual({ text: QUOTE, start: at });
  });
});

const FENCE = 'const archived = true;\nconst kept = false;';
const MARKDOWN = `# Notes\n\nSome prose.\n\n\`\`\`typescript\n${FENCE}\n\`\`\`\n`;

describe.if(hasDom)('a pending selection in a fenced code block survives the colours arriving', () => {
  test('the comment keeps the fence block and its highlight', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.parseMarkdownToBlocks(MARKDOWN);
    const fence = blocks.find((b) => b.type === 'code');
    if (!fence) throw new Error('no fence block');
    const { container, added } = await mountViewer(blocks, MARKDOWN);
    const code = codeIn(container, fence.id);

    const quote = 'kept = false';
    const at = FENCE.indexOf(quote);
    await selectAt(code, at, quote.length);
    await colorsArrive(release, code);

    expect(paintedIn(code)).toEqual({ text: quote, start: at });
    await save('Keep it.');

    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ blockId: fence.id, startOffset: at, originalText: quote });
  });
});

const TWICE = 'const first = { retries: 3 };\nconst second = { retries: 3 };';
const TWICE_DOC = `# Notes\n\n\`\`\`typescript\n${FENCE}\n\`\`\`\n\nThen:\n\n\`\`\`typescript\n${TWICE}\n\`\`\`\n`;
const WORDS = 'retries: 3';
const SECOND = TWICE.lastIndexOf(WORDS);

describe.if(hasDom)('a saved comment on part of a fence, restored before the colours arrive', () => {
  async function restored(positions?: (code: HTMLElement) => Partial<Annotation>) {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.parseMarkdownToBlocks(TWICE_DOC);
    const fence = blocks.filter((b) => b.type === 'code')[1]!;
    const comment: Annotation = {
      id: 'saved-1', blockId: fence.id, startOffset: 0, endOffset: 0, type: AnnotationType.COMMENT,
      text: 'Five.', originalText: WORDS, createdA: 0,
    };
    const { container, viewer } = await mountViewer(blocks, TWICE_DOC, { saved: [comment] });
    const code = codeIn(container, fence.id);
    Object.assign(comment, positions?.(code));
    await act(async () => { viewer.current!.applySharedAnnotations([comment]); });
    expect(code.querySelector('span[style]')).toBeNull();
    return { code, viewer, comment, release };
  }

  test('found by its words (a share link, an older comment): its highlight is put back', async () => {
    const { code, release } = await restored();
    const plain = paintedIn(code);
    expect(plain).toEqual({ text: WORDS, start: TWICE.indexOf(WORDS) });
    await colorsArrive(release, code);
    expect(paintedIn(code)).toEqual(plain);
    expect(code.textContent).toBe(TWICE);
  });

  test('saved at a token of the coloured code: on the copy it was made on once the tokens are there', async () => {
    const { code, release } = await restored((plain) => {
      // Two tokens a line: seven more spans before the one that will hold these words.
      const before = [...plain.closest('article')!.querySelectorAll('span')]
        .filter((span) => span.compareDocumentPosition(plain) & Node.DOCUMENT_POSITION_FOLLOWING).length;
      const at = { parentTagName: 'SPAN', parentIndex: before + 7, textOffset: SECOND - TWICE.indexOf('\n') - 2 };
      return { startMeta: at, endMeta: { ...at, textOffset: at.textOffset + WORDS.length } };
    });
    expect(paintedIn(code)?.text).toBe(WORDS);
    await colorsArrive(release, code);
    expect(paintedIn(code)).toEqual({ text: WORDS, start: SECOND });
  });

  test('removed while the code is plain: the code keeps all its text, and the highlight stays away', async () => {
    const { code, viewer, comment, release } = await restored();
    await act(async () => { viewer.current!.removeHighlight(comment.id); });
    expect(code.textContent).toBe(TWICE);
    await colorsArrive(release, code);
    expect(paintedIn(code)).toBeNull();
    expect(code.textContent).toBe(TWICE);
  });
});

describe.if(hasDom)('a comment made on part of a fence', () => {
  test('is saved at its place in the code, whatever the colours do', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.parseMarkdownToBlocks(TWICE_DOC);
    const fence = blocks.filter((b) => b.type === 'code')[1]!;
    const { container, added } = await mountViewer(blocks, TWICE_DOC, { keepsAdded: true });
    const code = codeIn(container, fence.id);
    await colorsArrive(release, code);
    await selectAt(code, SECOND, WORDS.length);
    await save('Five.');
    expect(added[0]).toMatchObject({
      startMeta: { parentTagName: 'CODE', parentIndex: 1, textOffset: SECOND },
      endMeta: { parentTagName: 'CODE', parentIndex: 1, textOffset: SECOND + WORDS.length },
    });
  });

  test('stays cleared when the colours arrive after every highlight was cleared', async () => {
    const { mod, release } = gatedPierre();
    __setCodeHighlightModuleForTests(mod);
    const blocks = parserModule!.parseMarkdownToBlocks(TWICE_DOC);
    const fence = blocks.filter((b) => b.type === 'code')[1]!;
    // The host clears the page of a comment it no longer lists.
    const { container, viewer } = await mountViewer(blocks, TWICE_DOC);
    const code = codeIn(container, fence.id);
    await selectAt(code, SECOND, WORDS.length);
    await save('Five.');
    expect(paintedIn(code)).not.toBeNull();
    await act(async () => { viewer.current!.clearAllHighlights(); });
    await colorsArrive(release, code);
    expect(paintedIn(code)).toBeNull();
  });
});

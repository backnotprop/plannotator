/**
 * An attached `.excalidraw` file opens as its drawing (issue #4441). What regresses if these fail:
 * - a drawing (an agent's, or the `canvas.excalidraw` a thread's canvas attaches) opens as raw JSON again;
 * - a file that is not a drawing, or is past the caps, is handed to the drawing instead of shown as its text;
 * - a comment on one shape reaches the agent without naming the shape (its words, its element id, its line), or
 *   names the wrong line for an arrow saved after its boxes, or "line 1" for every part of a one-line file;
 * - a file with nothing to draw loses the code view it had before drawings; the card calls a drawing "Code".
 */
import { describe, expect, test } from 'bun:test';
import { inboxAttachmentKindLabel, type InboxAnnotationRecord, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { EXCALIDRAW_MAX_ELEMENTS, excalidrawElementLine } from '@plannotator/core/excalidraw-file';
import { attachmentBlocks, attachmentFeedback, inboxViewKind } from './attachments';
import { iconOf, sizeLine } from './components/AttachmentTiles';
import { commentsEmptyHint } from './components/commentsEmptyHint';
import { formatBytes } from './format';

const DRAWING = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'test',
    elements: [
      { id: 'box-build', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, boundElements: [{ id: 'txt-build', type: 'text' }] },
      { id: 'txt-build', type: 'text', x: 10, y: 20, width: 100, height: 20, text: 'Build', originalText: 'Build', containerId: 'box-build' },
      { id: 'blob-1', type: 'ellipse', x: 0, y: 200, width: 60, height: 60 },
    ],
    appState: {},
    files: {},
  },
  null,
  2,
);

describe('which view an .excalidraw file gets', () => {
  test('a drawing sent as code or text is drawn: one drawing block, its lines counted from the file', () => {
    expect(inboxViewKind('code', 'release.excalidraw')).toBe('excalidraw');
    expect(inboxViewKind('text', 'canvas.EXCALIDRAW')).toBe('excalidraw');
    expect(inboxViewKind('file', 'huge.excalidraw')).toBe('file');
    const [block, ...rest] = attachmentBlocks('code', DRAWING, 'release.excalidraw');
    expect(rest).toEqual([]);
    expect(block).toMatchObject({ type: 'code', language: 'excalidraw', content: DRAWING, diagramSourceLineOffset: 0 });
    // The file pane hands in the view kind it already read.
    expect(attachmentBlocks(inboxViewKind('code', 'release.excalidraw'), DRAWING, 'release.excalidraw')).toEqual([block!]);
  });

  test('a file that is not a drawing within the caps is shown as its text, never as a drawing', () => {
    const many = JSON.stringify({ type: 'excalidraw', elements: Array.from({ length: EXCALIDRAW_MAX_ELEMENTS + 1 }, (_, i) => ({ id: `e${i}`, type: 'line' })) });
    for (const text of ['{ "type": "excalidraw", "elements": [', JSON.stringify({ type: 'excalidraw', elements: [] }), many]) {
      const blocks = attachmentBlocks('code', text, 'broken.excalidraw');
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).toMatchObject({ type: 'code', content: text.replace(/\n$/, '') });
      expect(blocks[0]?.language).not.toBe('excalidraw');
      expect(blocks[0]?.diagramSourceLineOffset).toBeUndefined();
    }
  });
});

const FILE: InboxAttachmentState = {
  id: 'att_draw',
  ref: 'docs/release.excalidraw',
  path: '/work/fern-api/docs/release.excalidraw',
  named_path: null,
  name: 'release.excalidraw',
  kind: 'code',
  sent_sha256: 'a'.repeat(64),
  size: DRAWING.length,
  sent_at: '2026-12-03T10:00:00.000Z',
  sent_mtime: '2026-12-03T10:00:00.000Z',
  message_id: 'msg_a',
  current: null,
  changed_since_sent: false,
  unavailable: null,
};

function onPart(id: string, anchor: Record<string, unknown>, text: string): InboxAnnotationRecord {
  return {
    id,
    project_id: 'prj_x',
    thread_id: 'msg_a',
    message_id: 'msg_a',
    attachment_id: FILE.id,
    path: FILE.path,
    version: 'current',
    annotation: { id, blockId: 'block-0', startOffset: 0, endOffset: 0, type: 'COMMENT', text, originalText: String(anchor.label || anchor.id), createdA: 1, diagramAnchor: { v: 1, family: 'excalidraw', ...anchor } },
    created_at: '2026-12-03T10:05:00.000Z',
    updated_at: '2026-12-03T10:05:00.000Z',
    removed_at: null,
    sent_reply_id: null,
  };
}

describe('what the agent reads for a comment on one part of a drawing', () => {
  test('a labelled box, an unlabelled shape and an arrow between two boxes each name the part and its line', () => {
    const text = attachmentFeedback(
      [
        onPart('c1', { kind: 'node', id: 'box-build', label: 'Build', sourceLine: [7, 7] }, 'Cache the build step.'),
        onPart('c2', { kind: 'node', id: 'blob-1', label: '', sourceLine: [40, 40] }, 'What is this?'),
        onPart('c3', { kind: 'edge', id: 'arrow-2', label: 'Sign & notarize → Publish', sourceLine: [52, 52] }, 'Publish waits for notarization.'),
      ],
      [FILE],
      new Map([[`${FILE.id}\0current`, DRAWING]]),
      '/work/fern-api',
    );
    expect(text).toContain('Diagram node Build (box-build), line 7\n');
    expect(text).toContain('Diagram node blob-1, line 40\n');
    expect(text).toContain('Diagram edge Sign & notarize → Publish (arrow-2), line 52\n');
  });

  // Saved the way Excalidraw's serializer saves it: the boxes first, each listing the arrow in its boundElements.
  const SAVED = {
    type: 'excalidraw',
    version: 2,
    source: 'test',
    elements: [
      { id: 'box-build', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, boundElements: [{ id: 'txt-build', type: 'text' }, { id: 'arrow-1', type: 'arrow' }] },
      { id: 'txt-build', type: 'text', x: 10, y: 20, width: 100, height: 20, text: 'Build', containerId: 'box-build' },
      { id: 'box-publish', type: 'rectangle', x: 300, y: 0, width: 120, height: 60, boundElements: [{ id: 'arrow-1', type: 'arrow' }] },
      { id: 'blob-1', type: 'ellipse', x: 0, y: 200, width: 60, height: 60 },
      { id: 'arrow-1', type: 'arrow', x: 120, y: 30, width: 180, height: 0, points: [[0, 0], [180, 0]], startBinding: { elementId: 'box-build' }, endBinding: { elementId: 'box-publish' } },
    ],
    appState: {},
    files: {},
  };

  function agentReads(text: string): string {
    const at = (id: string) => excalidrawElementLine(text, id);
    return attachmentFeedback(
      [
        onPart('c1', { kind: 'node', id: 'box-build', label: 'Build', sourceLine: at('box-build') }, 'Cache the build step.'),
        onPart('c2', { kind: 'node', id: 'blob-1', label: '', sourceLine: at('blob-1') }, 'What is this?'),
        onPart('c3', { kind: 'edge', id: 'arrow-1', label: 'Build → Publish', sourceLine: at('arrow-1') }, 'Publish waits for notarization.'),
      ],
      [FILE],
      new Map([[`${FILE.id}\0current`, text]]),
      '/work/fern-api',
    );
  }

  test("an arrow saved after its boxes names its own id's line; a one-line file names no line", () => {
    const pretty = JSON.stringify(SAVED, null, 2);
    const lineOf = (id: string) => pretty.split('\n').findIndex((line) => line === `      "id": "${id}",`) + 1;
    const read = agentReads(pretty);
    expect(read).toContain(`Diagram node Build (box-build), line ${lineOf('box-build')}\n`);
    expect(read).toContain(`Diagram node blob-1, line ${lineOf('blob-1')}\n`);
    expect(read).toContain(`Diagram edge Build → Publish (arrow-1), line ${lineOf('arrow-1')}\n`);
    const flat = agentReads(JSON.stringify(SAVED));
    expect(flat).toContain('Diagram node Build (box-build)\n');
    expect(flat).toContain('Diagram node blob-1\n');
    expect(flat).toContain('Diagram edge Build → Publish (arrow-1)\n');
  });
});

describe('a .excalidraw file with nothing to draw opens as it did before drawings', () => {
  test('one that does not parse, or has no element Excalidraw draws, takes the code view and its hint', () => {
    const unknown = JSON.stringify({ type: 'excalidraw', elements: [{ id: 'w', type: 'widget' }] }, null, 2);
    for (const text of ['{ "type": "excalidraw", "elements": [', unknown]) {
      expect(inboxViewKind('code', 'release.excalidraw', text)).toBe('code');
      expect(commentsEmptyHint(inboxViewKind('code', 'release.excalidraw', text), 'release.excalidraw', false)).toBe('Click a line to comment');
      expect(attachmentBlocks('code', text, 'release.excalidraw')[0]?.language).not.toBe('excalidraw');
    }
    expect(inboxViewKind('code', 'release.excalidraw', DRAWING)).toBe('excalidraw');
  });

  test("its card names it as a diagram, with the diagram's icon", () => {
    expect(sizeLine(FILE)).toBe(`${inboxAttachmentKindLabel('plannotator-diagram', FILE.name)}, ${formatBytes(FILE.size)}`);
    expect(iconOf(FILE)).toBe('diagram');
    expect(iconOf({ ...FILE, name: 'release.json' })).toBe('code');
  });
});

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { parseSheet } from '../../ui/scripts/build-inbox-thread-css';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CallFlowNode, CallFlowTree } from '@plannotator/shared/call-flow-types';
import {
  annotationSelectionForCallFlowNode,
  annotationTargetForCallFlowNode,
  CallFlowTreeView,
  selectionForCallFlowNode,
} from './CallFlowTreeView';

function node(overrides: Partial<CallFlowNode>): CallFlowNode {
  return {
    key: 'checkout -> authorize',
    label: 'authorize()',
    status: 'added',
    kind: 'call',
    file: 'src/checkout.ts',
    line: 41,
    children: [],
    ...overrides,
  };
}

function callTree(entry: string, tree: CallFlowNode): CallFlowTree {
  return { entry, raw: entry, rawLineStart: 1, tree };
}

/** Visible text of server-rendered markup: a label is split into receiver, name and arguments. */
function textOf(markup: string): string {
  return markup.replace(/<[^>]+>/g, '');
}

describe('Call Flow source selections', () => {
  test('maps added and removed nodes to the native diff sides', () => {
    expect(selectionForCallFlowNode(node({ status: 'added', line: 41, endLine: 43 }))).toEqual({
      start: 41,
      end: 43,
      side: 'additions',
    });
    expect(selectionForCallFlowNode(node({ status: 'removed', line: 17 }))).toEqual({
      start: 17,
      end: 17,
      side: 'deletions',
    });
  });

  test('offers annotation source ranges for changed and unchanged located steps', () => {
    expect(annotationSelectionForCallFlowNode(node({ status: 'same' }))).toEqual({
      start: 41,
      end: 41,
      side: 'additions',
    });
    expect(annotationSelectionForCallFlowNode(node({ line: undefined }))).toBeNull();
    expect(annotationSelectionForCallFlowNode(node({ status: 'added' }))).toEqual({
      start: 41,
      end: 41,
      side: 'additions',
    });
  });

  test('carries the entry and source anchor into a durable Call Flow target', () => {
    expect(annotationTargetForCallFlowNode(node({ endLine: 43 }), 'checkout()', 'checkout:0/authorize:0')).toEqual({
      treePath: 'checkout:0/authorize:0',
      entry: 'checkout()',
      label: 'authorize()',
      filePath: 'src/checkout.ts',
      lineStart: 41,
      lineEnd: 43,
      side: 'new',
    });
  });

  test('carries a source-less structural row as a durable Call Flow target', () => {
    expect(annotationTargetForCallFlowNode(
      node({ kind: 'branch', file: undefined, line: undefined }),
      'checkout()',
      'checkout:0/branch:0',
    )).toEqual({
      treePath: 'checkout:0/branch:0',
      entry: 'checkout()',
      label: 'authorize()',
      side: 'new',
    });
  });

  test('keeps outside-patch rows annotatable while disabling only source navigation', () => {
    const treeNode = node({});
    const outside = renderToStaticMarkup(React.createElement(CallFlowTreeView, {
      trees: [callTree('checkout()', treeNode)],
      onOpenNode: () => {},
      onAnnotateTargets: () => true,
      canInteractWithNode: () => false,
    }));
    const inside = renderToStaticMarkup(React.createElement(CallFlowTreeView, {
      trees: [callTree('checkout()', treeNode)],
      onOpenNode: () => {},
      onAnnotateTargets: () => true,
      canInteractWithNode: () => true,
    }));

    expect(outside).toContain('disabled=""');
    expect(outside).toContain('Outside the reviewed patch');
    expect(outside).toContain('Comment on authorize() as Call Flow feedback');
    expect(outside).toContain('call-flow-row-selectable');
    expect(inside).toContain('Comment on authorize()');
    expect(inside).not.toContain('call-flow-comment');
  });

  test('renders changed paths first while keeping full unchanged context available on demand', () => {
    const treeNode = node({
      status: 'same',
      children: [
        node({
          key: 'unchanged-context',
          label: 'unchangedContext()',
          status: 'same',
          children: [node({ key: 'deep-context', label: 'deepContext()', status: 'same' })],
        }),
        node({
          key: 'changed-path',
          label: 'changedPath()',
          status: 'same',
          children: [node({ key: 'changed-call', label: 'changedCall()', status: 'added' })],
        }),
      ],
    });
    const markup = renderToStaticMarkup(React.createElement(CallFlowTreeView, {
      trees: [callTree('checkout()', treeNode)],
      onOpenNode: () => {},
    }));
    const text = textOf(markup);

    expect(text).not.toContain('unchangedContext()');
    expect(text).not.toContain('deepContext()');
    expect(text).toContain('changedPath()');
    expect(text).toContain('changedCall()');
    expect(markup).toContain('aria-label="Collapse changedPath()"');
    expect(text).toContain('more context steps hidden');
    expect(text).toContain('Show all context');
  });

  test('shows adjacent structural context without expanding the complete tree', () => {
    const treeNode = node({
      status: 'same',
      children: [
        node({
          key: 'nearby-context',
          label: 'nearbyContext()',
          status: 'same',
          children: [node({ key: 'deep-context', label: 'deepContext()', status: 'same' })],
        }),
        node({ key: 'changed-call', label: 'changedCall()', status: 'added' }),
        node({ key: 'after-context', label: 'afterContext()', status: 'same' }),
      ],
    });
    const markup = renderToStaticMarkup(React.createElement(CallFlowTreeView, {
      trees: [callTree('checkout()', treeNode)],
      onOpenNode: () => {},
      initialContext: 'nearby',
    }));
    const text = textOf(markup);

    expect(text).toContain('nearbyContext()');
    expect(text).toContain('changedCall()');
    expect(text).toContain('afterContext()');
    expect(text).not.toContain('deepContext()');
    expect(text).toContain('Show all context');
  });
});

/**
 * Paths draws a call as receiver / name / arguments, each its own item of a
 * flex row. A flex item whose white space collapses drops the space at its
 * edges, so `new Error()` (receiver `new `) drew as `newError()` while the
 * Call tree, an inline run, drew it right. This reads the shipped stylesheet
 * and draws each label as the browser would.
 */
describe('Call Flow Paths keeps the space after a keyword', () => {
  const sheet = parseSheet(readFileSync(resolve(import.meta.dir, '../index.css'), 'utf8'));
  const declOf = (selector: string, prop: string): string | undefined => {
    let value: string | undefined;
    sheet.walkRules((rule) => {
      if (rule.parent?.type !== 'root' || !rule.selectors.map((s) => s.trim()).includes(selector)) return;
      rule.walkDecls(prop, (decl) => { value = decl.value.trim(); });
    });
    return value;
  };
  const unescape = (html: string) => html
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

  /** Each signature in the markup, drawn: a flex item's edge spaces go unless its white space is preserved. */
  function drawnSignatures(markup: string): string[] {
    const flex = /^(inline-)?flex$/.test(declOf('.call-flow-signature', 'display') ?? '');
    const inherited = declOf('.call-flow-signature', 'white-space') ?? 'normal';
    return markup.split('<span class="call-flow-signature">').slice(1).map((chunk) => {
      let drawn = '';
      const parts = [...chunk.matchAll(/<span class="(call-flow-signature-(?:receiver|name|rest))">([^<]*)<\/span>/g)];
      for (const [, cls, html] of parts) {
        const text = unescape(html!);
        const space = declOf(`.${cls}`, 'white-space') ?? inherited;
        const keeps = /^(pre|pre-wrap|break-spaces)$/.test(space);
        drawn += flex && !keeps ? text.trim() : text;
      }
      return drawn;
    });
  }

  test('new, await, yield, typeof, delete and void calls draw as written', () => {
    const labels = [
      'new Error()',
      'new Storage.Client(url)',
      'await fetchUser(id)',
      'await api.load(id)',
      'yield take(effect)',
      'typeof check(x)',
      'delete cache.drop(key)',
      'void flush()',
    ];
    const treeNode = node({
      key: 'entry',
      label: 'settle()',
      children: labels.map((label, index) => node({ key: `call-${index}`, label, line: 50 + index })),
    });
    const markup = renderToStaticMarkup(React.createElement(CallFlowTreeView, {
      trees: [callTree('settle()', treeNode)],
      onOpenNode: () => {},
    }));
    const drawn = drawnSignatures(markup);

    expect(drawn).toEqual(['settle()', ...labels]);
  });
});

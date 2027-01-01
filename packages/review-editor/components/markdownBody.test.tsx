import { describe, test, expect } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { MarkdownBody } from './MarkdownBody';
import { MAX_QUOTE_DEPTH } from '@plannotator/ui/components/blocks/BlockquoteBlock';

describe('MarkdownBody', () => {
  test('renders pipe tables as real tables (PR comments previously collapsed them to one line)', () => {
    const md = `Results:

| Scenario | Result |
|----------|--------|
| Render | PASS |
| Approve | PASS |
`;
    const html = renderToString(<MarkdownBody markdown={md} />);
    expect(html).toContain('<table');
    expect(html).toContain('<th');
    expect(html).toContain('Scenario');
    expect(html).toContain('Approve');
    // The old behavior inlined the raw pipes into a paragraph
    expect(html).not.toContain('| Scenario |');
  });

  test('renders escaped pipes inside cells via the shared parser', () => {
    const md = `| Name | Expr |
|------|------|
| or | a \\| b |
`;
    const html = renderToString(<MarkdownBody markdown={md} />);
    expect(html).toContain('a | b');
  });

  test('renders a lone video link as an inline player with a fallback link', () => {
    const md = '[02-annotate-approve.webm](https://github.com/o/r/releases/download/t/02.webm)';
    const html = renderToString(<MarkdownBody markdown={md} />);
    expect(html).toContain('<video');
    expect(html).toContain('controls');
    expect(html).toContain('src="https://github.com/o/r/releases/download/t/02.webm"');
    expect(html).toContain('02-annotate-approve.webm');
  });

  test('renders a bare video URL as a player too', () => {
    const html = renderToString(<MarkdownBody markdown={'https://cdn.example/demo.mp4?sig=abc'} />);
    expect(html).toContain('<video');
  });

  test('leaves non-video links and mixed paragraphs alone', () => {
    const html = renderToString(
      <MarkdownBody markdown={'See [the docs](https://example.com/page) and https://x.test/a.webm plus text'} />
    );
    expect(html).not.toContain('<video');
  });

  /** The words on the page, one entry per run of text between tags. */
  const drawn = (node: React.ReactElement) =>
    renderToStaticMarkup(node)
      .split(/<[^>]*>/)
      .map((text) => text.trim())
      .filter(Boolean);

  test("hideComments: a bot's marker and a template's notes are not printed; a comment in a code span or never closed is", () => {
    const md = `<!-- bot:summary v1 -->
<!-- state: eyJydW4iOjEyfQ== -->

## Walkthrough <!-- section:walkthrough -->

<!-- Please:
- link an issue

Thank you. -->
Adds **caching**.

Keep \`<!-- prettier-ignore -->\` above the table. The marker <!-- is never closed.
`;
    expect(drawn(<MarkdownBody hideComments markdown={md} />)).toEqual([
      'Walkthrough',
      'Adds',
      'caching',
      '.',
      'Keep',
      '&lt;!-- prettier-ignore --&gt;',
      'above the table. The marker &lt;!-- is never closed.',
    ]);
  });

  test('a comment a person typed in a live thread keeps its words', () => {
    const words = drawn(<MarkdownBody markdown={'Is this\n<!-- TODO: remove\n\nafter the beta -->\nstill needed?'} />).join(' ');
    for (const part of ['Is this', 'TODO: remove', 'after the beta', 'still needed?']) expect(words).toContain(part);
  });

  test('a quoted code fence renders as code inside one quote', () => {
    const md = '> Run this:\n>\n> ```\n> omp plugin install @plannotator/pi-extension\n> ```\n>\n> Then restart.';
    const html = renderToString(<MarkdownBody markdown={md} />);
    expect(html.match(/<blockquote/g)).toHaveLength(1);
    expect(html).toContain('<pre');
    expect(html).toContain('omp plugin install @plannotator/pi-extension');
    expect(html).not.toContain('```');
  });

  test('a plain quote keeps its single-quote rendering', () => {
    const html = renderToString(<MarkdownBody markdown={'> one line\n> wrapped'} />);
    expect(html.match(/<blockquote/g)).toHaveLength(1);
    expect(html).not.toContain('<pre');
  });

  test('quotes thousands deep render, capped at MAX_QUOTE_DEPTH', () => {
    const html = renderToString(<MarkdownBody markdown={`${'>'.repeat(8000)} deepest`} />);
    expect(html.match(/<blockquote/g)).toHaveLength(MAX_QUOTE_DEPTH);
    expect(html).toContain('deepest');
  });
});

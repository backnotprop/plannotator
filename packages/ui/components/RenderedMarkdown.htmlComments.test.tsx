/**
 * An HTML comment draws nothing, whatever its lines look like.
 *
 * What regresses if these fail: a comment ends at its first blank line,
 * heading or list item, so a PR template's notes, a license header or a
 * commented-out section print as text; a numbered list breaks at a comment in
 * one of its items; a link in a comment draws as the host's card; or a comment
 * that never closes hides the rest of a document.
 */
import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LinkCardContext } from './linkCard';
import { RenderedMarkdown } from './RenderedMarkdown';

/** The words on the page, one entry per run of text between tags. */
const drawn = (markdown: string): string[] =>
  renderToStaticMarkup(<RenderedMarkdown markdown={markdown} />)
    .split(/<[^>]*>/)
    .map((text) => text.trim())
    .filter(Boolean);

describe('HTML comments over several lines', () => {
  test.each([
    ['a license header with a blank line', 'Copyright 2026 The Authors.\n\nLicensed under the Apache License.'],
    ["a PR template's list", 'Thank you for the pull request. Please:\n* Read the guidelines\n* Link an issue'],
    ['a commented-out section', '## Old plan\n\n1. Step\n\n```sh\nmake old\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'],
  ])('%s draws nothing', (_name, words) => {
    expect(drawn(`## What changed\n<!--\n${words}\n-->\n\nThe change.`)).toEqual(['What changed', 'The change.']);
  });

  test('one inside a list item leaves the list whole', () => {
    expect(drawn('1. One\n\n   <!--\n   - old\n\n   note\n   -->\n1. Two')).toEqual(['1.', 'One', '2.', 'Two']);
  });

  test('a link on its own line in one is not a card', () => {
    const asked: string[] = [];
    renderToStaticMarkup(
      <LinkCardContext.Provider value={(link) => { asked.push(link.href); return null; }}>
        <RenderedMarkdown markdown={'<!--\nhttps://example.com/hidden\n-->\nhttps://example.com/shown'} />
      </LinkCardContext.Provider>,
    );
    expect(asked).toEqual(['https://example.com/shown']);
  });

  test('an empty one (`<!-->`) hides nothing up to a later arrow', () => {
    expect(drawn('<!-->\n\n## Still here\n\na --> b')).toContain('Still here');
  });

  test('one that never closes is text and hides nothing after it', () => {
    expect(drawn('<!-- never closed\n\n## Still here\n\nAnd this.')).toEqual(['&lt;!-- never closed', 'Still here', 'And this.']);
  });
});

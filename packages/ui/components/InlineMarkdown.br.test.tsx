/**
 * A `<br>` in inline text draws a line break, as GitHub draws one in a table
 * cell (`1. foo<br>2. bar`): `<br>`, `<br/>`, `<br />` and a loudly spelled
 * `<BR>` each do, and `</br>` does too (HTML5 parses the close form as
 * `<br>`, and the raw HTML block path draws it). A capitalised `<Br>` stays a
 * component name, no attribute of the tag reaches the page, and inside a code
 * span or a fence the four characters stay text.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InlineMarkdown } from './InlineMarkdown';
import { RenderedMarkdown } from './RenderedMarkdown';

const render = (text: string): string => renderToStaticMarkup(createElement(InlineMarkdown, { text }));
const count = (html: string, needle: string): number => html.split(needle).length - 1;

describe('a <br> in a line of text', () => {
  test('is a line break in its own place, with no element wrapped around it', () => {
    expect(render('1. foo<br>2. bar')).toBe('1. foo<br/>2. bar');
    // Next to the other raw tags it is an element as they are, in the same run.
    expect(render('<kbd>Ctrl</kbd><br>next')).toMatch(/<kbd[^>]*>Ctrl<\/kbd><br\/>next/);
  });

  test('all three spellings and a loud <BR> draw one break; a capitalised <Br> stays a component name', () => {
    for (const spelling of ['<br>', '<br/>', '<br />', '<br  >', '<BR>']) {
      expect(render(`a${spelling}b`)).toBe('a<br/>b');
    }
    expect(render('a<Br>b')).toBe('a&lt;Br&gt;b');
  });

  test('`</br>` draws a break too, as HTML5 parses the close form and the raw HTML block path draws it', () => {
    expect(render('a</br>b')).toBe('a<br/>b');
    expect(render('a</BR>b')).toBe('a<br/>b');
  });

  test('no attribute of the tag reaches the page', () => {
    expect(render('a<br onclick="x" class="y">b')).toBe('a<br/>b');
    expect(render('a<br class="y"/>b')).toBe('a<br/>b');
  });

  test('inside a code span the four characters stay text', () => {
    const html = render('write `<br>` for a break');
    expect(count(html, '<br/>')).toBe(0);
    expect(html).toContain('<code');
    expect(html).toContain('&lt;br&gt;');
  });

  test('inside a fenced code block the four characters stay text', () => {
    const page = renderToStaticMarkup(createElement(RenderedMarkdown, { markdown: '```\na<br>b\n```' }));
    expect(count(page, '<br/>')).toBe(0);
    expect(page).toContain('a&lt;br&gt;b');
  });

  test('a paragraph holding only a <br> still draws (it is not dropped HTML)', () => {
    expect(render('<br>')).toBe('<br/>');
  });
});

describe('a <br> in a table cell', () => {
  test('is a break inside the cell, as GitHub draws it', () => {
    const page = renderToStaticMarkup(
      createElement(RenderedMarkdown, { markdown: ['| Step | Note |', '| --- | --- |', '| 1. foo<br>2. bar | plain |'].join('\n') }),
    );
    expect(count(page, '<br/>')).toBe(1);
    expect(page).toMatch(/<td[^>]*>1\. foo<br\/>2\. bar<\/td>/);
  });

  test('a header cell takes one too', () => {
    const page = renderToStaticMarkup(
      createElement(RenderedMarkdown, { markdown: ['| Before<br>After | B |', '| --- | --- |', '| x | y |'].join('\n') }),
    );
    expect(page).toMatch(/<th[^>]*>Before<br\/>After<\/th>/);
  });

  test('a cell that shows `<br>` in backticks keeps the four characters', () => {
    const page = renderToStaticMarkup(
      createElement(RenderedMarkdown, { markdown: ['| Tag | B |', '| --- | --- |', '| `<br>` | y |'].join('\n') }),
    );
    expect(count(page, '<br/>')).toBe(0);
    expect(page).toContain('&lt;br&gt;');
  });
});

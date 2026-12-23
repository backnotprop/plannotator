import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { gridBreakable } from './gridBreak';

const html = (text: string) => renderToStaticMarkup(<span>{gridBreakable(text)}</span>);
const words = (markup: string) => markup.replace(/<wbr\/?>/g, '').replace(/<\/?span>/g, '').replace(/&amp;/g, '&');

test('a long link in a question can break after its slashes, so it starts on the line after "Is"', () => {
  const ask = 'Is https://ci.example.test/acme/harbor/actions/runs/9182736455?check_suite_focus=true the flaky one you meant?';
  const out = html(ask);
  expect(out.startsWith('<span>Is https://<wbr/>ci.<wbr/>example.<wbr/>test/<wbr/>acme/')).toBe(true);
  expect(out).toContain('runs/<wbr/>9182736455?<wbr/>check_<wbr/>suite_');
  // The words (and what a copy takes) are the same.
  expect(words(out)).toBe(ask);
});

test('ordinary words and short tokens get no break places', () => {
  expect(html('Call it 3.0 or 2.9? Keep title weight at 3?')).toBe('<span>Call it 3.0 or 2.9? Keep title weight at 3?</span>');
  expect(html('Delete feature/fern-api-cursor-pagination-v2 after the merge?')).toContain('feature/<wbr/>fern-<wbr/>api-');
});

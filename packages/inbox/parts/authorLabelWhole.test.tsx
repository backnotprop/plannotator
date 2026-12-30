/** A head row's session label is drawn whole: its column's CSS is the one cut, so the row never reads "wh……". */
import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { labelledAuthorName } from './AuthorName';

const LABEL = 'A space shows where the time goes this week, per project';

test('a long session label reaches the row whole, with no "…" of its own', () => {
  for (const props of [{ hidden: true as const }, { open: true }]) {
    const html = renderToStaticMarkup(labelledAuthorName({ agent: 'Claude Code', label: LABEL, ...props }));
    const drawn = /<bdi data-author-label="">([^<]*)<\/bdi>/.exec(html)?.[1];
    expect(drawn).toBe(LABEL);
    expect(html).not.toContain('…');
  }
});

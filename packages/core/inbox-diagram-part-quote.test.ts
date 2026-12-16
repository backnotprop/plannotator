/**
 * A diagram's part quoted into a reply: the agent gets every word, the person sees "Part · Drawing".
 *
 * Failures to catch: a title with a line break (or " · ", or brackets) falling back to the raw words, so the file's
 * path and the asset's id show in the quote line; a title's words changed in what the agent gets; a person's own
 * selected words that look like a part's quote shown as one.
 */
import { expect, test } from 'bun:test';
import { inboxDiagramPartQuote, inboxDiagramPartQuoteShown } from './inbox-diagram-part-quote';

const uuid = '5d0c2a1e-7b1f-4a52-9a43-0c9a3d6f1a10';
const file = 'Diagram file: /work/harbor/checkout-flow.diagram.json\nAttachment: att_1\nMessage: msg_1\nVersion: abc';

test('a title with line breaks is shown on one line; the agent gets it as it is', () => {
  const part = { kind: 'panel', id: 'p1', title: 'Cart\nand\n\ncheckout' };
  const words = inboxDiagramPartQuote({ part, title: 'harbor:\nhow a checkout moves', assetId: uuid }, file);
  expect(words.split('\n').slice(0, 5)).toEqual(['panel: Cart', 'and', '', 'checkout (p1)', 'Diagram: harbor:']);
  expect(words).toContain(`Asset: ${uuid}`);
  expect(words).toContain('Diagram file: /work/harbor/checkout-flow.diagram.json');
  const shown = inboxDiagramPartQuoteShown(words);
  expect(shown).toBe('Cart and checkout · harbor: how a checkout moves');
  expect(shown).not.toContain(uuid);
  expect(shown).not.toContain('/work/');
});

test('titles with " · ", brackets, and a line break before brackets read back whole', () => {
  const read = (title: string, drawing = 'Delivery', extra: Partial<{ from: string; to: string }> = {}, provenance = '') =>
    inboxDiagramPartQuoteShown(inboxDiagramPartQuote({ part: { kind: 'link', id: 'l-1', title, ...extra }, title: drawing, assetId: 'a' }, provenance));
  expect(read('Queue · Worker')).toBe('Queue · Worker · Delivery');
  expect(read('Cart (v2)')).toBe('Cart (v2) · Delivery');
  expect(read('Cart\n(v2)', 'Two\nlines', { from: 'queue', to: 'worker' }, file)).toBe('Cart (v2) · Two lines');
  expect(read('A · B', 'C · D')).toBe('A · B · C · D');
  // No drawing title, no asset: the part alone.
  expect(inboxDiagramPartQuoteShown(inboxDiagramPartQuote({ part: { kind: 'group', id: 'g', title: 'Edge' }, title: '' }, ''))).toBe('Edge');
});

test('words a person selected are not read as a part', () => {
  for (const words of [
    'panel: words a person selected',
    'panel: Cart (p1)\nsome words\nDiagram: Shop',
    'Diagram: Shop\npanel: Cart (p1)',
    'panel: Cart (p1)\nAsset: a\nDiagram: Shop',
    'note: Cart (p1)\nDiagram: Shop',
  ]) expect(inboxDiagramPartQuoteShown(words)).toBeNull();
});

/**
 * Regression test for #3850: on a phone, Markdown table cells inside `.ib-body`
 * must keep a minimum readable width (`min-width: 6em`) so a long cell in one
 * column cannot crush another column (especially CJK text) down to 1-2
 * characters wide.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { BlockRenderer } from '@plannotator/ui/components/BlockRenderer';
import { PHONE_QUERY } from './phone';

const hasDom = typeof document !== 'undefined';

const TABLE_MD = `| Item | 操作 |
|---|---|
| 10 more waiting: [title one](https://example.com/1), [title two](https://example.com/2) | 决定：保持旧行为还是切换新行为 |
`;

/** Concatenated bodies of all `@media ${PHONE_QUERY}` blocks in `inbox.css`. */
function phoneMediaBody(css: string): string {
  const marker = `@media ${PHONE_QUERY} {`;
  const parts: string[] = [];
  let searchFrom = 0;
  while (true) {
    const start = css.indexOf(marker, searchFrom);
    if (start < 0) break;
    let depth = 0;
    let i = start + marker.length - 1;
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') {
        depth--;
        if (depth === 0) {
          parts.push(css.slice(start + marker.length, i));
          searchFrom = i + 1;
          break;
        }
      }
    }
    if (depth !== 0) throw new Error('Unclosed @media block in inbox.css');
  }
  if (parts.length === 0) throw new Error(`Missing @media ${PHONE_QUERY} block in inbox.css`);
  return parts.join('\n');
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

test('inbox.css phone block gives Markdown table cells a minimum readable width', () => {
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const phoneCss = phoneMediaBody(css);
  expect(phoneCss).toMatch(/\.ib-body\s+table:not\(\[data-question-scenarios-table\]\)\s+:is\(th,\s*td\)\s*\{[^}]*min-width:\s*6em\b/);
});

test.skipIf(!hasDom)('Markdown table cells in .ib-body match the phone min-width rule', async () => {
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const phoneCss = phoneMediaBody(css);

  const style = document.createElement('style');
  style.textContent = phoneCss;
  document.head.appendChild(style);

  host = document.createElement('div');
  host.className = 'pn-inbox';
  const body = document.createElement('div');
  body.className = 'ib-body';
  host.appendChild(body);
  document.body.appendChild(host);

  const blocks = parseMarkdownToBlocks(TABLE_MD);
  root = createRoot(body);
  try {
    await act(async () =>
      root!.render(
        <div>
          {blocks.map((block) => (
            <BlockRenderer key={block.id} block={block} />
          ))}
        </div>,
      ),
    );
    const cells = [...body.querySelectorAll('th, td')];
    expect(cells.length).toBe(4);
    for (const cell of cells) {
      const computed = getComputedStyle(cell);
      expect(Number.parseFloat(computed.minWidth)).toBeGreaterThanOrEqual(80);
      expect(computed.overflowWrap).toBe('break-word');
    }

    const scenariosTable = document.createElement('table');
    scenariosTable.setAttribute('data-question-scenarios-table', '');
    scenariosTable.innerHTML = '<tbody><tr><td>Option</td></tr></tbody>';
    body.appendChild(scenariosTable);
    const scenarioCell = scenariosTable.querySelector('td')!;
    expect(getComputedStyle(scenarioCell).minWidth === '' || getComputedStyle(scenarioCell).minWidth === '0px').toBe(true);
  } finally {
    style.remove();
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AtRule } from 'postcss';
import { parseSheet } from '../packages/ui/scripts/build-inbox-thread-css';
import { LAYERS, renderScopedCss, SCOPE_CLASS, scopeSelector } from '../packages/ui/scripts/build-scoped-css';

// @plannotator/ui/styles.scoped.css is for a host page with its own look. Any rule in it
// that can match an element outside the UI (a bare `button`, `*`, `body`, tokens on `:root`,
// or a class or attribute a host also uses, like `.fixed` or `a[href]`) restyles the host.
// This builds the real styles.css and lists every such rule in the scoped sheet.

const uiDir = resolve(import.meta.dir, '../packages/ui');
const ROOT_GATE = new RegExp(`:where\\((?:\\.${SCOPE_CLASS}|\\[data-pn-portal\\])`);

// Only a scope root on the subject keeps a rule inside the UI.
function gated(selector: string): boolean {
  let depth = 0;
  let start = 0;
  [...selector].forEach((ch, i) => {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1;
  });
  return ROOT_GATE.test(selector.slice(start));
}

function hostReach(css: string): string[] {
  const found: string[] = [];
  parseSheet(css).walkRules((rule) => {
    let utilities = false;
    let print = false;
    for (let at = rule.parent; at && at.type === 'atrule'; at = at.parent) {
      const { name, params } = at as AtRule;
      if (name.endsWith('keyframes')) return;
      if (name === 'layer' && params === LAYERS.utilities) utilities = true;
      if (name === 'media' && /\bprint\b/.test(params)) print = true;
    }
    if (utilities && !print) return;
    for (const selector of rule.selectors) if (!gated(selector)) found.push(selector);
  });
  return found;
}

test('the scoped sheet has no rule that reaches a host element', () => {
  const out = mkdtempSync(join(tmpdir(), 'ui-scoped-css-'));
  const vite = Bun.spawnSync([join(uiDir, 'node_modules/.bin/vite'), 'build', '--config', 'vite.css.config.ts', '--outDir', out, '--logLevel', 'error'], { cwd: uiDir });
  expect(vite.exitCode).toBe(0);
  const styles = readFileSync(join(out, 'styles.css'), 'utf8');

  const layers = new Set<string>();
  parseSheet(styles).walkAtRules('layer', (at) => void (at.nodes && layers.add(at.params)));
  expect([...layers]).toEqual(expect.arrayContaining(Object.values(LAYERS)));
  expect(hostReach(styles)).toEqual(expect.arrayContaining(['body', 'button', '*', ':root', '.fixed', 'a[href]:after']));
  expect(hostReach(renderScopedCss(styles))).toEqual([]);
  // A pseudo-class after a pseudo-element: the scope goes before the pseudo-element.
  expect(scopeSelector('.x::-webkit-scrollbar-thumb:hover', false).selectors).toEqual([expect.stringMatching(/^\.x:where\(.+\)::-webkit-scrollbar-thumb:hover$/)]);
  expect(scopeSelector('.print\\:after\\:x:after', false).selectors).toEqual([expect.stringMatching(/^\.print\\:after\\:x:where\(.+\):after$/)]);
}, 60_000);

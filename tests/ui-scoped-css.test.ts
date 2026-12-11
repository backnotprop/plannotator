import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AtRule } from 'postcss';
import { parseSheet } from '../packages/ui/scripts/build-inbox-thread-css';
import { renderScopedCss, SCOPE_CLASS } from '../packages/ui/scripts/build-scoped-css';

// @plannotator/ui/styles.scoped.css is for a host page with its own look. Any rule in it
// that can match an element outside the UI (a bare `button`, `*`, `body`, or tokens on
// `:root`) restyles the host the moment the sheet loads. This builds the real styles.css
// and lists every such rule in the scoped sheet.

const uiDir = resolve(import.meta.dir, '../packages/ui');

function hostReach(css: string): string[] {
  const found: string[] = [];
  parseSheet(css).walkRules((rule) => {
    for (let at = rule.parent; at && at.type === 'atrule'; at = at.parent) {
      const { name, params } = at as AtRule;
      if (name.endsWith('keyframes') || (name === 'layer' && params === 'utilities')) return;
    }
    for (const selector of rule.selectors) {
      if (selector.includes(`.${SCOPE_CLASS}`)) continue;
      let flat = selector;
      for (let was = ''; was !== flat; ) [was, flat] = [flat, flat.replace(/\([^()]*\)/g, '')];
      // What is left once the page's own elements and <html>'s theme classes are set aside has to name a UI element.
      const gates = flat.split(/\s*[\s>+~]\s*/).filter((part) => !/^(?:html|body|:root|:host|\.theme-|\.light(?![\w-]))/.test(part));
      if (!/[.[#]/.test(gates.join(' '))) found.push(selector);
    }
  });
  return found;
}

test('the scoped sheet has no rule that reaches a host element', () => {
  const out = mkdtempSync(join(tmpdir(), 'ui-scoped-css-'));
  const vite = Bun.spawnSync([join(uiDir, 'node_modules/.bin/vite'), 'build', '--config', 'vite.css.config.ts', '--outDir', out, '--logLevel', 'error'], { cwd: uiDir });
  expect(vite.exitCode).toBe(0);
  const styles = readFileSync(join(out, 'styles.css'), 'utf8');

  expect(hostReach(styles)).toEqual(expect.arrayContaining(['body', 'button', '*', ':root']));
  expect(hostReach(renderScopedCss(styles))).toEqual([]);
}, 60_000);

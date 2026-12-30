import { describe, expect, test } from 'bun:test';

import {
  codeBlockClassName,
  codeBlockStyle,
  alignedColumns,
  CODE_BLOCK_CLASS,
  applyHighlight,
  ensureHighlight,
  highlightToHtml,
  highlightToRuns,
  fenceGrammar,
  __resetCodeHighlightCacheForTests,
} from './codeHighlight';
import { resolveFenceTheme, resolveSyntaxTheme, SHIKI_THEME_MAP } from './syntaxTheme';
import { FENCE_SYNTAX_THEME } from './fenceSyntaxThemes';

const hasDom = typeof document !== 'undefined';

describe('code block class', () => {
  test('carries the structural class and the language hook', () => {
    expect(codeBlockClassName('rust')).toBe(`${CODE_BLOCK_CLASS} font-mono language-rust`);
  });

  test('omits the language hook for language-less fences', () => {
    expect(codeBlockClassName()).toBe(`${CODE_BLOCK_CLASS} font-mono`);
    expect(codeBlockClassName(undefined)).not.toContain('language-');
  });
});

// Long lines wrap; these pin which rows hold a code box wide enough not to be torn apart.
describe('alignedColumns', () => {
  test('a diagram or a column layout is as wide as its widest grid row', () => {
    expect(alignedColumns('┌────┐\n│ UI │\n└────┘')).toBe(6);
    expect(alignedColumns('+------+        +------+\n| hook | -----> | srv  |')).toBe(24);
    expect(alignedColumns('Name      Type     Default\nport      number   random')).toBe(26);
    expect(alignedColumns('key\tvalue')).toBe(13);
    expect(alignedColumns('key\tvalue', 2)).toBe(9);
    expect(alignedColumns('名前  種類')).toBe(10);
  });

  test('ordinary code, commands, URLs and prose need no width', () => {
    expect(alignedColumns('function f() {\n    return someCall(a, b, c);\n}')).toBe(0);
    expect(alignedColumns('https://example.com/a/very/long/path?x=1&y=2')).toBe(0);
    expect(alignedColumns('First sentence.  Second sentence!  Third?  Done.')).toBe(0);
    expect(alignedColumns('trailing hard break  \nnext line')).toBe(0);
  });

  test('diff markers do not turn indented prose into aligned columns', () => {
    const prose = '変更した文章をここに表示します。'.repeat(12);
    for (const lang of ['diff', 'patch']) {
      expect(codeBlockStyle(`+  ${prose}\n-\t${prose}`, lang)).toBeUndefined();
      // The marker still takes up one column in a real grid.
      expect(codeBlockStyle(`+  ${prose}\n-key  value`, lang)?.minWidth).toBe('11ch');
    }
    expect(codeBlockStyle('+  value', 'text')?.minWidth).toBe('8ch');
  });

  test('long lines beside a grid, and minified code holding spaces, still wrap', () => {
    expect(alignedColumns(`text: "${'word '.repeat(80)}"\nretries: 3    # times`)).toBe(21);
    expect(alignedColumns(`${'x'.repeat(2000)}a  b`)).toBe(0);
  });
});

describe('fence theme resolution', () => {
  test('matches the theme the diff pane resolves, per mode', () => {
    expect(resolveFenceTheme('kanagawa-wave', 'dark')).toBe('kanagawa-wave');
    expect(resolveFenceTheme('github', 'light')).toBe('github-light');
    expect(resolveFenceTheme('colorblind', 'dark')).toBe('pierre-dark-protanopia-deuteranopia');
    expect(resolveFenceTheme('colorblind', 'light')).toBe('pierre-light-protanopia-deuteranopia');
  });

  test('falls back to the Pierre defaults for unmapped palettes', () => {
    // The default Plannotator palette has no Shiki counterpart, so it renders
    // in exactly what @pierre/diffs uses when handed no theme at all.
    // A fence draws Pierre's default with its low-contrast colours fixed
    // (fenceSyntaxThemes.ts); the diff pane keeps Pierre's own.
    expect(resolveSyntaxTheme('plannotator', 'dark')).toBeUndefined();
    expect(resolveFenceTheme('plannotator', 'dark')).toBe(FENCE_SYNTAX_THEME.dark);
    expect(resolveFenceTheme('plannotator', 'light')).toBe(FENCE_SYNTAX_THEME.light);
  });

  test('falls back per mode when a palette only defines one side', () => {
    // dracula is dark-only; its light mode must still resolve to something.
    expect(SHIKI_THEME_MAP['dracula']?.light).toBeNull();
    expect(resolveFenceTheme('dracula', 'dark')).toBe('dracula');
    expect(resolveFenceTheme('dracula', 'light')).toBe(FENCE_SYNTAX_THEME.light);
  });

  test('every mapped theme name is non-empty', () => {
    for (const [palette, pair] of Object.entries(SHIKI_THEME_MAP)) {
      expect(pair.dark ?? pair.light, `${palette} maps to nothing`).toBeTruthy();
    }
  });
});

describe('highlightToHtml', () => {
  test('returns null until a grammar is attached, so callers render plain', () => {
    // The attachment cache is MODULE state shared with every other test file in
    // this bun process, and any file that renders a typescript fence attaches
    // that grammar for good. Reset it so this test asserts the pre-attachment
    // CONTRACT rather than whichever files happened to run first.
    __resetCodeHighlightCacheForTests();
    expect(highlightToHtml('const x = 1', 'typescript', 'pierre-dark')).toBeNull();
  });
});

// Fence labels people write that Shiki has no grammar for under that name.
describe('fence labels Shiki does not know by that name', () => {
  const FENCES: Array<[label: string, grammar: string, code: string]> = [
    ['patch', 'diff', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new'],
    ['env', 'dotenv', '# local\nAPI_URL=https://example.test\nDEBUG=true'],
    ['postgresql', 'sql', 'SELECT id FROM users WHERE id = 1;'],
    ['mysql', 'sql', 'SELECT id FROM users WHERE id = 1;'],
    ['gradle', 'groovy', "plugins {\n    id 'java'\n}"],
    ['hpp', 'cpp', '#pragma once\nnamespace a { class B { int c() const; }; }'],
  ];

  for (const [label, grammar, code] of FENCES) {
    test(`\`${label}\` is coloured as ${grammar}, over the exact source text`, async () => {
      expect(fenceGrammar(label)).toBe(grammar);
      expect(await ensureHighlight(label, 'pierre-dark')).toBe(true);
      // Runs are only returned when the tokens spell the source exactly.
      const runs = highlightToRuns(code, label, 'pierre-dark');
      expect(runs).not.toBeNull();
      expect(new Set(runs!.map((run) => run.style)).size).toBeGreaterThan(1);
      expect(highlightToHtml(code, label, 'pierre-dark')).toBe(highlightToHtml(code, grammar, 'pierre-dark'));
    });
  }

  test('labels that already name a grammar keep it', () => {
    for (const label of ['ts', 'typescript', 'diff', 'sql', 'cpp', 'c++', 'dotenv', 'groovy', 'bash', 'objc', 'perl']) {
      expect(fenceGrammar(label)).toBe(label);
    }
  });

  test('a made-up label still stays plain', async () => {
    expect(fenceGrammar('not-a-language')).toBe('not-a-language');
    expect(await ensureHighlight('not-a-language', 'pierre-dark')).toBe(false);
  });
});

// Shiki gives each line 500 ms and leaves the rest of a line that runs over it plain. A grammar compiles its
// regexes while its first fence is tokenized, and in JavaScriptCore (Safari, and Bun here) that took TypeScript's
// first line past the budget: the page's first TypeScript fence coloured unlike every later one.
describe('a pass that runs out of Shiki\'s time budget', () => {
  const CODE = 'export function add(a: number, b: number): number {\n  return a + b;\n}\n';

  test('a fence whose pass was cut short is tokenized again, so it gets every colour', async () => {
    expect(await ensureHighlight('typescript', 'pierre-dark')).toBe(true);
    const settled = highlightToHtml(CODE, 'typescript', 'pierre-dark');
    expect(settled).toContain('>number</span>');
    // One pass on a clock that jumps 200 ms at each read: Shiki cuts every line short, as a slow compile did.
    const highlighter = (await import('@pierre/diffs')).getHighlighterIfLoaded()!;
    const realDateNow = Date.now;
    const realPerfNow = performance.now.bind(performance);
    let skew = 0;
    let jumping = false;
    const own = highlighter as unknown as Record<string, unknown>;
    const realTokens = highlighter.codeToTokens.bind(highlighter);
    let passes = 0;
    own.codeToTokens = (...args: Parameters<typeof realTokens>) => {
      jumping = ++passes === 1;
      try {
        return realTokens(...args);
      } finally {
        jumping = false;
      }
    };
    Date.now = () => realDateNow() + (jumping ? (skew += 200) : skew);
    performance.now = () => realPerfNow() + skew;
    try {
      expect(highlightToHtml(CODE, 'typescript', 'pierre-dark')).toBe(settled);
      expect(passes).toBe(2);
    } finally {
      Date.now = realDateNow;
      performance.now = realPerfNow;
      delete own.codeToTokens;
    }
  });
});

describe.if(hasDom)('applyHighlight', () => {
  test('language-less fences render as plain text, never guessed (#1212)', () => {
    const el = document.createElement('code');
    applyHighlight(el, 'plain <b>text</b> & more', undefined, 'pierre-dark');
    expect(el.textContent).toBe('plain <b>text</b> & more');
    // Escaped into text nodes, not parsed as markup.
    expect(el.querySelector('b')).toBeNull();
    expect(el.children.length).toBe(0);
  });

  test('writes the exact source immediately so there is no layout shift', () => {
    const el = document.createElement('code');
    const code = 'fn main() {\n    println!("hi");\n}';
    applyHighlight(el, code, 'rust', 'pierre-dark');
    // The highlighter is cold here, so the synchronous result is the plain
    // source at its final size; the highlighted swap lands later.
    expect(el.textContent).toBe(code);
  });
});

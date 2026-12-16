import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';

// A loop pays for every frame for as long as the Inbox is open. Match the uses
// to the keyframes across files, including rules inside media queries. A finite
// entrance sharing the same animation list does not turn into a loop.
const cheap = new Set(['transform', 'translate', 'rotate', 'scale', 'opacity', 'animation-timing-function']);
const unquote = (word: string) => word.replace(/^(['"])(.*)\1$/, '$2');

function expensiveLoops(css: string): string[] {
  const sheet = postcss.parse(css);
  const frames = new Map<string, Set<string>>();
  sheet.walkAtRules(/^(?:-webkit-)?keyframes$/i, rule => {
    const name = unquote(rule.params);
    const props = frames.get(name) ?? new Set<string>();
    rule.walkDecls(decl => {
      const prop = decl.prop.toLowerCase();
      if (!cheap.has(prop)) props.add(prop);
    });
    frames.set(name, props);
  });

  const violations: string[] = [];
  sheet.walkRules(rule => {
    let names: string[] = [];
    let counts: string[] = [];
    rule.each(decl => {
      if (decl.type !== 'decl') return;
      const prop = decl.prop.toLowerCase().replace(/^-webkit-/, '');
      if (prop === 'animation-name') names = postcss.list.comma(decl.value).map(unquote);
      if (prop === 'animation-iteration-count') counts = postcss.list.comma(decl.value);
      if (prop === 'animation') {
        const tracks = postcss.list.comma(decl.value).map(value => postcss.list.space(value));
        names = tracks.map(words => words.map(unquote).find(word => frames.has(word)) ?? '');
        counts = tracks.map(words => words.some(word => /^infinite$/i.test(word)) ? 'infinite' : '1');
      }
    });
    if (!counts.some(count => /^infinite$/i.test(count))) return;
    // SwarmBadge chooses a star's drift path inline. Cover every path it can pick.
    if (!names.length && rule.selector === '.ib-sw-st-d') names = [...frames.keys()].filter(name => name.startsWith('ib-sw-st-'));
    if (!names.length) throw rule.error('Declare the loop name with its iteration count');
    names.forEach((name, i) => {
      if (!/^infinite$/i.test(counts[i % counts.length]!)) return;
      if (!frames.has(name)) throw rule.error('Use a named Inbox keyframe for this loop');
      for (const prop of frames.get(name)!) {
        // The original text paint is the compatibility path only. It must never
        // leak back into engines that can move the band under a static mask.
        const parent = rule.parent;
        if (name === 'ib-st-shimmer' && prop === 'background-position' && rule.selector === '.ib-st-name[data-steps-live]' &&
            parent?.type === 'atrule' && parent.name === 'supports' && parent.params === 'not (-webkit-mask-clip: text)') continue;
        violations.push(`${rule.selector} / ${name} / ${prop}`);
      }
    });
  });
  return violations.sort();
}

test('endless Inbox animations only move or fade existing artwork', () => {
  const dir = join(import.meta.dir, '../../inbox');
  const files = new Bun.Glob('**/*.css').scanSync({ cwd: dir });
  const css = Array.from(files, file => readFileSync(join(dir, file), 'utf8')).join('\n');
  expect(expensiveLoops(css)).toEqual([]);
});

test('a loop cannot hide among finite animations or behind a repeated iteration count', () => {
  expect(expensiveLoops(`
    @media (prefers-reduced-motion: no-preference) {
      .a { animation: enter 1s, 2s steps(3, end) infinite move; }
      .b { animation-iteration-count: 1, infinite; animation-name: enter, turn, enter, glow; }
    }
    @keyframes enter { to { height: 1em } }
    @keyframes move { to { left: 4px } }
    @keyframes turn { to { transform: rotate(1turn) } }
    @keyframes glow { 50% { filter: blur(2px) } }
  `)).toEqual(['.a / move / left', '.b / glow / filter']);
});

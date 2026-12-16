/**
 * The coordinator's CSS turn and the agent's Web Animation (also exercised in rexMark.test.tsx). What regresses: a turn that
 * animates more than `transform` (the individual `rotate` is a newer accelerated path in WebKit; anything else paints
 * every frame), a static `transform` on an element the turn runs on (the turn replaces it, so the arc jumps), a turn
 * that runs under reduced motion, or a reduced-motion arc that no longer rests at 60 degrees.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSheet } from '../../ui/scripts/build-inbox-thread-css';

const sheet = (file: string) => parseSheet(readFileSync(resolve(import.meta.dir, file), 'utf8'));
const rex = sheet('rexMark.css');
const sheets = [rex, sheet('../coordinator/coordinator.css')];
type Rule = { selector: string; parent?: unknown };
const media = (node: Rule) => {
  const at = node.parent as { type?: string; params?: string } | undefined;
  return at?.type === 'atrule' ? at.params! : null;
};

test('the working turn animates transform only', () => {
  const props = new Set<string>();
  rex.walkAtRules('keyframes', (at) => { if (at.params === 'rex-working') at.walkDecls((decl) => void props.add(decl.prop)); });
  expect([...props].sort()).toEqual(['animation-timing-function', 'transform']);
});

test('nothing the turn runs on carries a static transform, and the turn never runs under reduced motion', () => {
  const turned: { sheet: number; target: string; media: string | null }[] = [];
  sheets.forEach((root, i) => root.walkRules((rule) => {
    rule.walkDecls(/^animation(-name)?$/, (decl) => {
      if (/\brex-working\b/.test(decl.value)) turned.push({ sheet: i, target: /\.[\w-]+$/.exec(rule.selector)![0], media: media(rule) });
    });
  }));
  expect(turned.map((t) => t.target)).toEqual(['.ib-co-arc']);
  // The mark's loop now lives in rexLoops.ts. A static transform would still fight it.
  turned.push({ sheet: 0, target: '.ib-rxm-arc', media: null });
  for (const { sheet: i, target, media: at } of turned) {
    sheets[i]!.walkRules((rule) => {
      if (!rule.selector.split(',').some((s) => s.trim().endsWith(target)) || media(rule) === '(prefers-reduced-motion: reduce)') return;
      rule.walkDecls('transform', (decl) => { throw new Error(`${rule.selector} { transform: ${decl.value} } fights the turn`); });
    });
    if (at === '(prefers-reduced-motion: no-preference)') continue;
    // Outside a no-preference block, the sheet's reduce block must stop it.
    const stops: string[] = [];
    sheets[i]!.walkAtRules('media', (m) => {
      if (m.params !== '(prefers-reduced-motion: reduce)') return;
      m.walkDecls('animation', (decl) => { if (decl.value === 'none' && decl.important) stops.push((decl.parent as Rule).selector); });
    });
    expect(stops.some((s) => s.split(',').some((part) => part.trim() === '.ib-rxm *'))).toBe(true);
  }
});

test('under reduced motion the arc rests at 60 degrees', () => {
  const rest: string[] = [];
  rex.walkAtRules('media', (m) => {
    if (m.params === '(prefers-reduced-motion: reduce)') m.walkRules('.ib-rxm-arc', (rule) => rule.walkDecls((d) => void rest.push(`${d.prop}: ${d.value}`)));
  });
  expect(rest).toEqual(['transform: rotate(60deg)']);
});

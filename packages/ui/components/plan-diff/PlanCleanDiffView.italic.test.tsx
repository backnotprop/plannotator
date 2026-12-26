/**
 * Single asterisks in the plan diff's clean view pair as they do in the plan:
 * `*` opens only before a non-space, closes only after one, and never closes
 * inside a code span.
 *
 * What regresses if this fails: a changed line with globs or products, such as
 * `rm build/* dist/*`, shows an italic run in the plan diff while the plan
 * shows the asterisks.
 */
import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanCleanDiffView } from './PlanCleanDiffView';
import { computePlanDiff } from '../../utils/planDiffEngine';

/** The clean diff of a plan whose closing line changed to `line`. */
function renderChanged(line: string): string {
  const { blocks } = computePlanDiff('Intro.\n\nOld closing line.\n', `Intro.\n\n${line}\n`);
  return renderToStaticMarkup(<PlanCleanDiffView blocks={blocks} wordLevel={false} />);
}

describe('PlanCleanDiffView single asterisks', () => {
  test('globs and products stay literal', () => {
    for (const line of ['Remove build/* and dist/*', 'Keep *.log and *.tmp', 'Cost is a * b * c', 'Keep *.log, not `*.gz`']) {
      expect(renderChanged(line)).not.toContain('<em>');
    }
  });

  test('ordinary emphasis and a stray-space bold still render', () => {
    const html = renderChanged('Use *this* and **that** and ** Note:**');
    expect(html).toContain('<em>this</em>');
    expect(html).toMatch(/<strong[^>]*>that<\/strong>/);
    expect(html).toMatch(/<strong[^>]*> Note:<\/strong>/);
  });
});

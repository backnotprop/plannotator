/**
 * Asterisks in the plan diff's clean view pair as they do in the plan: `*` and
 * `**` open only before a non-space and close only after one.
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

describe('PlanCleanDiffView asterisks', () => {
  test('globs and products stay literal', () => {
    for (const line of ['Remove build/* and dist/*', 'Keep *.log and *.tmp', 'Cost is a * b * c', 'a ** b ** c']) {
      const html = renderChanged(line);
      expect(html).not.toContain('<em>');
      expect(html).not.toContain('<strong');
    }
  });

  test('ordinary emphasis still renders', () => {
    const html = renderChanged('Use *this* and **that**');
    expect(html).toContain('<em>this</em>');
    expect(html).toMatch(/<strong[^>]*>that<\/strong>/);
  });
});

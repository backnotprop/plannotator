/**
 * What regresses if this fails: a changed plan line with `[docs](https://a.com "Title")` or a titled image opens or
 * loads a broken address in the plan diff, while the plan itself is right.
 */
import { expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanCleanDiffView } from './PlanCleanDiffView';
import { computePlanDiff } from '../../utils/planDiffEngine';

test("a link's or image's title stays out of its address in the plan diff", () => {
  const { blocks } = computePlanDiff('Intro.\n\nOld.\n', 'Intro.\n\n[docs](https://a.com/docs "Read") ![chart](https://a.com/c.png "Chart") [x](<javascript:void> "t")\n');
  const html = renderToStaticMarkup(<PlanCleanDiffView blocks={blocks} wordLevel={false} />);
  expect(html).toContain('href="https://a.com/docs"');
  expect(html).toContain('title="Read"');
  expect(html).toContain('src="https://a.com/c.png"');
  expect(html).toContain('title="Chart"');
  expect(html).not.toContain('javascript:');
});

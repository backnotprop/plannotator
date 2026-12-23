import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';

const ROOT = join(import.meta.dir, '../..');
const SHEETS = ['apps/inbox/**/*.css', 'packages/{inbox,ui,editor,review-editor}/**/*.css'];

/** Not measured yet: each comes off this list once it is fixed, or gets the reason it costs nothing. */
const NOT_MEASURED = [
  'packages/inbox/coordinator/cableTray.css: .ib-co-count b + b',
  'packages/inbox/coordinator/chatBox.css: .ib-chat-context > * ~ [data-reply-answers] > .ib-ranswers-line',
  'packages/inbox/coordinator/chatBox.css: .ib-chat-context > * ~ [data-reply-answers] > .ib-ranswers-line > .ib-ic',
  'packages/inbox/coordinator/chatBox.css: .ib-chat-context > * ~ [data-reply-answers] > :is(.ib-ranswers-line, .ib-ranswers-l:first-child)',
  'packages/inbox/coordinator/coordinator.css: .ib-co-original button + button',
  'packages/inbox/coordinator/reviewWall.css: .ib-review-row button span:has(img + img)',
  'packages/inbox/coordinator/reviewWindow.css: .ib-review-strip img + img',
  'packages/inbox/inbox.css: .ib-anote-table > li + li',
  'packages/inbox/inbox.css: .ib-bi-bars b + b',
  'packages/inbox/inbox.css: .ib-bi-c.ib-bi-you .ib-bi-bars b + b',
  'packages/inbox/inbox.css: .ib-cp-rvread p + p',
  'packages/inbox/inbox.css: .ib-dm-endlist li + li',
  'packages/inbox/inbox.css: .ib-gm .ib-bi-text p + p',
  'packages/inbox/inbox.css: .ib-phead .ib-artbtn + .ib-iconbtn, .ib-phead .ib-artbtn + span + .ib-iconbtn',
  'packages/inbox/inbox.css: .ib-riskq-list li + li',
  'packages/inbox/inbox.css: .ib-rw-sess > li + li .ib-rw-srow',
  'packages/inbox/inbox.css: .ib-sgroup > h2 + .ib-card',
  'packages/inbox/inbox.css: .ib-sp-foot kbd + kbd',
  'packages/inbox/inbox.css: .ib-sp-skel i + i',
  'packages/inbox/inbox.css: .pn-inbox .ib-dm-prose :is(video, audio) + .ib-mediaopen',
  'packages/inbox/inbox.css: .pn-inbox .ib-review .ib-gpanel [data-annotation-panel] textarea + div button',
  'packages/inbox/inbox.css: :root[data-ib-keyboard] .ib-fbk-rel li + li',
  'packages/inbox/parts/chatWork.css: .ib-cwpop section + section',
  'packages/inbox/scheduled/scheduled.css: .st-norun p + p',
  'packages/inbox/super/super.css: .sp-top-fail .sp-top-mk + b + .sp-top-d',
  'packages/review-editor/index.css: .review-sidebar [data-panel-search-field] input + div',
  'packages/ui/theme.css: .goal-shortcut-pill kbd + kbd',
];

/**
 * The left sides of `+` and `~` that name no class, id or attribute. Chromium cannot tell which elements such a rule is
 * about, so every element added anywhere restyles all that match its right side after it: `.x > span + span` alone made
 * one message added to a long thread restyle for seconds.
 */
function bareLefts(selector: string): string[] {
  const plain = selector.replace(/"[^"]*"|'[^']*'/g, '').replace(/:nth-[\w-]+\([^()]*\)/g, ':nth');
  return [...plain.matchAll(/(?<=^|[\s>+~(,])((?:\*|[a-z][\w-]*)?(?::[\w-]+(?:\([^()]*\))?)*)\s*[+~]/gi)].map((m) => m[1]!).filter((left) => left && !/[.#[]/.test(left));
}

test('no style rule makes every added element restyle the page', () => {
  expect(bareLefts('.a > span + span, .b * ~ .c, .d :is(video, audio) + p, .e:has(> i + i)')).toEqual(['span', '*', ':is(video, audio)', 'i']);
  expect(bareLefts('.a + span, li.b ~ li, .c:not(:empty) + .d, [role="x"] + p, .e:nth-child(n + 3), :is(.f, .g) + p')).toEqual([]);
  const found = new Set<string>();
  for (const glob of SHEETS)
    for (const file of new Bun.Glob(glob).scanSync({ cwd: ROOT }))
      if (!/node_modules|\/dist\//.test(file))
        postcss.parse(readFileSync(join(ROOT, file), 'utf8')).walkRules((rule) => {
          if (bareLefts(rule.selector).length) found.add(`${file}: ${rule.selector.replace(/\s+/g, ' ')}`);
        });
  expect([...found].sort()).toEqual(NOT_MEASURED);
});

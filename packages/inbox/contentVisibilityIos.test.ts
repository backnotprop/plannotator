/**
 * On iPhone and iPad the Inbox's rows are drawn all the time. Rows with `content-visibility: auto` skip drawing
 * while off screen, and there a region of rows scrolled past and then back into view could stay blank. Desktop
 * browsers keep the skip; iOS turns it off with a rule inside `@supports (-webkit-touch-callout: none)`, the one
 * feature only iOS WebKit has.
 *
 * What can regress: a new rule (a new kind of row, a new look) turns the skip on again for some rows without the
 * iOS rule covering it, or the iOS rule moves above the rule it overrides, or names other rows than it does. The
 * stylesheets are read as shipped. A rule that sets `visible` outside the iOS block (the preview frames that
 * already turn the skip off) is not a rule that turns it on, so it needs nothing.
 */
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseSheet } from '../ui/scripts/build-inbox-thread-css';

/** Exactly the iOS condition: not `not (…)`, nor the condition combined with `or`/`and`. */
const IOS_ONLY = /^\s*\(\s*-webkit-touch-callout\s*:\s*none\s*\)\s*$/;

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...cssFiles(full));
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

const norm = (selector: string) => selector.replace(/\s+/g, ' ').replace(/\s*([>+~,])\s*/g, '$1').trim();

/** A node of the parsed sheet, as far as this test reads it. */
interface Node { type: string; parent?: Node; name?: string; params?: string; selectors?: string[] }

/** Whether a rule sits only inside iOS-only `@supports` blocks (no `@media` or other at-rule around it). */
function onlyInsideIos(rule: Node): boolean {
  let inIos = false;
  for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
    if (parent.type !== 'atrule' || parent.name !== 'supports' || !IOS_ONLY.test(parent.params ?? '')) return false;
    inIos = true;
  }
  return inIos;
}

interface Turn { selector: string; decl: { value: string; important?: boolean }; order: number; ios: boolean }

/** Every selector that turns the skip on in a sheet and that no later iOS rule turns off again. */
function uncovered(css: string): { on: string[]; uncovered: string[] } {
  const root = parseSheet(css);
  const turns: Turn[] = [];
  let order = 0;
  root.walkDecls('content-visibility', (decl) => {
    const rule = decl.parent as Node | undefined;
    if (!rule || rule.type !== 'rule') return;
    const ios = onlyInsideIos(rule);
    for (const selector of rule.selectors ?? []) turns.push({ selector: norm(selector), decl, order: order++, ios });
  });
  const on = turns.filter((t) => !t.ios && t.decl.value.trim() === 'auto');
  const missing = on.filter((base) => !turns.some((cover) =>
    cover.ios
    && cover.order > base.order
    && cover.decl.value.trim() === 'visible'
    && (cover.decl.important || !base.decl.important)
    // The same selector: it matches the same rows, with the same specificity, so the later rule wins.
    && cover.selector === base.selector));
  return { on: on.map((t) => t.selector), uncovered: missing.map((t) => t.selector) };
}

const sheets = cssFiles(import.meta.dir).map((file) => ({ file: relative(import.meta.dir, file), css: readFileSync(file, 'utf8') }));

test('every Inbox rule that lets rows skip drawing off screen is turned off on iPhone and iPad', () => {
  const found: string[] = [];
  const left: string[] = [];
  for (const { file, css } of sheets) {
    const result = uncovered(css);
    found.push(...result.on.map((s) => `${file}: ${s}`));
    left.push(...result.uncovered.map((s) => `${file}: ${s}`));
  }
  // The list's rows (wide and phone) are what the skip is for; if they no longer use it, this test has nothing left to guard.
  expect(found).toEqual(expect.arrayContaining([
    'inbox.css: .ib-lbody>.ib-group>.ib-rw',
    'inbox.css: .ib-lbody>.ib-group>.ib-mrow',
  ]));
  expect(left).toEqual([]);
});

test('a new row rule that turns the skip on is caught until the iOS rule covers it too', () => {
  const inbox = sheets.find((s) => s.file === 'inbox.css')!.css;
  const added = `${inbox}\n.ib-lbody > .ib-group > .ib-newrow { content-visibility: auto; }\n`;
  expect(uncovered(added).uncovered).toEqual(['.ib-lbody>.ib-group>.ib-newrow']);
  // Covering it above the new rule is not enough: the later rule wins.
  const coveredAbove = `${inbox}\n@supports (-webkit-touch-callout: none) { .ib-lbody > .ib-group > .ib-newrow { content-visibility: visible; } }\n.ib-lbody > .ib-group > .ib-newrow { content-visibility: auto; }\n`;
  expect(uncovered(coveredAbove).uncovered).toEqual(['.ib-lbody>.ib-group>.ib-newrow']);
  const covered = `${added}@supports (-webkit-touch-callout: none) { .ib-lbody > .ib-group > .ib-newrow { content-visibility: visible; } }\n`;
  expect(uncovered(covered).uncovered).toEqual([]);
  // A cover that applies off iOS too, or everywhere but iOS, does not count.
  const coveredNot = `${added}@supports not (-webkit-touch-callout: none) { .ib-lbody > .ib-group > .ib-newrow { content-visibility: visible; } }\n`;
  expect(uncovered(coveredNot).uncovered).toEqual(['.ib-lbody>.ib-group>.ib-newrow']);
  const coveredOr = `${added}@supports (-webkit-touch-callout: none) or (display: grid) { .ib-lbody > .ib-group > .ib-newrow { content-visibility: visible; } }\n`;
  expect(uncovered(coveredOr).uncovered).toEqual(['.ib-lbody>.ib-group>.ib-newrow']);
  // A frame that switches the skip off for its own rows needs no iOS rule.
  const frame = `${inbox}\n.ib-somecard .ib-lbody > .ib-group > .ib-rw { content-visibility: visible; }\n`;
  expect(uncovered(frame).uncovered).toEqual([]);
});

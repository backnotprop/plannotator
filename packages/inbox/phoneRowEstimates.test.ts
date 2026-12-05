/**
 * A phone's row not drawn yet takes an estimated height (inbox.css: its `contain-intrinsic-size`, summed from the
 * `--ib-me-*` sizes). When the estimate is off, the list moves under the finger as such a row is first drawn above the
 * view: 78 px a 200 px step up with the old fixed estimates, which had drifted from the rows (a two-line row, 64 px,
 * was estimated 90 px). These checks keep the estimates with the rows' own rules:
 *
 * - each size the estimate adds up is the size the row's rule draws (a line's height, the gap, the preview line's and
 *   the time line's least height), so changing one without the other fails here;
 * - every Rows look class that changes a phone row's box (padding, gap, a line's height, a line shown or not) has an
 *   estimate rule, or is listed below with why it leaves the row's height alone, so a new shape cannot ship without
 *   its estimate.
 *
 * They read the sheet, not a laid-out page. Not covered: a height that comes from content (a name or a preview that
 * wraps, a badge taller than its line), a rule that changes a row's height through a class or selector these checks
 * do not know, and the browsers' real layout (measured by hand for the change that set these: every Rows setting in
 * WebKit and Chromium matched its estimate to 0.1 px for rows with one-line names).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Rule = { selector: string; decls: Map<string, string> };

/** Every style rule in a sheet, flattened out of at-rules, in order, comments dropped. */
function rulesOf(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  let head = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (char === '{') {
      const prelude = head.trim();
      head = '';
      i += 1;
      if (prelude.startsWith('@')) continue; // Its rules follow as ordinary rules.
      let depth = 1;
      let body = '';
      while (i < text.length && depth > 0) {
        const c = text[i]!;
        if (c === '{') depth += 1;
        else if (c === '}') depth -= 1;
        if (depth > 0) body += c;
        i += 1;
      }
      const decls = new Map<string, string>();
      for (const part of body.split(';')) {
        const at = part.indexOf(':');
        if (at > 0) decls.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
      }
      rules.push({ selector: prelude.replace(/\s+/g, ' '), decls });
    } else if (char === '}') {
      head = '';
      i += 1;
    } else {
      head += char;
      i += 1;
    }
  }
  return rules;
}

/** A selector list's selectors (commas outside parentheses). */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
    } else current += char;
  }
  out.push(current.trim());
  return out;
}

const rules = rulesOf(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8'));
const ROW = '.ib-lbody > .ib-group > .ib-mrow';

/** The last value a rule with exactly this selector gives the property (the one the cascade keeps among them). */
function declared(selector: string, prop: string): string {
  const found = rules.filter((r) => r.selector === selector && r.decls.has(prop)).map((r) => r.decls.get(prop)!);
  if (found.length === 0) throw new Error(`no ${prop} on ${selector}`);
  return found[found.length - 1]!;
}
const px = (value: string) => {
  const m = /^(-?[\d.]+)px$/.exec(value.trim());
  if (!m) throw new Error(`not a px length: ${value}`);
  return Number(m[1]);
};

/** The estimate's custom properties for a look: the base rule's, then each rule for a class of the look, in order. */
function estimateVars(look: string[], row: { lead?: 'empty'; line3?: 'preview' | 'marks'; unread?: boolean; tag?: boolean; lend?: 'count' | 'badge' } = {}): Map<string, string> {
  const vars = new Map<string, string>();
  for (const rule of rules) {
    if (!rule.selector.includes(ROW) || ![...rule.decls.keys()].some((k) => k.startsWith('--ib-me-'))) continue;
    for (const selector of splitTop(rule.selector)) {
      const at = selector.indexOf(ROW);
      const before = selector.slice(0, at).trim();
      let after = selector.slice(at + ROW.length);
      // An unread row (not a Sent one): its own rule.
      const UNREAD = '.ib-u:not(.ib-sent)';
      if (after.startsWith(UNREAD)) {
        if (!row.unread) continue;
        after = after.slice(UNREAD.length);
      }
      // A tag's name (or a routine's tile) on line 1.
      if (after.includes(':not(:has(> .ib-m1 :is(.ib-rtag') && row.tag) continue;
      // Name first with Preview off: the row's end beside the agents and the project, a count or a badge there.
      if (after.includes('> .ib-lend > .ib-c') && !row.lend) continue;
      if (after.includes('> .ib-lend > .ib-badge') && row.lend !== 'badge') continue;
      // Classes on the list column before the row (`.ib-lk-roomy`, `:not(.ib-lk-compact)`).
      const wanted = [...before.replace(/:not\(([^)]*)\)/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
      const refused = [...before.matchAll(/:not\(([^)]*)\)/g)].flatMap((m) => [...m[1]!.matchAll(/\.([\w-]+)/g)].map((x) => x[1]!));
      if (!wanted.every((c) => look.includes(c)) || refused.some((c) => look.includes(c))) continue;
      // What the row holds: its line 3, its name-first line 2 left out.
      if (after.includes('.ib-m3:not(:empty)') && !row.line3) continue;
      if (after.includes('> .ib-pv') && !after.includes(':not(:has(> .ib-m3 > .ib-pv))') && row.line3 !== 'preview') continue;
      if (after.includes(':not(:has(> .ib-m3 > .ib-pv))') && row.line3 === 'preview') continue;
      if (after.includes('.ib-m2, .ib-rowkey') && (look.includes('ib-lk-compact') || look.includes('ib-lk-tbelow'))) continue; // The two-line grid: not compact, no time line.
      if (after.includes('[data-lead-empty]') && !after.includes(':not([data-lead-empty])') && row.lead !== 'empty') continue;
      if (after && !/^(:has\(|:not\(|$)/.test(after)) continue;
      for (const [k, v] of rule.decls) if (k.startsWith('--ib-me-')) vars.set(k, v);
      break;
    }
  }
  return vars;
}

/** The estimate's height in px (content box) for a look, `--ib-fs-14` at the default 14px. */
function estimate(look: string[], row: Parameters<typeof estimateVars>[1] = {}): number {
  const vars = estimateVars(look, row);
  const size = rules.find((r) => r.selector === ROW && r.decls.has('contain-intrinsic-size'))!.decls.get('contain-intrinsic-size')!;
  const expr = /^auto none auto (.+)$/.exec(size)?.[1];
  if (!expr) throw new Error(`the phone row's estimate is not auto none auto <length>: ${size}`);
  const resolve = (value: string, depth = 0): string => {
    if (depth > 12) throw new Error('var() too deep');
    return value.replace(/var\((--[\w-]+)(?:,\s*([^()]+))?\)/g, (_, name: string, fallback?: string) => {
      if (name === '--ib-fs-14') return '14px';
      const v = vars.get(name) ?? fallback;
      if (v === undefined) throw new Error(`no ${name}`);
      return `(${resolve(v, depth + 1)})`;
    });
  };
  const js = resolve(expr).replace(/calc\(/g, '(').replace(/max\(/g, 'Math.max(').replace(/(\d+(?:\.\d+)?)px/g, '$1');
  if (!/^[\d\s.+*()/,\-Mathmax]*$/.test(js)) throw new Error(`unexpected estimate: ${js}`);
  return Math.round(Number(new Function(`return ${js}`)()) * 100) / 100;
}

describe("a phone row's estimate is the height its own rules draw", () => {
  // The row's own sizes, read from its rules (the phone block of inbox.css).
  const gap = px(declared('.ib-mrow', 'gap'));
  const roomyGap = px(declared('.ib-lk-roomy .ib-mrow', 'gap'));
  const line1 = px(declared('.ib-m1 .ib-t', 'line-height'));
  const nameLh = Number(declared('.ib-m2', 'line-height'));
  const size = (selector: string) => px(/var\(--ib-fs-1\d, ([\d.]+px)\)/.exec(declared(selector, 'font-size'))![1]!);
  const name = size('.ib-m2') * nameLh;
  // Unread, the name is bigger; "Smaller thread names" puts it back.
  const unreadName = size('.ib-mrow.ib-u:not(.ib-sent) .ib-m2') * nameLh;
  const smallUnreadName = size('.ib-lk-small .ib-mrow.ib-u:not(.ib-sent) .ib-m2') * nameLh;
  // Highlight thread subject: the name in a pill, its padding and its rule above and below.
  const pillPad = px(declared(':where(.ib-lk-pill) .ib-rowkey', 'padding').split(/\s+/)[0]!);
  const pillRule = px(declared('.ib-key', 'border').split(/\s+/)[0]!);
  const pill = 2 * (pillPad + pillRule);
  // A count's text beside the agents and the project: its size at the list's line height; a badge's own height.
  const countLine = px(/var\(--ib-fs-12-5, ([\d.]+px)\)/.exec(declared('.ib-nrow .ib-l3 .ib-c, .ib-lend .ib-c, .ib-nrow .ib-l1 .ib-t', 'font-size'))![1]!) * Number(declared('.pn-inbox, .ib-lightscope', 'line-height'));
  const badge = px(declared('.ib-badge', 'height'));
  const line3 = Math.max(px(declared('.ib-m3', 'min-height')), name);
  const time = px(declared('.ib-m4', 'margin-top')) + px(declared('.ib-m4', 'min-height'));
  const round = (n: number) => Math.round(n * 100) / 100;

  test('the default row: line 1 and the name, a line 3 only when it draws something', () => {
    expect(estimate([])).toBe(round(line1 + gap + name));
    expect(estimate([], { line3: 'preview' })).toBe(round(line1 + gap + name + gap + line3));
    // The book, pin, badge or count alone go beside the name (a two-line row): no line 3.
    expect(estimate([], { line3: 'marks' })).toBe(round(line1 + gap + name));
  });

  test('"Grey line under the name" 2 lines: two preview lines', () => {
    expect(estimate(['ib-lk-pv2'], { line3: 'preview' })).toBe(round(line1 + gap + name + gap + Math.max(px(declared('.ib-m3', 'min-height')), 2 * name)));
    expect(estimate(['ib-lk-pv2'])).toBe(round(line1 + gap + name));
  });

  test('compact: the name on line 1, line 3 for anything on it', () => {
    expect(estimate(['ib-lk-compact'])).toBe(round(Math.max(line1, name)));
    expect(estimate(['ib-lk-compact'], { line3: 'preview' })).toBe(round(Math.max(line1, name) + gap + line3));
    expect(estimate(['ib-lk-compact'], { line3: 'marks' })).toBe(round(Math.max(line1, name) + gap + line3));
  });

  test("roomy: the roomy gap between lines", () => {
    expect(estimate(['ib-lk-roomy'])).toBe(round(line1 + roomyGap + name));
    expect(estimate(['ib-lk-roomy'], { line3: 'preview' })).toBe(round(line1 + roomyGap + name + roomyGap + line3));
  });

  test('time under the row: its own line, each density', () => {
    expect(estimate(['ib-lk-tbelow'])).toBe(round(line1 + gap + name + gap + time));
    expect(estimate(['ib-lk-tbelow'], { line3: 'preview' })).toBe(round(line1 + gap + name + gap + line3 + gap + time));
    expect(estimate(['ib-lk-tbelow', 'ib-lk-compact'])).toBe(round(Math.max(line1, name) + gap + time));
    expect(estimate(['ib-lk-tbelow', 'ib-lk-roomy'])).toBe(round(line1 + roomyGap + name + roomyGap + time));
    // Agent icons and Project both off: line 1 draws nothing (0 px, its gap stays), unless a tag's name is on it.
    expect(estimate(['ib-lk-tbelow', 'ib-lk-noagents', 'ib-noproj'])).toBe(round(gap + name + gap + time));
    expect(estimate(['ib-lk-tbelow', 'ib-lk-noagents', 'ib-noproj'], { tag: true })).toBe(round(line1 + gap + name + gap + time));
    expect(estimate(['ib-lk-tbelow', 'ib-lk-noagents', 'ib-noproj'], { tag: true, line3: 'preview' })).toBe(round(line1 + gap + name + gap + line3 + gap + time));
  });

  test('name first: the same lines; with nothing for line 2, one line', () => {
    expect(estimate(['ib-lk-tfirst'])).toBe(round(line1 + gap + name));
    expect(estimate(['ib-lk-tfirst', 'ib-lk-noagents', 'ib-noproj'], { lead: 'empty' })).toBe(round(Math.max(line1, name)));
  });

  test("name first with Preview off: the agents' line as tall as a count or a badge at its end", () => {
    expect(estimate(['ib-lk-tfirst'], { lend: 'count' })).toBe(round(Math.max(line1, countLine) + gap + name));
    expect(estimate(['ib-lk-tfirst'], { lend: 'badge' })).toBe(round(Math.max(line1, badge) + gap + name));
    expect(estimate(['ib-lk-tfirst', 'ib-lk-roomy'], { lend: 'count' })).toBe(round(Math.max(line1, countLine) + roomyGap + name));
  });

  test('Highlight thread subject: the name in its pill, each density', () => {
    expect(estimate(['ib-lk-pill'])).toBe(round(line1 + gap + name + pill));
    expect(estimate(['ib-lk-pill'], { line3: 'preview' })).toBe(round(line1 + gap + name + pill + gap + line3));
    expect(estimate(['ib-lk-pill', 'ib-lk-compact'])).toBe(round(Math.max(line1, name + pill)));
    expect(estimate(['ib-lk-pill', 'ib-lk-roomy'])).toBe(round(line1 + roomyGap + name + pill));
  });

  test('an unread row: its bigger name, back at the read size with Smaller thread names', () => {
    expect(unreadName).toBeGreaterThan(name);
    expect(estimate([], { unread: true })).toBe(round(line1 + gap + unreadName));
    expect(estimate(['ib-lk-small'], { unread: true })).toBe(round(line1 + gap + smallUnreadName));
    expect(estimate(['ib-lk-compact'], { unread: true })).toBe(round(Math.max(line1, unreadName)));
    expect(estimate(['ib-lk-pill'], { unread: true })).toBe(round(line1 + gap + unreadName + pill));
    // The preview under it keeps the read size.
    expect(estimate([], { unread: true, line3: 'preview' })).toBe(round(line1 + gap + unreadName + gap + line3));
  });
});

describe('every Rows look that changes a phone row has an estimate', () => {
  /** Look classes that change a phone row's box but not its height, each with why. */
  const NO_HEIGHT: Record<string, string> = {
    'ib-lk-tfirst': "the name and line 1 swap places: the same two lines (with nothing for line 2, its own estimate on `data-lead-empty`)",
    'ib-lk-dot': "the unread dot is the row's ::after, out of the flow",
    'ib-lk-bold': 'a weight, not a size',
    'ib-lk-div': 'a background image at the row top',
    'ib-lk-stm': 'one 16 px mark in a 22 px line',
    'ib-lk-nopulls': 'one mark fewer on a line',
  };
  const BOX = /^(padding|padding-top|padding-bottom|gap|row-gap|min-height|height|margin|margin-top|margin-bottom|margin-block|line-height|font-size|display|position|-webkit-line-clamp|line-clamp|white-space)$/;
  const PHONE_ROW = /\.ib-(mrow|m1|m2|m3|m4|m1-lead)\b/;

  test('each look class in a rule that changes a phone row box has an estimate rule or a reason', () => {
    const estimated = new Set(
      rules.filter((r) => r.selector.includes(ROW) && [...r.decls.keys()].some((k) => k.startsWith('--ib-me-'))).flatMap((r) => [...r.selector.replace(/:not\([^)]*\)/g, '').matchAll(/\.(ib-lk-[\w-]+|ib-noproj)/g)].map((m) => m[1]!)),
    );
    const changing = new Set(
      rules
        .filter((r) => PHONE_ROW.test(r.selector) && !r.selector.includes('.ib-prrow') && [...r.decls.keys()].some((k) => BOX.test(k)))
        .flatMap((r) => [...r.selector.replace(/:not\([^)]*\)/g, '').matchAll(/\.(ib-lk-[\w-]+)/g)].map((m) => m[1]!)),
    );
    const missing = [...changing].filter((c) => !estimated.has(c) && !NO_HEIGHT[c]);
    expect(missing).toEqual([]);
  });

  test("the phone row's estimate is one sum, not a fixed number per look", () => {
    // A fixed height cannot follow the text size or a line's own size; every phone row shape sets `--ib-me-*`.
    const fixed = rules.filter((r) => r.selector.includes('.ib-mrow') && !r.selector.includes('.ib-prrow') && r.decls.has('contain-intrinsic-size') && r.selector !== ROW);
    expect(fixed.map((r) => r.selector)).toEqual([]);
  });
});

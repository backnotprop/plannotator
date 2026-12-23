/**
 * A press on a touch screen (pressFeedback.css) looks exactly as that control looks on hover, and never covers a
 * state: a selected, current, on or disabled control keeps its own look while pressed.
 *
 * What this catches: a press rule that wins where the hover rule loses (by its place in the import order or a higher
 * specificity), so a coloured tag row turns grey, a set funnel loses its accent, the star menu's current row or a
 * selected sidebar row loses its fill, or a control whose hover is its own (red, foreground) presses in the plain look.
 *
 * The cascade is run here over the Inbox's stylesheets as shipped, in the order apps/inbox/index.css imports them:
 * for the control and each of its ancestors, the declaration that wins each property it paints with (its background,
 * colour, shadow, opacity and every custom property those read), by !important, specificity and order, under the media
 * a touch screen of that width matches. Same winning declarations on the control and its ancestors: the same paint.
 * happy-dom matches the selectors and answers the media queries; it tracks neither :hover nor :active, so both become
 * attributes of the same specificity, set on the control and every ancestor as a browser does. A menu row's hover is
 * Base UI's [data-highlighted].
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseSheet } from '../ui/scripts/build-inbox-thread-css';

type Sheet = Pick<ReturnType<typeof parseSheet>, 'each'>;

const hasDom = typeof document !== 'undefined';
const repo = resolve(import.meta.dir, '../..');

interface Decl { prop: string; value: string; important: boolean; spec: number; order: number }
interface Ruled { selectors: string[]; media: string[]; decls: { prop: string; value: string; important: boolean }[]; order: number }

/** Every rule of the repo's stylesheets the Inbox app imports, in its order, with :hover and :active as attributes. */
function shippedRules(): Ruled[] {
  const index = readFileSync(join(repo, 'apps/inbox/index.css'), 'utf8');
  const files = [...index.matchAll(/^@import "(\.\.\/\.\.\/packages\/[^"]+\.css)";/gm)].map((m) => resolve(repo, 'apps/inbox', m[1]!));
  expect(files.some((f) => f.endsWith('packages/inbox/inbox.css'))).toBe(true);
  expect(files.some((f) => f.endsWith('packages/inbox/pressFeedback.css'))).toBe(true);
  const out: Ruled[] = [];
  const walk = (node: Sheet, media: string[]) => {
    node.each((child) => {
      if (child.type === 'atrule') {
        if (child.name === 'media') walk(child, [...media, child.params]);
        else if (child.name === 'supports' || child.name === 'layer') walk(child, media);
        return;
      }
      if (child.type !== 'rule') return;
      const rule = child;
      const decls: Ruled['decls'] = [];
      rule.each((d) => { if (d.type === 'decl') decls.push({ prop: d.prop, value: d.value.trim(), important: !!d.important }); });
      const selectors = rule.selectors
        .map((s) => s.trim().replace(/:hover\b/g, '[data-t-hover]').replace(/:active\b/g, '[data-t-active]'))
        .filter((s) => !/::|:(before|after|placeholder|first-line|first-letter)\b/.test(s));
      if (decls.length && selectors.length) out.push({ selectors, media, decls, order: out.length });
    });
  };
  for (const file of files) walk(parseSheet(readFileSync(file, 'utf8')), []);
  return out;
}

/** The end of the balanced group opening at `open`. */
function close(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length - 1;
}
function splitTop(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(' || s[i] === '[') depth++;
    else if (s[i] === ')' || s[i] === ']') depth--;
    else if (s[i] === ',' && depth === 0) { parts.push(s.slice(from, i)); from = i + 1; }
  }
  parts.push(s.slice(from));
  return parts.map((p) => p.trim()).filter(Boolean);
}
/** Selectors Level 4 specificity as one number (ids, classes, types). */
function specificity(sel: string): number {
  let a = 0, b = 0, c = 0;
  const ident = (i: number) => { while (i < sel.length && /[\w\-\\]/.test(sel[i]!)) i++; return i; };
  for (let i = 0; i < sel.length; ) {
    const ch = sel[i]!;
    if (ch === '#') { a++; i = ident(i + 1); }
    else if (ch === '.') { b++; i = ident(i + 1); }
    else if (ch === '[') { b++; i = sel.indexOf(']', i) + 1; }
    else if (ch === ':') {
      const end = ident(i + 1);
      const name = sel.slice(i + 1, end).toLowerCase();
      i = end;
      if (sel[i] === '(') {
        const to = close(sel, i);
        const inner = sel.slice(i + 1, to);
        i = to + 1;
        if (name === 'where') continue;
        if (['is', 'not', 'has', 'matches'].includes(name)) {
          const best = Math.max(0, ...splitTop(inner).map(specificity));
          a += Math.floor(best / 1e6); b += Math.floor(best / 1e3) % 1e3; c += best % 1e3;
        } else b++;
      } else b++;
    } else if (/[a-zA-Z]/.test(ch)) { c++; i = ident(i); }
    else i++;
  }
  return a * 1e6 + b * 1e3 + c;
}

/** The classes a selector's last compound needs (outside any parentheses): a quick way to skip what cannot match. */
function lastClasses(sel: string): string[] {
  let flat = sel;
  for (let was = ''; was !== flat; ) { was = flat; flat = flat.replace(/\([^()]*\)|\[[^[\]]*\]/g, ''); }
  const last = flat.trim().split(/\s*[\s>+~]\s*/).at(-1) ?? '';
  return [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
}

let rules: (Ruled & { keys: string[][]; specs: number[] })[] = [];
let host: HTMLElement | undefined;
let ownTouchPoints: PropertyDescriptor | undefined;
const mediaCache = new Map<string, boolean>();
/** Selectors happy-dom cannot match (it throws): none may name a control this file checks. */
const unmatchable = new Set<string>();

function setScreen(width: number) {
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => 5 });
  (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height: 844 });
  mediaCache.clear();
}
const matchesMedia = (q: string) => {
  let hit = mediaCache.get(q);
  if (hit === undefined) { hit = window.matchMedia(q).matches; mediaCache.set(q, hit); }
  return hit;
};

beforeAll(() => {
  if (!hasDom) return;
  ownTouchPoints = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
  rules = shippedRules().map((r) => ({ ...r, keys: r.selectors.map(lastClasses), specs: r.selectors.map(specificity) }));
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterAll(() => {
  if (!hasDom) return;
  host?.remove();
  delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
  if (ownTouchPoints) Object.defineProperty(navigator, 'maxTouchPoints', ownTouchPoints);
  (window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }).happyDOM.setViewport({ width: 1024, height: 768 });
});

const PAINT = /^(background|background-color|background-image|color|box-shadow|opacity|--.*)$/;

/** The winning declaration of each painting property on one element. */
function winners(el: Element): Record<string, string> {
  const best = new Map<string, Decl>();
  for (const r of rules) {
    if (!r.media.every(matchesMedia)) continue;
    let spec = -1;
    r.selectors.forEach((sel, i) => {
      if (r.specs[i]! <= spec || !r.keys[i]!.every((k) => el.classList.contains(k))) return;
      let hit = false;
      try { hit = el.matches(sel); } catch { unmatchable.add(sel); }
      if (hit) spec = r.specs[i]!;
    });
    if (spec < 0) continue;
    for (const d of r.decls) {
      if (!PAINT.test(d.prop)) continue;
      // `background` sets the colour and the image: one slot, as both write background-color.
      const prop = d.prop === 'background' ? 'background-color' : d.prop;
      const was = best.get(prop);
      const beats = !was || (d.important !== was.important ? d.important : spec !== was.spec ? spec > was.spec : true);
      if (beats) best.set(prop, { prop, value: d.value, important: d.important, spec, order: r.order });
    }
  }
  return Object.fromEntries([...best.entries()].map(([p, d]) => [p, d.value + (d.important ? ' !important' : '')]).sort());
}

type Look = Record<string, string>[];
/** Mount `html` (one element marked data-k), and read the winners on it and its ancestors at rest, hovered and pressed. */
function looks(html: string, hover: 'pointer' | 'highlighted' = 'pointer'): { rest: Look; hover: Look; press: Look } {
  host!.innerHTML = html;
  const el = host!.querySelector<HTMLElement>('[data-k]')!;
  const chain: HTMLElement[] = [];
  for (let n: HTMLElement | null = el; n && n !== host; n = n.parentElement) chain.push(n);
  const read = (): Look => chain.map(winners);
  const rest = read();
  if (hover === 'highlighted') el.setAttribute('data-highlighted', '');
  else for (const n of chain) n.setAttribute('data-t-hover', '');
  const hovered = read();
  el.removeAttribute('data-highlighted');
  for (const n of chain) n.removeAttribute('data-t-hover');
  for (const n of chain) n.setAttribute('data-t-active', '');
  const press = read();
  for (const n of chain) n.removeAttribute('data-t-active');
  return { rest, hover: hovered, press };
}

const inbox = (inner: string) => `<div class="pn-inbox">${inner}</div>`;
const menu = (cls: string, row: string, attrs = '') => `<div class="ib-pm ${cls}" role="menu" ${attrs}>${row}</div>`;
const sidebar = (inner: string) => inbox(`<nav class="ib-side">${inner}</nav>`);
const bg = (look: Look) => look[0]!['background-color'];

describe.skipIf(!hasDom)('a press on a touch screen shows the hover look, and never covers a state', () => {
  for (const width of [390, 900]) {
    describe(`${width === 390 ? 'phone' : 'tablet'} (${width} px, touch)`, () => {
      beforeAll(() => setScreen(width));

      test('a plain menu row presses to its highlighted look, in and out of the Inbox root', () => {
        for (const wrap of [(s: string) => s, inbox]) {
          const { rest, hover, press } = looks(wrap(menu('', '<div class="ib-pmi" role="menuitem" data-k>Today</div>')), 'highlighted');
          expect(press).toEqual(hover);
          expect(bg(press)).not.toBe(bg(rest));
        }
      });

      test("the star menu's current row keeps its fill; checked, typing and quiet rows press as they highlight", () => {
        const current = looks(menu('ib-star-menu', '<div class="ib-pmi" aria-current="true" data-k>Starred</div>'), 'highlighted');
        expect(current.press).toEqual(current.rest);
        expect(current.press).toEqual(current.hover);
        const checked = looks(menu('ib-pc-menu ib-lflt-menu', '<div class="ib-pmi" data-checked data-k>Not seen</div>'), 'highlighted');
        expect(checked.press).toEqual(checked.hover);
        const typing = looks(menu('ib-pc-menu ib-lflt-menu', '<div class="ib-pmi" data-k>harbor</div>', 'data-list-filter-typing'), 'highlighted');
        expect(typing.press).toEqual(typing.hover);
        const typingChecked = looks(menu('ib-pc-menu ib-lflt-menu', '<div class="ib-pmi" data-checked data-k>harbor</div>', 'data-list-filter-typing'), 'highlighted');
        expect(typingChecked.press).toEqual(typingChecked.hover);
        const quiet = looks(menu('', '<div class="ib-pmi ib-tagm-quiet" data-k>New tag</div>'), 'highlighted');
        expect(quiet.press).toEqual(quiet.hover);
      });

      test('a disabled menu row does not change when pressed', () => {
        const { rest, press } = looks(menu('', '<div class="ib-pmi" data-disabled aria-disabled="true" data-k>Archived</div>'));
        expect(press).toEqual(rest);
        const checked = looks(menu('ib-pc-menu', '<div class="ib-pmi" data-checked data-disabled aria-disabled="true" data-k>harbor</div>'));
        expect(checked.press).toEqual(checked.rest);
      });

      test('a coloured tag row presses to its deeper tint; a plain one to the sidebar hover; a selected one keeps its look', () => {
        const tinted = looks(sidebar('<div class="ib-tags"><button class="ib-proj" data-tint="green" data-k>release</button></div>'));
        expect(tinted.press).toEqual(tinted.hover);
        expect(tinted.press[0]!['--ib-tint-fill']).not.toBe(tinted.rest[0]!['--ib-tint-fill']);
        const plain = looks(sidebar('<div class="ib-tags"><button class="ib-proj" data-k>docs</button></div>'));
        expect(plain.press).toEqual(plain.hover);
        expect(bg(plain.press)).not.toBe(bg(plain.rest));
        const on = looks(sidebar('<div class="ib-tags"><button class="ib-proj ib-on" data-tint="green" data-k>release</button></div>'));
        expect(on.press).toEqual(on.rest);
        expect(on.press).toEqual(on.hover);
      });

      test("a project row presses to its row's hover; the selected one, an agent row and a disabled nav row stay as on hover", () => {
        const project = looks(sidebar('<div class="ib-projrow"><button class="ib-proj" data-k>harbor</button></div>'));
        expect(project.press).toEqual(project.hover);
        expect(bg(project.press)).not.toBe(bg(project.rest));
        const selected = looks(sidebar('<div class="ib-projrow"><button class="ib-proj ib-on" data-k>harbor</button></div>'));
        expect(selected.press).toEqual(selected.rest);
        const agent = looks(sidebar('<div class="ib-sbagent"><button class="ib-proj" data-k>The retry worker</button></div>'));
        expect(agent.press).toEqual(agent.hover);
        const nav = looks(sidebar('<button class="ib-nav" data-k>Drafts</button>'));
        expect(nav.press).toEqual(nav.hover);
        const inboxOn = looks(sidebar('<button class="ib-nav ib-on" data-k>Inbox</button>'));
        expect(inboxOn.press).toEqual(inboxOn.rest);
        const disabled = looks(sidebar('<button class="ib-nav" disabled data-k>Artifacts</button>'));
        expect(disabled.press).toEqual(disabled.rest);
        const usage = looks(sidebar('<button class="ib-nav" data-usage-nav data-open data-k>Usage</button>'));
        expect(usage.press).toEqual(usage.hover);
      });

      test('the funnel presses to its hover look and keeps its accent while filters are on', () => {
        for (const head of ['ib-lhead', 'ib-grid-h']) {
          const plain = looks(inbox(`<div class="${head}"><button class="ib-lflt" data-k></button></div>`));
          expect(plain.press).toEqual(plain.hover);
          const set = looks(inbox(`<div class="${head}"><button class="ib-lflt" data-set data-k></button></div>`));
          expect(set.press).toEqual(set.hover);
          expect(set.press[0]!.color).toBe('var(--primary)');
        }
        const tidy = looks(inbox('<div class="ib-lhead"><button class="ib-tidytrig" data-k></button></div>'));
        expect(tidy.press).toEqual(tidy.hover);
      });

      test("every other state of these controls presses as it hovers (open menu, held, quiet, danger, a checked sub-row)", () => {
        const cases: [string, 'pointer' | 'highlighted'][] = [
          [sidebar('<div class="ib-projrow" data-menu><button class="ib-proj" data-k>harbor</button></div>'), 'pointer'],
          [sidebar('<div class="ib-projrow" data-held><button class="ib-proj" data-k>harbor</button></div>'), 'pointer'],
          [sidebar('<div class="ib-projrow"><button class="ib-proj ib-proj-quiet" data-k>quill-docs</button></div>'), 'pointer'],
          [sidebar('<div class="ib-tags"><button class="ib-proj" data-tint="green" data-menu data-k>release</button></div>'), 'pointer'],
          [sidebar('<div class="ib-sbagent" data-menu><button class="ib-proj" data-k>The retry worker</button></div>'), 'pointer'],
          [sidebar('<button class="ib-nav ib-quiet" data-k>Settings</button>'), 'pointer'],
          [inbox('<div class="ib-lhead"><button class="ib-lflt" data-popup-open data-k></button></div>'), 'pointer'],
          [inbox('<div class="ib-lhead"><button class="ib-lflt" data-set data-popup-open data-k></button></div>'), 'pointer'],
          [inbox('<div class="ib-lhead"><button class="ib-tidytrig" data-open data-k></button></div>'), 'pointer'],
          [menu('', '<div class="ib-pmi ib-rvpick-danger" data-k>Discard</div>'), 'highlighted'],
          [menu('ib-pc-menu', '<div class="ib-pmi ib-pmi-sub" data-checked data-k>harbor/api</div>'), 'highlighted'],
          [menu('ib-bflt-menu', '<div class="ib-pmi ib-bflt-act" data-k>New tag…</div>'), 'highlighted'],
          [inbox(menu('ib-bflt-menu', '<div class="ib-pmi ib-bflt-act" data-k>Edit tags…</div>')), 'highlighted'],
        ];
        for (const [html, hover] of cases) {
          const look = looks(html, hover);
          expect({ html, press: look.press }).toEqual({ html, press: look.hover });
        }
      });

      test("the funnel's hover list (mouse only: its hover look is (hover: hover), and it never opens on touch) presses as any menu row of its kind", () => {
        // Its rows are the menu rows' press selectors' too: what recentView.css adds must not make a press there differ.
        for (const checked of ['', ' data-checked']) {
          const peek = looks(inbox(menu('ib-pc-menu ib-vpeek', `<div class="ib-pmi" role="menuitemradio"${checked} data-k>Recent activity</div>`)));
          const plain = looks(inbox(menu('ib-pc-menu', `<div class="ib-pmi" role="menuitemradio"${checked} data-k>Recent activity</div>`)));
          expect(peek.press[0]).toEqual(plain.press[0]);
          expect(peek.rest[0]).toEqual(plain.rest[0]);
        }
      });

      test('icon buttons, whose hovers differ, keep their own look when pressed', () => {
        for (const cls of ['ib-iconbtn ib-inid-del', 'ib-iconbtn ib-artbar-back', 'ib-iconbtn']) {
          const { rest, press } = looks(inbox(`<button class="${cls}" data-k></button>`));
          expect(press).toEqual(rest);
        }
      });
    });
  }

  test('every rule that could style these controls was read: no selector naming one was beyond happy-dom', () => {
    expect([...unmatchable].filter((s) => /\.ib-(pmi|pm|proj|projrow|tags|nav|lflt|tidytrig|iconbtn|side)\b/.test(s))).toEqual([]);
  });
});

/**
 * The thread foot as one system (the owner's picks "Uniform A" and "No pipes, groups set apart"), read from the window's
 * real sheet. What regresses if this fails: reaching (the pointer or keyboard focus), pressing or opening any control
 * in the foot moves or resizes the row (an open list's focus guards beside its button included); reaching one control
 * fills its neighbours too; a divider line comes back; a group stops starting further on than a control inside one, or
 * neighbours' boxes overlap in the tight fit; a hover pill sticks after a tap; the 👍's words leave its accessible
 * name; a reach or press paints over a pressed 👍's green; or a mouse click's lingering focus keeps a fill.
 * The rest look (no fill, no edge) is checked on the cascade in packages/inbox/phoneFootOneRow.test.tsx; the real
 * boxes are measured in tests/e2e/inbox-ack.spec.ts.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Rule } from 'postcss';
import { INBOX_CSS_PATH, parseSheet } from '../packages/ui/scripts/build-inbox-thread-css';

const rules: Rule[] = [];
parseSheet(readFileSync(INBOX_CSS_PATH, 'utf8')).walkRules((rule) => {
  rules.push(rule);
});
const props = (rule: Rule) => rule.nodes.flatMap((n) => (n.type === 'decl' ? [n.prop] : []));
const decl = (rule: Rule, prop: string) => rule.nodes.find((n) => n.type === 'decl' && n.prop === prop)?.toString();
const foot = (selector: string) => selector.includes('.ib-pfoot') || selector.includes('.ib-footrow') || selector.includes('.ib-footbtns');
const reached = (selector: string) => /:hover|:focus-visible|:focus-within|:active|\[aria-expanded="true"\]|\[data-popup-open\]/.test(selector);

/** What a reached, pressed or open control may change without moving anything: paint, and a press's `scale`. */
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color', 'z-index', 'opacity', 'scale']);
const inHoverMedia = (rule: Rule) => rule.parent?.type === 'atrule' && /\(hover: hover\)/.test((rule.parent as unknown as { params: string }).params);
/** `selector`'s compounds, cut at the combinators outside brackets and parentheses. */
const compounds = (selector: string) => {
  const out = [''];
  let depth = 0;
  for (const c of selector) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(c)) {
      if (out[out.length - 1]) out.push('');
    } else out[out.length - 1] += c;
  }
  return out.filter(Boolean);
};
/** A small element tree and a matcher for the selector forms the foot's sheet uses, so a rule is judged by what it
 * matches in the row the components render, not by its text. `state` holds `hover`, `focus-visible`, `disabled`. */
type El = { tag: string; cls: Set<string>; attrs: Record<string, string>; state: Set<string>; kids: El[]; up: El | null };
const h = (spec: string, ...kids: El[]): El => {
  const [, tag, rest] = /^(\w+)(.*)$/.exec(spec)!;
  const el: El = { tag: tag!, cls: new Set(), attrs: {}, state: new Set(), kids, up: null };
  for (const [, c, a, v] of rest!.matchAll(/\.([\w-]+)|\[([\w-]+)(?:=([^\]]*))?\]/g)) c ? el.cls.add(c) : (el.attrs[a!] = v ?? '');
  for (const k of kids) k.up = el;
  return el;
};
const all = (el: El): El[] => [el, ...el.kids.flatMap(all)];
const before = (el: El) => (el.up ? el.up.kids.slice(0, el.up.kids.indexOf(el)) : []);
/** Split outside brackets and parentheses. */
const cut = (text: string, at: RegExp) => {
  const out = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && at.test(c)) out.push(c, '');
    else out[out.length - 1] += c;
  }
  return out;
};
/** `[compound, combinator, compound, …]`, combinators as ' ', '>', '+' or '~'. */
const chain = (selector: string) => {
  const out: string[] = [];
  let comb = '';
  for (const piece of cut(selector.trim(), /[\s>+~]/)) {
    if (/^[\s>+~]$/.test(piece)) comb = piece.trim() || comb || ' ';
    else if (piece) {
      if (out.length) out.push(comb || ' ');
      out.push(piece);
      comb = '';
    }
  }
  return out;
};
const list = (text: string) => cut(text, /,/).filter((p) => p !== ',').map((p) => p.trim());
const simple = (token: string, el: El, root: El): boolean => {
  const [, kind, name, arg] = /^(::?|\.|\[|)([\w-]*)(?:\((.*)\))?/s.exec(token)!;
  if (kind === '.') return el.cls.has(name!);
  if (kind === '[') {
    const [, a, v] = /^\[([\w-]+)(?:[~]?="([^"]*)")?\]$/.exec(token)!;
    return a! in el.attrs && (v === undefined || el.attrs[a!] === v);
  }
  if (kind === '::') return true;
  if (kind === ':') {
    const sibs = el.up?.kids ?? [el];
    if (name === 'is' || name === 'where') return list(arg!).some((s) => matches(s, el, root));
    if (name === 'not') return !list(arg!).some((s) => matches(s, el, root));
    if (name === 'has') return list(arg!).some((rel) => all(root).some((d) => matches(rel, d, root, el)));
    if (name === 'first-child') return sibs[0] === el;
    if (name === 'last-child') return sibs.at(-1) === el;
    if (name === 'nth-last-child') return sibs[sibs.length - Number(arg)] === el;
    return el.state.has(name!);
  }
  return token === '*' || el.tag === token;
};
const compound = (text: string, el: El, root: El) => (text.match(/::?[\w-]+(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?|\.[\w-]+|\[[^\]]*\]|^\*|^\w+/g) ?? []).every((t) => simple(t, el, root));
/** Does `selector` match `el`? With `anchor`, `selector` is relative (`:has()`'s `> x`, `+ x`) to it. */
function matches(selector: string, el: El, root: El, anchor?: El): boolean {
  const text = selector.trim();
  const lead = anchor ? (/^[>+~]/.test(text) ? text[0]! : ' ') : '';
  const body = chain(anchor ? text.replace(/^[>+~]\s*/, '') : text);
  const at = (i: number, e: El): boolean => {
    if (!compound(body[i]!, e, root)) return false;
    if (i === 0) {
      if (!anchor) return true;
      if (lead === '>') return e.up === anchor;
      if (lead === '+') return before(e).at(-1) === anchor;
      if (lead === '~') return before(e).includes(anchor);
      for (let a = e.up; a; a = a.up) if (a === anchor) return true;
      return false;
    }
    const comb = body[i - 1]!;
    if (comb === '>') return !!e.up && at(i - 2, e.up);
    if (comb === '+') return before(e).length > 0 && at(i - 2, before(e).at(-1)!);
    if (comb === '~') return before(e).some((s) => at(i - 2, s));
    for (let a = e.up; a; a = a.up) if (at(i - 2, a)) return true;
    return false;
  };
  return at(body.length - 1, el);
}
/** The value of `prop` the sheet gives `el`: the last foot rule that sets it and matches (later foot rules here are
 * never less specific than earlier ones they override). */
const valueOn = (el: El, root: El, prop: string) =>
  rules.filter((r) => r.parent?.type !== 'atrule' && r.selectors.some((s) => s.includes('.ib-pfoot') && !reached(s) && !s.includes('::') && matches(s, el, root))).flatMap((r) => decl(r, prop)?.split(': ')[1] ?? []).at(-1);

describe('the uniform foot', () => {
  test('at rest no control in the foot has a fill, on any screen: only a pressed 👍 keeps its tint', () => {
    // Every rule, media queries included (a computer-only fill once came back inside `(hover: hover) and (pointer: fine)`).
    const restFill = (el: El, root: El) =>
      rules.filter((r) => r.selectors.some((s) => s.includes('.ib-pfoot') && !reached(s) && !s.includes('::') && matches(s, el, root))).flatMap((r) => (decl(r, 'background') ?? decl(r, 'background-color'))?.split(': ')[1] ?? []).at(-1);
    const controls = [h('button.ib-btn.ib-pri'), h('button.ib-btn[data-reply-button]'), h('button.ib-btn.ib-ack[aria-pressed=false]'), h('button.ib-btn.ib-oq-btn[data-open-questions]'), h('button.ib-btn.ib-oq-btn.ib-pc-chip'), h('button.ib-btn[data-ended-send]'), h('button.ib-btn.ib-st-line')];
    const root = h('div.pn-inbox', h('div.ib-pfoot', h('div.ib-footrow[data-foot-row]', h('div.ib-footbtns[data-foot-buttons]', ...controls))));
    expect(controls.map((c) => restFill(c, root))).toEqual(controls.map(() => 'transparent'));
  });

  test('reaching or opening any control in the foot changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => foot(s) && reached(s)));
    expect(reach.length).toBeGreaterThan(5);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p) && decl(rule, p) !== 'position: relative'), rule.selector).toEqual([]);
  });

  test('a tap leaves no pill behind: every hover fill in the foot holds only where the device can hover', () => {
    const hovers = rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(':hover')) && props(r).some((p) => p.startsWith('background') || p === 'opacity'));
    expect(hovers.length).toBeGreaterThanOrEqual(1);
    for (const rule of hovers) expect(inHoverMedia(rule), rule.selector).toBe(true);
  });

  test('reaching a control fills that control alone: no fill follows a reached sibling, and no segment has square corners', () => {
    const fills = rules.filter((r) => r.selectors.some((s) => foot(s) && /:hover|:focus-visible|:active/.test(s)) && props(r).some((p) => p.startsWith('background')));
    expect(fills.length).toBeGreaterThanOrEqual(3);
    for (const rule of fills)
      for (const s of rule.selectors) {
        const parts = compounds(s);
        expect(/:hover|:focus-visible|:active/.test(parts.slice(0, -1).join(' ')), s).toBe(false);
        expect(/:hover|:focus-visible|:active/.test(parts.at(-1)!.replace(/:has\(.*\)/, '')), s).toBe(true);
        // A pressed 👍 keeps its green for its undo seconds: no reach or press in the row paints over it.
        if (s.includes('.ib-footrow')) expect(s, s).toContain('[aria-pressed="true"]');
      }
    const square = rules.filter((r) => r.selectors.some(foot) && props(r).some((p) => /^border-(start|end)-(start|end)-radius$/.test(p)));
    expect(square.map((r) => r.selector)).toEqual([]);
  });

  test('no line is drawn between the controls: space alone groups the row', () => {
    const drawn = rules.filter((r) => r.selectors.some((s) => /\.ib-foot(btns|row|status|ended)\b|\.ib-st-edge\b/.test(s) && s.endsWith('::before')) && decl(r, 'content') && decl(r, 'content') !== 'content: none');
    expect(drawn.map((r) => r.selector)).toEqual([]);
  });

  test("a focused segment's ring is drawn over the segments that overlap it", () => {
    const ring = rules.find((r) => r.selectors.some((s) => foot(s) && s.endsWith('.ib-btn:focus-visible')) && props(r).includes('outline'));
    expect([decl(ring!, 'position'), decl(ring!, 'z-index')]).toEqual(['position: relative', 'z-index: 2']);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test("the 👍 sits centred in its pill: one padding both sides, its words take no width, and its glyph's empty right side is trimmed", () => {
    const own = (part: string) => rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith(part)));
    const pads = own('.ib-ack').flatMap((r) => r.nodes.flatMap((n) => (n.type === 'decl' && n.prop.startsWith('padding') ? [n.toString()] : [])));
    expect(pads).toEqual(['padding-inline: 10px']);
    expect(own('.ib-ack-l').map((r) => decl(r, 'position'))).toEqual(['position: absolute']);
    // Apple's 👍 inks the left ~0.04em to ~0.98em of its 1.27em advance (measured in the window, 2026-12-14), on its
    // physical right in either direction. Other emoji, and other platforms' 👍, fill their advance: no trim.
    const emojiIn = (attrs: string) => {
      const emoji = h(`span.ib-ack-emoji${attrs}`);
      const root = h('div.pn-inbox', h('div.ib-pfoot', h('div.ib-footbtns', h('span.ib-react', h('button.ib-btn.ib-ack', emoji)))));
      const mine = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-pfoot') && s.includes('.ib-ack-emoji') && matches(s, emoji, root)));
      return (prop: string) => mine.map((r) => decl(r, prop)).filter(Boolean);
    };
    expect(['margin-inline', 'margin-left', 'margin-right'].flatMap(emojiIn(''))).toEqual([]);
    const thumbUp = emojiIn('[data-apple-thumb]');
    expect(thumbUp('margin-inline')).toEqual([]);
    const [left, right] = [thumbUp('margin-left'), thumbUp('margin-right')].map((d) => parseFloat(d.at(-1)!.split(': ')[1]!));
    expect(left).toBeLessThan(0);
    expect(right).toBeLessThan(left!);
    // A whole-pixel size where the engine has `round()`; an older one keeps the plain 15 px rule.
    const rounded = rules.filter((r) => /round\(/.test(decl(r, 'font-size') ?? ''));
    expect(rounded.length).toBeGreaterThan(0);
    for (const r of rounded) expect(r.parent?.type === 'atrule' && (r.parent as unknown as { name: string; params: string }).name === 'supports' && (r.parent as unknown as { params: string }).params.includes('round('), r.selector).toBe(true);
  });

  test('a group starts further on than a control inside one, with a list open too; inside a group neighbours meet, 10 px in from the edge they share', () => {
    // The row as the components render it: ReactionTray.tsx puts its live region (`.ib-sr`) after the 👍, StepsButton.tsx
    // one inside `.ib-st-edge`; an open list puts Base UI's focus guards (and its portal) on both sides of its button.
    const guard = () => h('span[data-base-ui-focus-guard]');
    const PARTS: Record<string, (open: boolean) => El[]> = {
      send: () => [h('button.ib-btn.ib-pri')],
      reply: () => [h('button.ib-btn[data-reply-button]')],
      thumb: () => [h('span.ib-react', h('button.ib-btn.ib-ack[aria-pressed=false]')), h('span.ib-sr')],
      oq: (open) => (open ? [guard(), h('button.ib-btn.ib-oq-btn[data-open-questions]'), guard(), h('span'), guard()] : [h('button.ib-btn.ib-oq-btn[data-open-questions]')]),
      plan: () => [h('button.ib-btn.ib-oq-btn.ib-pc-chip')],
      ended: () => [h('div.ib-footended', h('button.ib-btn[data-ended-send]'), h('button.ib-btn[data-ended-archive]'))],
      steps: () => [h('span.ib-st-edge', h('button.ib-btn.ib-st-line'), h('span.ib-sr'))],
    };
    const GROUP = 'calc(var(--ib-foot-group) - var(--ib-foot-gap))';
    const MEET = 'calc(-1 * var(--ib-foot-gap))';
    const LAYOUTS = [['reply', 'thumb', 'steps'], ['reply', 'thumb', 'oq', 'steps'], ['reply', 'thumb', 'ended', 'steps'], ['send', 'reply', 'oq', 'plan'], ['reply', 'oq', 'ended'], ['reply', 'plan', 'steps']];
    for (const open of [false, true])
      for (const layout of LAYOUTS) {
        const parts = layout.map((k) => PARTS[k]!(open));
        const status = h('div.ib-footstatus[data-foot-status]');
        const root = h('div.pn-inbox', h('div.ib-pfoot', h('div.ib-footrow[data-foot-row]', h('div.ib-footbtns[data-foot-buttons]', ...parts.flat()), status)));
        const name = `${layout.join(' ')}${open ? ', its list open' : ''}`;
        layout.forEach((k, i) => {
          if (i === 0) return;
          const starts = ['oq', 'ended', 'steps'].includes(k) || (k === 'plan' && !layout.includes('oq'));
          const first = parts[i]!.find((e) => !('data-base-ui-focus-guard' in e.attrs))!;
          expect(valueOn(first, root, 'margin-inline-start'), `${name}: ${k}`).toBe(starts ? GROUP : MEET);
        });
        expect(valueOn(status, root, 'margin-inline-start'), `${name}: the draft note`).toBe(GROUP);
        expect(valueOn(status, root, 'padding-inline-start'), `${name}: the draft note`).toBe('11px');
        // Every control with another after it pads 10 px at that edge: 22 px word to word, 22 + the group's space across a group.
        const ended = all(root).find((e) => e.cls.has('ib-footended'));
        const ends = all(root).filter((e) => e.tag === 'button' && e !== ended?.kids[0]);
        for (const b of ends) expect(valueOn(b, root, 'padding-inline-end') ?? valueOn(b, root, 'padding-inline'), `${name}: ${[...b.cls, ...Object.keys(b.attrs)].join('.')}`).toBe('10px');
        if (ended) expect(valueOn(ended.kids[0]!, root, 'padding-inline-start'), `${name}: the ended session's first`).toBe('10px');
      }
    const space = rules.flatMap((r) => r.nodes.flatMap((n) => (n.type === 'decl' && n.prop === '--ib-foot-group' ? [n.value] : [])));
    expect(parseFloat(space[0]!)).toBeGreaterThanOrEqual(8);
    const gap = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => decl(r, 'gap') ?? decl(r, 'column-gap') ?? decl(r, '--ib-foot-gap'));
    expect([gap('.ib-footbtns'), gap('.ib-acts'), gap('.pn-inbox .ib-pfoot .ib-footrow')].flat().map((d) => d?.split(': ')[1])).toEqual(['8px', '8px', '8px']);
    const tight = ['.pn-inbox .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-footrow[data-fit~="tight"] .ib-footbtns', '.pn-inbox .ib-footbtns:has(> [data-fit-tight])'];
    const tightToken = ['.pn-inbox .ib-pfoot .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-pfoot .ib-footbtns:has(> [data-fit-tight])'];
    expect([...tight, ...tightToken].flatMap(gap).map((d) => d?.split(': ')[1])).toEqual(['6px', '6px', '6px', '6px', '6px']);
  });

  test('short of room, the groups close up and the step line gives their space back, so no words go sooner than with hairlines', () => {
    // A custom property inherits: the nearest element (or ancestor) the sheet sets it on.
    const inherited = (el: El, root: El, prop: string) => {
      const up = (e: El): El[] => (e.up ? [e, ...up(e.up)] : [e]);
      for (const e of up(el)) {
        const v = valueOn(e, root, prop);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const px = (v: string | undefined) => parseFloat(v ?? 'NaN');
    const row = (rowAttrs: string, btnsAttrs: string, ...groups: ('oq' | 'ended')[]) => {
      const edge = h('span.ib-st-edge', h('button.ib-btn.ib-st-line'));
      const kids = [h('button.ib-btn[data-reply-button]'), ...groups.map((g) => (g === 'oq' ? h('button.ib-btn.ib-oq-btn[data-open-questions][data-fit-tight]') : h('div.ib-footended'))), edge];
      if (btnsAttrs !== 'tight' && groups.includes('oq')) delete kids[1]!.attrs['data-fit-tight'];
      const root = h('div.pn-inbox', h('div.ib-pfoot', h(`div.ib-footrow[data-foot-row]${rowAttrs}`, h(`div.ib-footbtns[data-foot-buttons]${btnsAttrs === 'tight' ? '' : btnsAttrs}`, ...kids))));
      return { group: px(inherited(edge, root, '--ib-foot-group')), room: inherited(edge, root, '--ib-st-room') };
    };
    const roomy = row('', '', 'oq');
    expect(roomy.group).toBeGreaterThanOrEqual(8);
    // The step name cut (footFit.ts markFootClose), the row's fit narrowing the step line, or the tight spacing.
    for (const [rowAttrs, btnsAttrs] of [['', '[data-foot-close]'], ['', '[data-steps-fit]'], ['', 'tight'], ['[data-fit=steps]', ''], ['[data-fit=tight]', '']]) {
      const short = row(rowAttrs!, btnsAttrs!, 'oq');
      expect(short.group, `${rowAttrs}${btnsAttrs}`).toBeLessThan(roomy.group);
      expect(short.group, `${rowAttrs}${btnsAttrs}`).toBeGreaterThan(0);
    }
    // The step line's least width gives back every group space it and the groups before it add.
    expect(row('', '[data-foot-close]').room).toBe('var(--ib-foot-group)');
    expect(row('', '[data-foot-close]', 'oq').room).toBe('calc(2 * var(--ib-foot-group))');
    expect(row('', '[data-foot-close]', 'ended').room).toBe('calc(2 * var(--ib-foot-group))');
    expect(row('', '[data-foot-close]', 'oq', 'ended').room).toBe('calc(3 * var(--ib-foot-group))');
    const least = rules.filter((r) => r.selectors.some((s) => s.endsWith('.ib-st-edge')) && decl(r, 'min-width')).map((r) => decl(r, 'min-width'));
    expect(least.length).toBeGreaterThan(0);
    for (const d of least) expect(d).toContain('- var(--ib-st-room, 0px)');
  });

  test("the marks sit on the words' x-height centre: the step mark is moved down to it, Reply's arrow and the chevron (ink already low in their box) are not", () => {
    const arrow = h('svg.ib-ic[data-icon=reply]');
    const chev = h('svg.ib-ic');
    const mark = h('svg.ib-ic[data-icon=pause]');
    const chevWrap = h('span.ib-oq-chev', chev);
    const root = h('div.pn-inbox', h('div.ib-pfoot', h('div.ib-footrow', h('div.ib-footbtns', h('button.ib-btn[data-reply-button]', arrow), h('span.ib-st-edge', h('button.ib-btn.ib-st-line', mark, chevWrap))))));
    expect([arrow, chev, chevWrap].map((e) => valueOn(e, root, 'translate') ?? 'none')).toEqual(['none', 'none', 'none']);
    expect(valueOn(mark, root, 'translate')).toBe('0 0.04em');
  });

  test('beside the open questions, a waiting step drops its whole tail, so no gap is left before its chevron', () => {
    const once = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns:has(> .ib-oq-btn)') && s.includes('[data-steps-state="waiting"]')));
    expect(once.map((r) => [compounds(r.selector).at(-1), decl(r, 'display')])).toEqual([['.ib-st-trail', 'display: none']]);
  });

  test('the step line never shows a cut letter: the name keeps a few letters and its "…", or leaves the line whole with its "·"', () => {
    const one = (selector: string) => {
      const rule = rules.find((r) => r.selectors.includes(selector));
      expect(rule, selector).toBeDefined();
      return (prop: string) => decl(rule!, prop)?.split(':').slice(1).join(':').trim();
    };
    // What does not fit goes to a second line that is never shown, not under the clip at the line's end.
    const words = one('.ib-st-words');
    expect([words('flex-wrap'), words('overflow')]).toEqual(['wrap', 'hidden']);
    expect(`${words('line-height')}em`).toBe(words('height')!);
    // The name with its "·" is one piece that never shrinks below its few letters, and grows no wider than its words.
    const lead = one('.ib-st-lead');
    expect(lead('flex')).toMatch(/^1 0 [1-9][\d.]*em$/);
    expect(lead('max-width')).toBe('max-content');
    expect(one('.ib-st-trail')('flex')).toBe('none');
  });

  test("the reached pill is a tint of the text, so it shows on every theme (GitHub light's --muted is paler than its --card)", () => {
    const tints = rules.flatMap((r) => r.nodes.flatMap((n) => (n.type === 'decl' && /^--ib-foot-reach(-on)?$/.test(n.prop) ? [n.value] : [])));
    // Both strengths, in the dark and the light scheme.
    expect(tints.length).toBeGreaterThanOrEqual(4);
    for (const value of tints) expect(value).toMatch(/^color-mix\(in oklab, var\(--foreground\) [\d.]+%, transparent\)$/);
  });

  test("a mouse click's lingering focus does not fill the group: it fills on keyboard focus (focus-visible) only", () => {
    const fills = rules.filter((r) => r.selectors.some((s) => /\.ib-foot(btns|row)\b/.test(s)) && /background/.test(props(r).join()));
    expect(fills.length).toBeGreaterThan(0);
    for (const rule of fills) expect(rule.selector).not.toContain(':focus-within');
  });
});

/**
 * The thread foot as one system (the owner's pick "Uniform A"), read from the window's real sheet. What regresses if
 * this fails: reaching (the pointer or keyboard focus) or opening any control in the foot moves or resizes the row;
 * reaching one control fills its neighbours too, or leaves a seam or hairline against its pill; a line (seam or group
 * hairline) has more room on one side than the other, or the boxes beside it overlap in the tight fit; a hover pill sticks after a tap;
 * the 👍's words leave its accessible name; a pressed 👍 (its undo window) gets a seam beside it; or a mouse click's
 * lingering focus keeps a fill after the pointer leaves.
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
const reached = (selector: string) => /:hover|:focus-visible|:focus-within|\[aria-expanded="true"\]|\[data-popup-open\]/.test(selector);
const thumb = (selector: string) => selector.includes('.ib-footbtns') && /\.ib-ack\b|\.ib-react\b/.test(selector);

/** Paint only: what a reached or open control may change without moving anything. */
const PAINT = new Set(['background', 'background-color', 'border-color', 'color', 'outline', 'outline-offset', 'outline-color', 'z-index', 'opacity']);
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
/** A seam beside the reached control: the reach sits on a sibling before a `+` or `~`. */
const besideReached = (selector: string) => /:hover|:focus-visible/.test(selector.split(/\s[+~]\s/).slice(0, -1).join(' '));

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
/** Is the line drawn on `host` (its `::before`) showing? Drawn by a `content` rule, hidden by an `opacity: 0` one. */
const lineShows = (host: El, root: El) => {
  const on = (r: Rule) => r.selectors.some((s) => s.includes('.ib-pfoot') && s.endsWith('::before') && matches(s.replace(/::before$/, ''), host, root));
  return rules.some((r) => decl(r, 'content') === 'content: ""' && on(r)) && !rules.some((r) => decl(r, 'opacity') === 'opacity: 0' && on(r));
};

describe('the uniform foot', () => {
  test('reaching or opening any control in the foot changes paint only, so nothing in the row moves or resizes', () => {
    const reach = rules.filter((r) => r.selectors.some((s) => foot(s) && reached(s)));
    expect(reach.length).toBeGreaterThan(5);
    for (const rule of reach) expect(props(rule).filter((p) => !PAINT.has(p) && decl(rule, p) !== 'position: relative'), rule.selector).toEqual([]);
  });

  test('a tap leaves no pill behind: every hover fill or hidden seam in the foot holds only where the device can hover', () => {
    const hovers = rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(':hover')) && props(r).some((p) => p.startsWith('background') || p === 'opacity'));
    expect(hovers.length).toBeGreaterThanOrEqual(3);
    for (const rule of hovers) expect(inHoverMedia(rule), rule.selector).toBe(true);
  });

  test('reaching a control fills that control alone: no fill follows a reached sibling, and no segment has square corners', () => {
    const fills = rules.filter((r) => r.selectors.some((s) => foot(s) && /:hover|:focus-visible/.test(s)) && props(r).some((p) => p.startsWith('background')));
    expect(fills.length).toBeGreaterThanOrEqual(3);
    for (const rule of fills)
      for (const s of rule.selectors) {
        const parts = compounds(s);
        expect(/:hover|:focus-visible/.test(parts.slice(0, -1).join(' ')), s).toBe(false);
        expect(/:hover|:focus-visible/.test(parts.at(-1)!.replace(/:has\(.*\)/, '')), s).toBe(true);
      }
    const square = rules.filter((r) => r.selectors.some(foot) && props(r).some((p) => /^border-(start|end)-(start|end)-radius$/.test(p)));
    expect(square.map((r) => r.selector)).toEqual([]);
  });

  test('the seams stay at rest, and the ones touching a reached control step aside by paint only', () => {
    const seams = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith('::before') && !reached(s)) && decl(r, 'content'));
    expect(seams.length).toBeGreaterThanOrEqual(1);
    const aside = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns') && s.endsWith('::before') && /:hover|:focus-visible/.test(s)));
    for (const rule of aside) expect(rule.nodes.map(String), rule.selector).toEqual(['opacity: 0']);
    // Both seams, for the pointer and for the keyboard: the reached control's own (before it) and its neighbour's (after it).
    for (const how of [':hover', ':focus-visible'])
      for (const beside of [false, true]) expect(aside.flatMap((r) => r.selectors).some((s) => s.includes(how) && besideReached(s) === beside), `${how} ${beside}`).toBe(true);
  });

  test("a focused segment's ring is drawn over the segments that overlap it", () => {
    const ring = rules.find((r) => r.selectors.some((s) => foot(s) && s.endsWith('.ib-btn:focus-visible')) && props(r).includes('outline'));
    expect([decl(ring!, 'position'), decl(ring!, 'z-index')]).toEqual(['position: relative', 'z-index: 2']);
  });

  test("the 👍's words are hidden from the eye only; nothing removes them from its name", () => {
    const gone = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-ack-l')) && /display: none|visibility: hidden/.test(r.toString()));
    expect(gone.map((r) => r.selector)).toEqual([]);
  });

  test("the 👍 sits centred between its seams: one padding both sides, its words take no width, and its glyph's empty right side is trimmed", () => {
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

  test('every group hairline has the same room on both sides: the control beside it pads 10 px inside its 1 px edge, like the 👍 and the step line', () => {
    const pads = (side: 'start' | 'end', last: RegExp, also = '') =>
      rules.filter((r) => r.selectors.some((s) => foot(s) && s.includes(also) && last.test(compounds(s).at(-1)!))).flatMap((r) => decl(r, `padding-inline-${side}`) ?? []);
    // Today's buttons pad 13 px: before the step line or an ended session's actions, at both ends of those actions,
    // and before the draft note, each would sit 3 px farther from its hairline than the 👍 does.
    expect(pads('end', /^\.ib-btn:has\(\+ :is\(\.ib-footended, \.ib-st-edge\)\)$/)).toEqual(['padding-inline-end: 10px']);
    expect(pads('end', /^\.ib-btn:last-child$/, '.ib-footended')).toEqual(['padding-inline-end: 10px']);
    expect(pads('start', /^\.ib-btn:first-child$/, '.ib-footended')).toEqual(['padding-inline-start: 10px']);
    expect(pads('end', /^\.ib-btn:last-child$/, ':has(+ .ib-footstatus)')).toEqual(['padding-inline-end: 10px']);
    expect(pads('start', /^\.ib-footstatus$/)).toEqual(['padding-inline-start: 11px']);
    expect(rules.find((r) => r.selector === '.pn-inbox .ib-btn.ib-st-line')?.toString()).toContain('padding: 0 8px 0 10px');
  });

  test('every line, seam or group hairline, sits on the edge its two controls share, so it has the same room on both sides at every fit', () => {
    const lines = rules.filter((r) => decl(r, 'content') === 'content: ""' && r.selectors.some((s) => foot(s) && s.endsWith('::before') && !reached(s)));
    const hosts = lines.flatMap((r) => r.selectors.map((s) => s.replace(/:has\(.*\)::before$|::before$/, '')));
    for (const group of ['.ib-footended', '.ib-st-edge', '.ib-footstatus']) expect(hosts.some((h) => h.includes(group)), group).toBe(true);
    for (const rule of lines) expect(decl(rule, 'inset-inline-start'), rule.selector).toBe('inset-inline-start: -0.5px');
    // Each control after a line overlaps the row's gap exactly: a 24 px group gap (a hairline 23 px from the words on
    // each side) or a 6 px tight gap under an 8 px take-back (boxes 2 px over each other) both fail here.
    const takeBack = rules.filter((r) => decl(r, 'margin-inline-start') === 'margin-inline-start: calc(-1 * var(--ib-foot-gap))').flatMap((r) => r.selectors);
    const unpack = (s: string) => {
      const m = /^(.*):is\(([^()]*)\)$/.exec(s);
      return m ? m[2]!.split(', ').map((part) => m[1] + part) : [s];
    };
    for (const host of hosts.flatMap(unpack)) expect(takeBack.flatMap(unpack), host).toContain(host);
    const gap = (selector: string) => rules.filter((r) => r.selectors.includes(selector)).map((r) => decl(r, 'gap') ?? decl(r, 'column-gap') ?? decl(r, '--ib-foot-gap'));
    expect([gap('.ib-footbtns'), gap('.ib-acts'), gap('.pn-inbox .ib-pfoot .ib-footrow')].flat().map((d) => d?.split(': ')[1])).toEqual(['8px', '8px', '8px']);
    const tight = ['.pn-inbox .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-footrow[data-fit~="tight"] .ib-footbtns', '.pn-inbox .ib-footbtns:has(> [data-fit-tight])'];
    const tightToken = ['.pn-inbox .ib-pfoot .ib-footrow[data-fit~="tight"]', '.pn-inbox .ib-pfoot .ib-footbtns:has(> [data-fit-tight])'];
    expect([...tight, ...tightToken].flatMap(gap).map((d) => d?.split(': ')[1])).toEqual(['6px', '6px', '6px', '6px', '6px']);
  });

  test('every line, seam or group hairline, steps aside while a control beside it is pointed at, keyboard-focused or (the 👍) pressed', () => {
    // The row as the components render it: ReactionTray.tsx puts its live region (`.ib-sr`) after the 👍's group, and
    // StepsButton.tsx puts one after the step line inside `.ib-st-edge`, so neither control is its group's last child.
    const GROUPS: Record<string, () => { nodes: El[]; host: El; controls: El[] }> = {
      reply: () => ((b) => ({ nodes: [b], host: b, controls: [b] }))(h('button.ib-btn[data-reply-button]')),
      thumb: () => ((ack) => ((react) => ({ nodes: [react, h('span.ib-sr')], host: react, controls: [ack] }))(h('span.ib-react', ack)))(h('button.ib-btn.ib-ack[aria-pressed=false]')),
      oq: () => ((b) => ({ nodes: [b], host: b, controls: [b] }))(h('button.ib-btn.ib-oq-btn[data-open-questions]')),
      ended: () => ((bs) => ((g) => ({ nodes: [g], host: g, controls: bs }))(h('div.ib-footended', ...bs)))([h('button.ib-btn[data-ended-send]'), h('button.ib-btn[data-ended-archive]')]),
      steps: () => ((b) => ((g) => ({ nodes: [g], host: g, controls: [b] }))(h('span.ib-st-edge', b, h('span.ib-sr'))))(h('button.ib-btn.ib-st-line')),
    };
    const LAYOUTS = [['reply', 'thumb', 'oq', 'steps'], ['reply', 'thumb', 'ended', 'steps'], ['reply', 'thumb', 'steps'], ['reply', 'thumb'], ['reply', 'oq', 'ended'], ['reply', 'thumb', 'oq']];
    for (const layout of LAYOUTS) {
      const groups = layout.map((g) => GROUPS[g]!());
      const status = h('div.ib-footstatus[data-foot-status]');
      const root = h('div.pn-inbox', h('div.ib-pfoot', h('div.ib-footrow[data-foot-row]', h('div.ib-footbtns[data-foot-buttons]', ...groups.flatMap((g) => g.nodes)), status)));
      const lines = [...groups.slice(1), { host: status, controls: [] as El[] }].map((g, i) => ({ ...g, name: `${layout.join(' ')}: before ${[...layout.slice(1), 'draft note'][i]}`, prev: groups[i]! }));
      for (const line of lines) {
        expect(lineShows(line.host, root), `${line.name}, at rest`).toBe(true);
        // The control before the line pads 10 px inside its 1 px edge (11 px to its words, like after the line).
        const pad = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-pfoot') && matches(s, line.prev.controls.at(-1)!, root))).flatMap((r) => decl(r, 'padding-inline-end') ?? decl(r, 'padding-inline') ?? []);
        expect(pad.at(-1)?.split(': ')[1], `${line.name}: padding before it`).toBe('10px');
        for (const control of [line.prev.controls.at(-1)!, ...line.controls.slice(0, 1)]) {
          const who = `${line.name}, ${control.cls.has('ib-ack') ? '👍' : [...control.cls, ...Object.keys(control.attrs)].join('.')}`;
          for (const how of ['hover', 'focus-visible']) {
            control.state.add(how);
            expect(lineShows(line.host, root), `${who} ${how}`).toBe(false);
            control.state.delete(how);
          }
          if (!control.cls.has('ib-ack')) continue;
          control.attrs['aria-pressed'] = 'true';
          expect(lineShows(line.host, root), `${who} pressed`).toBe(false);
          control.attrs['aria-pressed'] = 'false';
        }
      }
    }
  });

  test('beside the open questions, a waiting step drops its whole tail, so no gap is left before its chevron', () => {
    const once = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns:has(> .ib-oq-btn)') && s.includes('[data-steps-state="waiting"]')));
    expect(once.map((r) => [compounds(r.selector).at(-1), decl(r, 'display')])).toEqual([['.ib-st-trail', 'display: none']]);
  });

  test('a pressed 👍 is its own pill: the seam on it, and its reach hiding the seams beside it, hold only while it is unpressed', () => {
    const thumbReached = (s: string) => compounds(s).some((c) => /\.ib-(ack|react)\b/.test(c) && /:hover|:focus-visible/.test(c));
    const joins = rules.flatMap((r) => r.selectors.filter((s) => s.endsWith('::before') && ((thumb(s) && decl(r, 'content')) || thumbReached(s))));
    expect(joins.length).toBeGreaterThanOrEqual(5);
    for (const s of joins) expect(s, s).toContain('.ib-ack:not([aria-pressed="true"])');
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
    const fills = rules.filter((r) => r.selectors.some((s) => s.includes('.ib-footbtns')) && /background/.test(props(r).join()));
    expect(fills.length).toBeGreaterThan(0);
    for (const rule of fills) expect(rule.selector).not.toContain(':focus-within');
  });
});

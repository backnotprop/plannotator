/**
 * An uploaded SVG that moves, taken apart into still layers and the moves between them (#6571). A browser draws a moving
 * SVG picture again on every frame, and Firefox the page around it too; still layers moved by Web Animations are the
 * compositor's work. Made for what "Animate it" asks for: groups moved by CSS keyframes of transform and opacity.
 *
 * Read only: the file is parsed in a document of its own that never shows, and each layer is an image. Whatever is not
 * understood here gives null, and the picture plays as uploaded.
 */
export interface MovingLayer {
  /** A still picture of the whole tile, `MOVING_BLEED` of it more on every side, or the layers inside this one. */
  inside: string | MovingLayer[];
  transform: string;
  opacity: string;
  origin: string;
  moves: { frames: Keyframe[]; timing: KeyframeAnimationOptions }[];
}

/** What a move brings in from outside the picture's edge is drawn too. */
export const MOVING_BLEED = 0.5;
const MOST_LAYERS = 24;
const UNDRAWN = new Set(['defs', 'style', 'title', 'desc', 'metadata', 'lineargradient', 'radialgradient', 'clippath', 'mask', 'pattern', 'filter', 'symbol', 'marker']);
const LONGHANDS = ['animation-name', 'animation-duration', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-timing-function', 'animation-play-state', 'transform', 'transform-origin', 'transform-box', 'opacity', 'clip-path', 'mask', 'mask-image', 'filter', 'mix-blend-mode', 'translate', 'rotate', 'scale', 'offset-path', 'isolation'];
const WHOLE = ['clip-path', 'mask', 'mask-image', 'filter', 'mix-blend-mode'];
const NEVER = ['translate', 'rotate', 'scale', 'offset-path'];

class NotUnderstood extends Error {}
const no = (): never => {
  throw new NotUnderstood();
};

/** Commas outside brackets. */
const list = (value: string) => value.split(/,(?![^(]*\))/).map((part) => part.trim());
const ms = (value: string) => (/^[-+.\d]+m?s$/.test(value) ? parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) : no());

function specificity(selector: string): number {
  if (/[(|]/.test(selector)) no();
  const count = (re: RegExp) => selector.match(re)?.length ?? 0;
  return count(/#[\w-]+/g) * 1e6 + count(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) * 1e3 + count(/(^|[\s>+~])[a-z][\w-]*/gi);
}

/** Lengths in the picture's own units, as shares of the tile: the layers are the tile's size, whatever that is. */
function shares(value: string, side: number): string {
  if (/matrix|perspective|calc|var\(|3d|[XYZ]?Z\(|min\(|max\(|clamp\(/i.test(value)) no();
  const out = value.replace(/(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)px/gi, (_, n: string) => `${+((Number(n) / side) * 100).toFixed(4)}%`);
  if (/\d(?:em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|in|pt|pc|q)\b/i.test(out)) no();
  return out;
}

/** Firefox writes a third, flat value, which cannot be a share. */
function originOf(value: string, side: number): string {
  const [x = '0px', y = '50%', z] = value.trim().split(/\s+/);
  if (z && parseFloat(z) !== 0) no();
  return shares(`${x} ${y}`, side);
}

export function takeApart(text: string): MovingLayer[] | null {
  try {
    return read(text);
  } catch {
    return null;
  }
}

function read(text: string): MovingLayer[] | null {
  if (!/@keyframes/i.test(text) || /<(?:animate|animateTransform|animateMotion|animateColor|set|script|foreignObject)\b|background|mix-blend/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.querySelector('parsererror')) return null;
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const side = box[2]!;
  if (box.length !== 4 || box[0] !== 0 || box[1] !== 0 || !(side > 0) || box[3] !== side) return null;

  const sheet = new CSSStyleSheet();
  sheet.replaceSync([...doc.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n'));
  const keyframes = new Map<string, CSSKeyframesRule>();
  const rules: { selector: string; weight: number; style: CSSStyleDeclaration }[] = [];
  const gather = (from: CSSRuleList) => {
    for (const rule of from) {
      if (rule instanceof CSSKeyframesRule) keyframes.set(rule.name, rule);
      else if (rule instanceof CSSMediaRule) {
        if (matchMedia(rule.media.mediaText).matches) gather(rule.cssRules);
      } else if (rule instanceof CSSStyleRule) {
        if (rule.cssRules?.length || LONGHANDS.some((name) => rule.style.getPropertyPriority(name))) no();
        for (const selector of list(rule.selectorText)) rules.push({ selector, weight: specificity(selector), style: rule.style });
      } else no();
    }
  };
  gather(sheet.cssRules);
  rules.sort((a, b) => a.weight - b.weight);

  const known = new Map<Element, Map<string, string>>();
  // A share of the picture's size would grow with the room the layers get.
  const shared = /(?:^|[;\s])(?:x|y|cx|cy|r|rx|ry|width|height)\s*:[^;]*%/;
  if (rules.some((rule) => shared.test(rule.style.cssText))) return null;
  for (const el of root.querySelectorAll('rect,circle,ellipse,line,image,use,text,tspan,svg')) {
    if (shared.test(el.getAttribute('style') ?? '') || [...el.attributes].some((a) => /^(?:x|y|x1|x2|y1|y2|cx|cy|dx|dy|r|rx|ry|width|height)$/.test(a.name) && a.value.includes('%'))) return null;
  }

  const styleOf = (el: Element) => {
    let found = known.get(el);
    if (found) return found;
    found = new Map();
    for (const name of ['opacity', 'clip-path', 'mask', 'filter']) if (el.hasAttribute(name)) found.set(name, el.getAttribute(name)!);
    const own = (el as SVGElement).style;
    for (const style of [...rules.filter((rule) => el.matches(rule.selector)).map((rule) => rule.style), ...(own ? [own] : [])]) {
      for (const name of LONGHANDS) {
        const value = style.getPropertyValue(name);
        if (value) found.set(name, value);
      }
    }
    known.set(el, found);
    return found;
  };
  const has = (el: Element, name: string) => !['', 'none', 'normal', 'auto'].includes(styleOf(el).get(name) ?? '');
  const moves = (el: Element) => has(el, 'animation-name');

  const moving = [...root.querySelectorAll('*')].filter(moves);
  if (!moving.length || moves(root) || has(root, 'transform') || has(root, 'opacity') || WHOLE.some((name) => has(root, name)) || root.hasAttribute('transform')) return null;
  const holds = new Set<Element>();
  for (const el of moving) {
    for (let up = el.parentElement; up && up !== root; up = up.parentElement) {
      if (up.localName !== 'g') no();
      holds.add(up);
    }
  }

  // A shape drawn again elsewhere would move there too.
  for (const use of root.querySelectorAll('use')) {
    const target = doc.getElementById((use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '').slice(1));
    if (target && (holds.has(target) || [target, ...target.querySelectorAll('*')].some(moves))) no();
  }

  const movesOf = (el: Element, rest: { transform: string; opacity: string }): MovingLayer['moves'] => {
    const style = styleOf(el);
    const column = (name: string, plain: string) => {
      const values = list(style.get(name) || plain);
      return (i: number) => values[i % values.length]!;
    };
    const [duration, delay, times, direction, fill, easing, state] = [column('animation-duration', '0s'), column('animation-delay', '0s'), column('animation-iteration-count', '1'), column('animation-direction', 'normal'), column('animation-fill-mode', 'none'), column('animation-timing-function', 'ease'), column('animation-play-state', 'running')];
    const driven = new Set<string>();
    let open = false;
    const found = list(style.get('animation-name')!).flatMap((name, i) => {
      const rule = keyframes.get(name.replace(/^["']|["']$/g, ''));
      if (!rule) return [];
      if (state(i) !== 'running') no();
      const at = new Map<number, Keyframe>();
      for (const step of rule.cssRules as unknown as Iterable<CSSKeyframeRule>) {
        for (const key of list(step.keyText)) {
          const offset = key === 'from' ? 0 : key === 'to' ? 1 : parseFloat(key) / 100;
          const frame = at.get(offset) ?? { offset, easing: easing(i) };
          for (const property of step.style) {
            const value = step.style.getPropertyValue(property);
            if (property === 'transform') frame.transform = shares(value, side);
            else if (property === 'opacity') frame.opacity = value;
            else if (property === 'animation-timing-function') frame.easing = value;
            else no();
          }
          at.set(offset, frame);
        }
      }
      // An end the file leaves out is the rest pose, eased like the others (Web Animations would make it linear).
      for (const property of ['transform', 'opacity'] as const) {
        if (![...at.values()].some((frame) => property in frame)) continue;
        if (driven.has(property)) open = true;
        driven.add(property);
        for (const offset of [0, 1]) {
          const frame = at.get(offset) ?? { offset, easing: easing(i) };
          if (property in frame) continue;
          frame[property] = rest[property];
          at.set(offset, frame);
        }
      }
      const count = times(i);
      return [{ frames: [...at.values()].sort((a, b) => a.offset! - b.offset!), timing: { duration: ms(duration(i)), delay: ms(delay(i)), iterations: count === 'infinite' ? Infinity : Number(count), direction: direction(i) as PlaybackDirection, fill: fill(i) as FillMode } }];
    });
    // Two moves of one property build on each other in ways not followed here.
    if (open) no();
    return found;
  };

  let made = 0;
  /** The picture with only `shown` drawn (children of `inside`), and the groups around them at rest. */
  const still = (inside: Element, shown: Set<Element>, bare: Element | null): string => {
    if (++made > MOST_LAYERS) no();
    const copy = root.cloneNode(true) as Element;
    const plain = (el: Element) => {
      el.removeAttribute('transform');
      (el as SVGElement).style.cssText += ';transform:none!important;opacity:1!important';
    };
    const walk = (from: Element, to: Element) => {
      if (from !== root) plain(to);
      const [a, b] = [[...from.children], [...to.children]];
      a.forEach((child, i) => {
        if (UNDRAWN.has(child.localName.toLowerCase())) return;
        if (from === inside ? shown.has(child) : child.contains(inside)) {
          if (child === bare) plain(b[i]!);
          if (from !== inside) walk(child, b[i]!);
        } else (b[i] as SVGElement).style.cssText += ';display:none!important';
      });
    };
    walk(root, copy);
    const calm = doc.createElementNS('http://www.w3.org/2000/svg', 'style');
    calm.textContent = '*{animation:none!important;transition:none!important}';
    copy.append(calm);
    const bleed = side * MOVING_BLEED;
    copy.setAttribute('viewBox', `${-bleed} ${-bleed} ${side + 2 * bleed} ${side + 2 * bleed}`);
    for (const name of ['width', 'height']) copy.setAttribute(name, String(side * (1 + 2 * MOVING_BLEED)));
    return new XMLSerializer().serializeToString(copy);
  };

  const layer = (el: Element, inside: MovingLayer['inside']): MovingLayer => {
    const style = styleOf(el);
    if (NEVER.some((name) => has(el, name)) || !['', 'view-box'].includes(style.get('transform-box') ?? '')) no();
    let transform = has(el, 'transform') ? shares(style.get('transform')!, side) : 'none';
    if (transform === 'none' && el.hasAttribute('transform')) {
      const m = (el as SVGGraphicsElement).transform.baseVal.consolidate()?.matrix;
      if (m) transform = `translate(${(m.e / side) * 100}%,${(m.f / side) * 100}%) matrix(${m.a},${m.b},${m.c},${m.d},0,0)`;
    }
    return { inside, transform, opacity: style.get('opacity') ?? '1', origin: originOf(style.get('transform-origin') ?? '0px 0px', side), moves: moves(el) ? movesOf(el, { transform, opacity: style.get('opacity') ?? '1' }) : [] };
  };
  const layersIn = (inside: Element): MovingLayer[] => {
    const out: MovingLayer[] = [];
    let run = new Set<Element>();
    const flush = () => {
      if (run.size) out.push({ inside: still(inside, run, null), transform: 'none', opacity: '1', origin: '0 0', moves: [] });
      run = new Set();
    };
    for (const child of inside.children) {
      if (UNDRAWN.has(child.localName.toLowerCase())) continue;
      if (holds.has(child)) {
        if (WHOLE.some((name) => has(child, name))) no();
        flush();
        out.push(layer(child, layersIn(child)));
      } else if (moves(child)) {
        flush();
        out.push(layer(child, still(inside, new Set([child]), child)));
      } else run.add(child);
    }
    flush();
    return out;
  };
  // What moves where nothing is drawn (inside a clip, a mask or a shape used elsewhere) cannot be a layer.
  if (moving.some((el) => el.closest([...UNDRAWN].join(',') + ',linearGradient,radialGradient,clipPath'))) return null;
  return layersIn(root);
}

/** The layers as elements over the tile, once every picture in them has loaded; `play` starts each move. */
export async function layOut(src: string, play: (el: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) => void): Promise<{ el: HTMLElement; start: () => void } | null> {
  const answer = await fetch(src);
  if (!answer.ok || !/image\/svg\+xml/.test(answer.headers.get('content-type') ?? '')) return null;
  const layers = takeApart(await answer.text());
  if (!layers) return null;
  const pictures: Promise<unknown>[] = [];
  const starts: (() => void)[] = [];
  const build = (list: MovingLayer[], into: HTMLElement) => {
    for (const layer of list) {
      const el = document.createElement('span');
      el.className = 'am-lay';
      el.style.transform = layer.transform;
      el.style.opacity = layer.opacity;
      el.style.transformOrigin = layer.origin;
      for (const move of layer.moves) starts.push(() => play(el, move.frames, move.timing));
      if (typeof layer.inside === 'string') {
        const img = document.createElement('img');
        const url = URL.createObjectURL(new Blob([layer.inside], { type: 'image/svg+xml' }));
        img.alt = '';
        img.draggable = false;
        img.src = url;
        pictures.push(img.decode().finally(() => URL.revokeObjectURL(url)));
        el.append(img);
      } else build(layer.inside, el);
      into.append(el);
    }
  };
  const el = document.createElement('span');
  el.className = 'am-lays';
  build(layers, el);
  await Promise.all(pictures);
  return { el, start: () => starts.forEach((start) => start()) };
}

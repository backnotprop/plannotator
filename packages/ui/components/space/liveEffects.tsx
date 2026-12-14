// Loaded on demand (see live.tsx): the drawing behind a live tab, row or file card.
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

const tickMs = 140;
const braille = "⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵⠿⠷⠾";
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const forced = matchMedia("(forced-colors: active)");

interface Ticker {
  readonly run: (tick: number) => void;
  readonly settle: (() => void) | undefined;
  shown: boolean;
}

const tickers = new Map<Element, Ticker>();
let interval: ReturnType<typeof setInterval> | undefined;
let tick = 0;

const sync = () => {
  const want = !motion.matches && !document.hidden && [...tickers.values()].some((each) => each.shown);

  if (want && interval === undefined)
    interval = setInterval(() => {
      tick += 1;

      for (const each of tickers.values()) if (each.shown) each.run(tick);
    }, tickMs);
  else if (!want && interval !== undefined) {
    clearInterval(interval);

    interval = undefined;
  }
};

const seen =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const each = tickers.get(entry.target);

          if (each !== undefined) each.shown = entry.isIntersecting;
        }

        sync();
      });

motion.addEventListener("change", () => {
  if (motion.matches) for (const each of tickers.values()) each.settle?.();

  sync();
});

document.addEventListener("visibilitychange", sync);

/** True while the shared clock runs: some live part is on screen, the page is shown and motion is allowed. */
export const clockRunning = () => interval !== undefined;

/** One clock for every live part; a part off screen or on a hidden page is skipped, and none running stops it. */
const onTick = (el: Element, run: (tick: number) => void, settle?: () => void) => {
  tickers.set(el, { run, settle, shown: true });

  seen?.observe(el);

  sync();

  return () => {
    tickers.delete(el);

    seen?.unobserve(el);

    sync();
  };
};

let colors = new WeakMap<Element, Map<string, string>>();

/** Forget resolved colours; call after a theme change the clock can't see (one made below <html>). */
export const recolor = () => {
  colors = new WeakMap();
};

new MutationObserver(recolor).observe(document.documentElement, { attributeFilter: ["class", "style"] });

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", recolor);

/** A CSS colour as the element sees it, so a host's own tokens on an ancestor apply. */
const color = (el: HTMLElement, css: string, system: "CanvasText" | "Highlight") => {
  if (forced.matches) return system;

  const known = colors.get(el)?.get(css);

  if (known !== undefined) return known;

  const before = el.style.color;

  el.style.color = css;

  const value = getComputedStyle(el).color;

  el.style.color = before;

  colors.set(el, (colors.get(el) ?? new Map<string, string>()).set(css, value));

  return value;
};

const icon = "var(--pn-space-text-3, color-mix(in oklab, var(--muted-foreground, GrayText) 50%, var(--foreground, CanvasText)))";
const accent = "var(--pn-space-accent, var(--primary, AccentColor))";
const ink = "var(--pn-space-text, var(--foreground, CanvasText))";
const text2 = "var(--pn-space-text-2, color-mix(in oklab, var(--foreground, CanvasText) 85%, var(--card, Canvas)))";
const ground = "var(--pn-space-bg, var(--card, Canvas))";

const sized = (canvas: HTMLCanvasElement, width: number, height: number) => {
  const ratio = devicePixelRatio;
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);

  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const g = canvas.getContext("2d");

  g?.setTransform(ratio, 0, 0, ratio, 0, 0);

  g?.clearRect(0, 0, width, height);

  return g;
};

const dot = (g: CanvasRenderingContext2D, x: number, y: number, r: number) => {
  g.moveTo(x + r, y);

  g.arc(x, y, r, 0, Math.PI * 2);
};

const level = () => {
  const r = Math.random();

  return r < 0.45 ? 0 : r < 0.8 ? 1 : 2;
};

export const LiveDots = ({ size }: { size: 12 | 16 }) => {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const state = Array.from({ length: 6 }, level);

    const draw = () => {
      const el = canvas.current;
      const g = el === null ? null : sized(el, size, size);

      if (el === null || g === null) return;

      for (const lv of [1, 2]) {
        g.beginPath();

        state.forEach((each, i) => {
          if (each === lv) dot(g, size / 2 + ((i % 3) - 1) * 3, size / 2 + (i < 3 ? -1.5 : 1.5), 0.75);
        });

        g.fillStyle = color(
          el,
          lv === 2 ? icon : `color-mix(in oklab, ${icon} 42%, transparent)`,
          "CanvasText",
        );

        g.fill();
      }
    };

    draw();

    return canvas.current === null
      ? undefined
      : onTick(canvas.current, () => {
          for (let i = 0; i < state.length; i += 1) if (Math.random() < 0.3) state[i] = level();

          draw();
        });
  }, [size]);

  return <canvas ref={canvas} aria-hidden className="pn-space-live pn-space-live-dots" style={{ width: size, height: size }} />;
};

const cellsOf = (text: Text, from: HTMLElement, x0: number, top: number) => {
  const range = document.createRange();
  const box = from.getBoundingClientRect();
  const cells: [number, number][] = [];

  for (let i = 0; i < text.data.length; i += 1) {
    if (text.data[i] === " ") continue;

    range.setStart(text, i);

    range.setEnd(text, i + 1);

    const rect = range.getBoundingClientRect();

    if (rect.right > box.right) break;

    const cols = Math.max(1, Math.round(rect.width / 3.4));
    const left = rect.left - box.left + (rect.width - (cols - 1) * 3.4) / 2;

    for (let cx = 0; cx < cols; cx += 1) for (let cy = 0; cy < 4; cy += 1) cells.push([x0 + left + cx * 3.4, top + cy * 3]);
  }

  return cells;
};

const running = new WeakMap<HTMLElement, Animation[]>();

const quiet = (all: Animation[]) => {
  for (const each of all) each.finished.catch(() => undefined);

  return all;
};

const backdrop = (from: HTMLElement, probe: HTMLElement) => {
  for (let el: HTMLElement | null = from; el !== null; el = el.parentElement) {
    const fill = getComputedStyle(el).backgroundColor;

    if (!/^rgba\(.*,\s*0\)$|^transparent$/u.test(fill)) return fill;
  }

  return color(probe, ground, "CanvasText");
};

/** Sweep a name once: the letters turn to dots and back, left to right. */
export const decodeName = (name: HTMLElement, layer: HTMLElement) => {
  for (const each of running.get(name) ?? []) each.cancel();

  if (motion.matches) {
    running.set(name, quiet([name.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: "ease-out" })]));

    return;
  }

  const text = name.firstChild;
  const frame = layer.firstElementChild;
  const canvas = frame?.firstElementChild;

  if (!(text instanceof Text) || name.offsetWidth === 0 || !(frame instanceof HTMLElement) || !(canvas instanceof HTMLCanvasElement)) return;

  const range = document.createRange();

  range.selectNodeContents(name);

  const box = name.getBoundingClientRect();
  const span = Math.min(range.getBoundingClientRect().right, box.right) - box.left;
  const win = 22;

  Object.assign(layer.style, {
    left: `${String(name.offsetLeft)}px`,
    top: `${String(name.offsetTop)}px`,
    width: `${String(box.width)}px`,
    height: `${String(box.height)}px`,
  });

  frame.style.width = `${String(win)}px`;

  frame.style.background = backdrop(name, canvas);

  const g = sized(canvas, box.width, box.height);

  if (g === null) return;

  Object.assign(canvas.style, { width: `${String(box.width)}px`, height: `${String(box.height)}px` });

  const cells = cellsOf(text, name, 0, box.height / 2 - 4.5);

  for (const lv of [1, 2]) {
    g.beginPath();

    for (const [x, y] of cells) if (Math.max(1, level()) === lv) dot(g, x, y, 0.7);

    g.fillStyle = color(
      canvas,
      lv === 2 ? text2 : `color-mix(in oklab, ${ink} 38%, transparent)`,
      "CanvasText",
    );

    g.fill();
  }

  const timing = { duration: Math.min(600, Math.max(380, (span + win) / 0.28)), easing: "linear" };

  layer.style.visibility = "visible";

  const sweep = quiet([
    frame.animate([{ transform: `translateX(${String(-win)}px)` }, { transform: `translateX(${String(span)}px)` }], timing),
    canvas.animate([{ transform: `translateX(${String(win)}px)` }, { transform: `translateX(${String(-span)}px)` }], timing),
  ]);

  running.set(name, sweep);

  const clear = () => {
    if (running.get(name) === sweep) layer.style.visibility = "hidden";
  };

  sweep[0]?.addEventListener("finish", clear);

  sweep[0]?.addEventListener("cancel", clear);
};

export const NameLayer = ({ layer }: { layer: RefObject<HTMLSpanElement | null> }) => (
  <span ref={layer} aria-hidden className="pn-space-live pn-space-live-layer">
    <span className="pn-space-live-window">
      <canvas className="pn-space-live-sweep" />
    </span>
  </span>
);

/** The file card's icon while an agent works in the file: a 7×7 field of dots, some lit. */
export const IconMatrix = () => {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const draw = () => {
      const el = canvas.current;
      const g = el === null ? null : sized(el, 30, 30);

      if (el === null || g === null) return;

      const lit = color(el, accent, "Highlight");
      const grey = color(el, icon, "CanvasText");
      const groups = new Map<number, [number, number][]>();

      for (let i = 0; i < 7; i += 1)
        for (let j = 0; j < 7; j += 1) {
          const alpha = Math.random() < 0.38 ? ([0.45, 0.75, 1][Math.floor(Math.random() * 3)] ?? 1) : 0.16;

          groups.set(alpha, [...(groups.get(alpha) ?? []), [2.4 + i * 4.2, 2.4 + j * 4.2]]);
        }

      for (const [alpha, dots] of groups) {
        g.globalAlpha = alpha;

        g.fillStyle = alpha === 0.16 ? grey : lit;

        g.beginPath();

        for (const [x, y] of dots) dot(g, x, y, 1.24);

        g.fill();
      }

      g.globalAlpha = 1;
    };

    draw();

    return canvas.current === null ? undefined : onTick(canvas.current, draw);
  }, []);

  return <canvas ref={canvas} aria-hidden className="pn-space-live pn-space-live-matrix" />;
};

/** "Claude Code · writing", scrambling in from the left. */
export const Writing = ({ text }: { text: string }) => {
  const shown = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = shown.current;

    if (el === null) return undefined;

    el.textContent = text;

    const put = (line: string) => {
      if (el.textContent !== line) el.textContent = line;
    };

    return onTick(
      el,
      (at) => {
        const reveal = ((at % 22) / 14) * text.length;

        put(Array.from(text, (ch, i) => (ch === " " || i < reveal ? ch : (braille[Math.floor(Math.random() * braille.length)] ?? ch))).join(""));
      },
      () => {
        put(text);
      },
    );
  }, [text]);

  return (
    <span className="pn-space-live pn-space-live-writing">
      <span className="pn-space-sr">{text}</span>
      <span ref={shown} data-line="" aria-hidden />
    </span>
  );
};

const scaffold = (host: HTMLElement, canvas: HTMLCanvasElement) => {
  const frame = host.getBoundingClientRect();
  const g = sized(canvas, frame.width, frame.height);

  if (g === null) return;

  const at = (x: number, y: number) => {
    g.globalAlpha = 0.35 + 0.65 * Math.random();

    g.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
  };

  g.fillStyle = color(canvas, accent, "Highlight");

  const box = host.querySelector("[data-box]")?.getBoundingClientRect();

  if (box !== undefined) {
    const x0 = box.left - frame.left + 0.8;
    const y0 = box.top - frame.top + 0.8;
    const side = box.width - 1.6;

    for (let i = 0; i <= side; i += 3)
      for (const [x, y] of [
        [x0 + i, y0],
        [x0 + i, y0 + side],
        [x0, y0 + i],
        [x0 + side, y0 + i],
      ] as const)
        at(x, y);
  }

  for (const line of host.querySelectorAll<HTMLElement>("[data-line]")) {
    const range = document.createRange();

    range.selectNodeContents(line);

    const own = line.getBoundingClientRect();
    const right = Math.min(range.getBoundingClientRect().right, own.right);
    const y = own.bottom + 0.5 - frame.top;

    for (let x = own.left + 1; x <= right; x += 3) at(x - frame.left, y);
  }

  g.globalAlpha = 1;
};

const hold = (from: number, to: number) => [{ opacity: from }, { opacity: to, offset: 0.3 }, { opacity: to, offset: 0.5 }, { opacity: from }];

const rebuild = (host: HTMLElement, canvas: HTMLCanvasElement) => {
  const parts = [...host.querySelectorAll<HTMLElement>("[data-part]")];

  if (motion.matches) return quiet(parts.map((part) => part.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: "ease-out" })));

  scaffold(host, canvas);

  const timing = { duration: 600, easing: "cubic-bezier(0.77, 0, 0.175, 1)" };

  return quiet([canvas.animate(hold(0, 1), timing), ...parts.map((part) => part.animate(hold(1, 0.08), timing))]);
};

/** One write landing on a card: its parts fade to a dotted outline of themselves and back. */
export const Rebuild = ({ card }: { card: RefObject<HTMLElement | null> }) => {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const all = card.current === null || canvas.current === null ? [] : rebuild(card.current, canvas.current);

    return () => {
      for (const each of all) each.cancel();
    };
  }, [card]);

  return <canvas ref={canvas} aria-hidden className="pn-space-live pn-space-live-rebuild" />;
};

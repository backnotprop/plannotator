/**
 * What the page sees of one action, in every engine: put in before the page's own scripts (`addInitScript`), so it uses
 * nothing from outside itself. `arm` waits for the next real input; from then on every frame is looked at after it was
 * painted: what is on screen, where, and what changed since the frame before. The Layout Shift API is read too, but the
 * frame-by-frame look also sees a move inside 500 ms of a press, a transform, a box that grows and a scroll nobody made.
 */
export interface Move { name: string; dx: number; dy: number; also: number }
export interface Jump { at: number; moved: Move[]; grew: { name: string; dw: number; dh: number }[]; came: { name: string; h: number }[]; went: { name: string; h: number }[]; scrolled: { name: string; by: number; grown: number }[]; running: string[] }
export interface Recorded {
  input: string;
  on: string;
  firstMs: number;
  firstWhat: string;
  contentMs: number;
  stillMs: number;
  stillWhat: string;
  longestGapMs: number;
  /** The longest pause after everything looked still: a click then waits for it. */
  laterGapMs: number;
  dropped: number;
  frames: number;
  jumps: Jump[];
  blanks: { region: string; from: number; ms: number }[];
  loading: { name: string; from: number; ms: number }[];
  shifts: { at: number; value: number; hadInput: boolean; sources: { name: string; dx: number; dy: number; dh: number }[] }[];
  tasks: { at: number; ms: number; block: number; style: number; scripts: { what: string; ms: number; layout: number }[] }[];
  /** What looking cost, ms per frame. */
  lookMs: number;
  /** performance.timeOrigin + the press, to set the requests beside it. */
  epoch: number;
}

export function recorder() {
  if (window.top !== window) return;
  type Box = { x: number; y: number; w: number; h: number; text: string; scroller: Element | null; parent: Element | null; region: string; loading: boolean };
  const REGIONS = { sidebar: ".ib-side", list: ".ib-listcol", thread: "section.ib-pane", view: "section.ib-view, dialog[open], [data-attachment-pane]" };
  const regionOf = (el: Element) => { for (const region in REGIONS) if (el.matches(REGIONS[region as keyof typeof REGIONS])) return region; return ""; };
  const waiting = (el: Element) => el.getAttribute("aria-busy") === "true" || el.hasAttribute("data-loading") || /skeleton|shimmer/.test(el.getAttribute("class") ?? "");
  /** Living figures: they blink and look about by themselves. */
  const FIGURES = "[class*='ib-tot'], [class*='ib-tater'], [data-agent-mark]";
  const LEAF = new Set(["P", "PRE", "CODE", "SVG", "svg", "H1", "H2", "H3", "H4", "IFRAME", "CANVAS", "VIDEO", "TABLE", "KBD"]);
  const name = (el: Element | null): string => {
    if (!(el instanceof Element)) return "the window";
    const one = (e: Element) => {
      const cls = [...e.classList].filter((c) => /^(ib|pc|pn|question|annotation)-/.test(c)).slice(0, 2).join(".");
      const data = [...e.attributes].find((a) => /^data-/.test(a.name) && !/state|keys|theme|slot/.test(a.name))?.name;
      return `${e.tagName.toLowerCase()}${cls ? `.${cls}` : ""}${data && !cls ? `[${data}]` : ""}`;
    };
    const up = el.parentElement?.closest("[class*='ib-'], [data-attachment-pane], dialog");
    return `${up && up !== document.body ? `${one(up)} > ` : ""}${one(el)}`;
  };
  const shownPart = (from: number, size: number, most: number) => Math.min(from + size, most) - Math.max(from, 0);
  const visible = (el: Element) => el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions);

  /** Every box on screen, parents first. A long list is entered at its first row in view. */
  function look(endless: Set<Element>): Map<Element, Box> {
    const seen = new Map<Element, Box>();
    const visit = (el: Element, parent: Element | null, scroller: Element | null, depth: number, inside: string) => {
      // What turns for ever (a mark, a spinner) is not looked into.
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || endless.has(el) || seen.size > 2500 || el.matches(FIGURES)) return;
      const r = el.getBoundingClientRect();
      const flat = r.width === 0 || r.height === 0;
      if (flat && !el.firstElementChild) return;
      if (!flat && (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth)) return;
      if (!visible(el)) return;
      const region = (el.className || el.tagName === "DIALOG" || el.tagName === "SECTION" ? regionOf(el) : "") || inside;
      const first = el.firstChild;
      const words = first?.nodeType === 3 ? (first as Text).data.trim() : LEAF.has(el.tagName) ? (el.textContent ?? "").slice(0, 60) : "";
      const image = el as HTMLImageElement;
      const text = el.tagName === "IMG" ? (image.complete && image.naturalWidth > 0 ? "picture drawn" : "") : words.slice(0, 60);
      if (!flat) seen.set(el, { x: r.x, y: r.y, w: r.width, h: r.height, text, scroller, parent, region, loading: waiting(el) });
      if (LEAF.has(el.tagName) || depth > 40) return;
      const inner = el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0 && el !== document.body ? el : scroller;
      const kids = el.children;
      let from = 0;
      if (kids.length > 60) {
        let to = kids.length - 1;
        while (from < to) {
          const mid = (from + to) >> 1;
          if (kids[mid]!.getBoundingClientRect().bottom > 0) to = mid;
          else from = mid + 1;
        }
      }
      let past = 0;
      for (let i = from; i < kids.length && past < 4; i++) {
        visit(kids[i]!, flat ? parent : el, inner, depth + 1, region);
        if (kids.length > 60) past = kids[i]!.getBoundingClientRect().top >= innerHeight ? past + 1 : 0;
      }
    };
    visit(document.body, null, null, 0, "");
    return seen;
  }

  const moving = () => document.getAnimations().flatMap((a) => {
    const target = (a.effect as KeyframeEffect | null)?.target;
    return a.playState === "running" && target ? [{ target, endless: a.effect!.getTiming().iterations === Infinity, what: () => `${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName ?? "script"} on ${name(target)}` }] : [];
  });

  type Run = {
    done: () => boolean; every: number; quiet: number; start: number; input: string; on: string; epoch: number;
    prev: Map<Element, Box>; scrolls: Map<Element, [number, number]>; noise: Set<Element>;
    first: number; firstWhat: string; content: number; last: number; lastWhat: string;
    frames: number[]; cost: number[]; jumps: Jump[]; texts: [number, Record<string, number>][]; loading: Map<string, [number, number]>; attr: string;
    finish: (r: Recorded) => void; fail: (e: Error) => void; n: number;
  };
  let run: Run | null = null;

  const observe = (type: string, hear: (entry: any) => void) => {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return;
    new PerformanceObserver((list) => list.getEntries().forEach(hear)).observe({ type, buffered: false } as PerformanceObserverInit);
  };
  const tasks: Recorded["tasks"] = [];
  const shifts: (Recorded["shifts"][number] & { at: number })[] = [];
  observe("layout-shift", (e) => shifts.push({ at: e.startTime, value: e.value, hadInput: e.hadRecentInput, sources: e.sources.map((s: any) => ({ name: name(s.node?.nodeType === 1 ? s.node : s.node?.parentElement ?? null), dx: Math.round(s.currentRect.x - s.previousRect.x), dy: Math.round(s.currentRect.y - s.previousRect.y), dh: Math.round(s.currentRect.height - s.previousRect.height) })) }));
  observe("long-animation-frame", (e) => tasks.push({ at: e.startTime, ms: e.duration, block: e.blockingDuration, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts: e.scripts.map((s: any) => ({ what: `${s.invoker} ${s.sourceFunctionName || ""} ${String(s.sourceURL).split("/").pop()}:${s.sourceCharPosition}`, ms: s.duration, layout: s.forcedStyleAndLayoutDuration })) }));

  function begin(event: Event) {
    if (!run || run.start) return;
    run.start = Math.min(event.timeStamp || performance.now(), performance.now());
    run.epoch = performance.timeOrigin + run.start;
    run.input = event.type;
    run.on = name(event.target as Element);
    watch.observe(document, { subtree: true, attributes: true, attributeFilter: ["class", "aria-pressed", "aria-selected", "aria-current", "aria-expanded", "aria-checked", "hidden", "open", "data-state"] });
    frame();
  }
  for (const type of ["pointerdown", "touchstart", "keydown", "wheel", "resize"]) addEventListener(type, begin, { capture: true, passive: true });
  const watch = new MutationObserver((list) => {
    if (!run || run.attr) return;
    const hit = list.find((m) => run!.prev.has(m.target as Element) && !run!.noise.has(m.target as Element));
    if (hit) run.attr = `${hit.attributeName} on ${name(hit.target as Element)}`;
  });

  // A frame's own end: resize observers run after its layout, right before its paint. A message sent from it can wait 80 ms in WebKit.
  const mark = document.createElement("i");
  const framed = new ResizeObserver(() => {
    if (!run) return;
    const t = performance.now() - run.start;
    if (!run.content && run.done()) run.content = t;
    if (!run.first && (run.attr || run.content)) { run.first = t; run.firstWhat = run.attr || "content"; }
  });
  const channel = new MessageChannel();
  function frame() {
    requestAnimationFrame((at) => {
      if (!run) return;
      run.frames.push(at);
      if (!mark.isConnected && document.body) { mark.style.cssText = "position:fixed;left:-20px;top:0;height:1px"; document.body.append(mark); framed.observe(mark); }
      mark.style.width = mark.style.width === "1px" ? "2px" : "1px";
      channel.port2.postMessage(0);
      frame();
    });
  }
  channel.port1.onmessage = () => {
    if (!run) return;
    try {
      painted(run);
    } catch (error) {
      const { fail } = run;
      run = null;
      fail(error as Error);
    }
  };

  function painted(r: Run) {
    const now = performance.now();
    const t = now - r.start;
    r.n += 1;
    const ready = r.done();
    if (ready && !r.content) r.content = t;
    if (r.n % r.every === 0) {
      const what = compare(r, t);
      if (what) {
        r.last = t;
        r.lastWhat = what;
      }
      if (!r.first && (what || r.attr)) {
        r.first = t;
        r.firstWhat = r.attr || what;
      }
    }
    if (ready && !r.last) r.last = t;
    r.cost.push(performance.now() - now);
    if (r.content && t - Math.max(r.last, r.content) > r.quiet) return end(r);
    if (t > 25_000) {
      if (!r.content) throw new Error(`the action did not happen: what it should show was not there after 25 s (input: ${r.input} on ${r.on}, first change: ${r.firstWhat || "none"})`);
      r.lastWhat = `never still: ${r.lastWhat}`;
      end(r);
    }
  }

  function compare(r: Run, t: number): string {
    const running = moving();
    const now = look(new Set(running.filter((one) => one.endless).map((one) => one.target)));
    const scrolled: Jump["scrolled"] = [];
    const by = new Map<Element, number>();
    for (const box of now.values()) {
      const s = box.scroller;
      if (!s || by.has(s)) continue;
      const was = r.scrolls.get(s);
      by.set(s, was ? s.scrollTop - was[0] : 0);
      if (was && Math.abs(s.scrollTop - was[0]) >= 1) scrolled.push({ name: name(s), by: Math.round(s.scrollTop - was[0]), grown: Math.round(s.scrollHeight - was[1]) });
      r.scrolls.set(s, [s.scrollTop, s.scrollHeight]);
    }
    const delta = new Map<Element, string>();
    const moved = new Map<string, Move & { size: number }>();
    const grew: Jump["grew"] = [];
    const came: Jump["came"] = [];
    let what = "";
    for (const [el, box] of now) {
      if (r.noise.has(el)) continue;
      const was = r.prev.get(el);
      if (!was) {
        if (!box.parent || r.prev.has(box.parent)) came.push({ name: name(el), h: Math.round(box.h) });
        what ||= `came: ${name(el)}`;
        continue;
      }
      if (was.text !== box.text) what ||= `words: ${name(el)} "${was.text}" to "${box.text}"`;
      const dx = Math.round(box.x - was.x);
      const dy = Math.round(box.y - was.y);
      // Only what of a box is in the window: a list growing far below is not seen.
      const dw = Math.round(shownPart(box.x, box.w, innerWidth) - shownPart(was.x, was.w, innerWidth));
      const dh = Math.round(shownPart(box.y, box.h, innerHeight) - shownPart(was.y, was.h, innerHeight));
      if (dw || dh) {
        grew.push({ name: name(el), dw, dh });
        what ||= `grew: ${name(el)}`;
      }
      if (!dx && !dy) continue;
      const key = `${dx},${dy}`;
      delta.set(el, key);
      what ||= `moved: ${name(el)}`;
      if (box.parent && delta.get(box.parent) === key) continue;
      const size = box.w * box.h;
      const group = moved.get(key);
      if (!group) moved.set(key, { name: name(el), dx, dy, also: 0, size });
      else {
        group.also += 1;
        if (size > group.size) Object.assign(group, { name: name(el), size });
      }
    }
    const went: Jump["went"] = [];
    for (const [el, was] of r.prev) if (!now.has(el) && !r.noise.has(el) && (!was.parent || now.has(was.parent))) {
      went.push({ name: name(el), h: Math.round(was.h) });
      what ||= `went: ${name(el)}`;
    }
    r.prev = now;
    if (r.start && (moved.size || grew.length || scrolled.length)) {
      // A row under a scroll that moved by just that much is the scroll, not a move of its own.
      const own = [...moved.values()].filter((m) => m.dx !== 0 || !scrolled.some((s) => Math.abs(m.dy + s.by) <= 1)).map(({ size: _, ...move }) => move);
      const big = <T extends { h: number }>(list: T[]) => list.sort((a, b) => b.h - a.h).slice(0, 5);
      if (r.jumps.length < 400) r.jumps.push({ at: t, moved: own.sort((a, b) => b.also - a.also).slice(0, 5), grew: grew.sort((a, b) => Math.abs(b.dh) + Math.abs(b.dw) - Math.abs(a.dh) - Math.abs(a.dw)).slice(0, 5), came: big(came), went: big(went), scrolled, running: running.filter((a) => !a.endless).slice(0, 5).map((a) => a.what()) });
    }
    if (r.start) {
      const texts: Record<string, number> = {};
      for (const [el, box] of now) {
        if (box.region) texts[box.region] = (texts[box.region] ?? 0) + (box.text ? 1 : 0);
        if (!box.loading) continue;
        const key = name(el);
        r.loading.set(key, [r.loading.get(key)?.[0] ?? t, t]);
      }
      r.texts.push([t, texts]);
    }
    return what;
  }

  function end(r: Run) {
    run = null;
    watch.disconnect();
    // The observers answer after the frame they are about.
    setTimeout(() => {
      const still = Math.max(r.last, r.content);
      const until = r.start + still + 50;
      const stamps = r.frames.filter((at) => at <= until);
      const gaps = stamps.map((at, i) => at - (i ? stamps[i - 1]! : r.start));
      const blanks: Recorded["blanks"] = [];
      for (const region of Object.keys(REGIONS)) {
        let from = -1;
        for (const [t, texts] of r.texts) {
          const empty = texts[region] === 0;
          if (empty && from < 0) from = t;
          if (!empty && from >= 0) {
            if (texts[region] !== undefined) blanks.push({ region, from, ms: t - from });
            from = -1;
          }
        }
      }
      const inside = (at: number, ms = 0) => at + ms >= r.start && at <= until;
      const mean = r.cost.reduce((a, b) => a + b, 0) / r.cost.length;
      r.finish({
        input: r.input, on: r.on, firstMs: r.first, firstWhat: r.firstWhat, contentMs: r.content, stillMs: still, stillWhat: r.lastWhat,
        longestGapMs: Math.max(0, ...gaps), laterGapMs: Math.max(0, ...r.frames.slice(stamps.length).map((at, i) => at - (r.frames[stamps.length + i - 1] ?? at))), dropped: gaps.reduce((n, gap) => n + Math.max(0, Math.round(gap / (1000 / 60)) - 1), 0), frames: stamps.length,
        jumps: r.jumps, blanks, loading: [...r.loading].map(([key, [from, to]]) => ({ name: key, from, ms: to - from })),
        shifts: shifts.filter((s) => inside(s.at)).map((s) => ({ ...s, at: s.at - r.start })), tasks: tasks.filter((s) => s.at + s.ms >= r.start).map((s) => ({ ...s, at: s.at - r.start })),
        lookMs: mean, epoch: r.epoch,
      });
      shifts.length = tasks.length = 0;
    }, 120);
  }

  const blank = (options: { done: () => boolean; every?: number; quiet?: number }, finish: Run["finish"], fail: Run["fail"]): Run => ({ done: options.done, every: options.every ?? 1, quiet: options.quiet ?? 600, start: 0, input: "", on: "", epoch: 0, prev: new Map(), scrolls: new Map(), noise: new Set(), first: 0, firstWhat: "", content: 0, last: 0, lastWhat: "", frames: [], cost: [], jumps: [], texts: [], loading: new Map(), attr: "", finish, fail, n: 0 });
  const ready = () => {
    let finish!: Run["finish"];
    let fail!: Run["fail"];
    const result = new Promise<Recorded>((yes, no) => ((finish = yes), (fail = no)));
    result.catch(() => {});
    return { finish, fail, result };
  };

  (window as any).__look = {
    /** Ready for one action. Rejects when `done` holds already: an action that changes nothing measures nothing. */
    async arm(options: { done: () => boolean; every?: number; quiet?: number }) {
      if (options.done()) throw new Error("what the action should show is there before it");
      const { finish, fail, result } = ready();
      run = blank(options, finish, fail);
      run.prev = look(new Set());
      // What moves with nobody touching it (a spinner, a clock) is not the action.
      const mine = run;
      for (let i = 0; i < 12 && run === mine; i++) {
        await new Promise((next) => requestAnimationFrame(next));
        const before = run.prev;
        compare(run, 0);
        for (const [el, box] of run.prev) {
          const was = before.get(el);
          if (was && (was.x !== box.x || was.y !== box.y || was.w !== box.w || was.h !== box.h || was.text !== box.text)) run.noise.add(el);
        }
      }
      (window as any).__look.result = result;
    },
    /** Nothing on screen has changed for `ms`. */
    async rest(ms = 250, most = 6_000) {
      const start = performance.now();
      const calm = () => look(new Set(moving().filter((one) => one.endless).map((one) => one.target)));
      let held = calm();
      let since = start;
      while (performance.now() - since < ms && performance.now() - start < most) {
        await new Promise((next) => setTimeout(next, 50));
        const now = calm();
        const same = now.size === held.size && [...now].every(([el, box]) => { const was = held.get(el); return was && was.x === box.x && was.y === box.y && was.h === box.h && was.text === box.text; });
        if (!same) since = performance.now();
        held = now;
      }
    },
    drawn(selector: string) {
      return [...document.querySelectorAll(selector)].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && visible(el); });
    },
    cancel() { run = null; watch.disconnect(); },
  };

  // A page load is timed from the navigation: the page before it leaves what to wait for.
  const load = sessionStorage.getItem("__look-load");
  if (!load) return;
  sessionStorage.removeItem("__look-load");
  const { finish, fail, result } = ready();
  (window as any).__look.result = result;
  const begun = blank({ done: () => (window as any).__look.drawn(load) }, finish, fail);
  Object.assign(begun, { start: 0.001, input: "load", on: location.pathname, epoch: performance.timeOrigin });
  const go = () => {
    run = begun;
    frame();
  };
  if (document.body) go();
  else new MutationObserver((_, body) => { if (document.body) { body.disconnect(); go(); } }).observe(document, { childList: true, subtree: true });
}

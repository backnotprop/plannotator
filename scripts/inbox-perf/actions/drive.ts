// Node 24, started by run.ts: one browser per build, both open, each action done on one and then on the other. One JSON line per press.
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit, type Browser, type CDPSession, type Page, type Request } from "@playwright/test";
import { recorder, type Recorded } from "./recorder.ts";
import { ACTIONS, type Action } from "./table.ts";
import type { Threads } from "./world.ts";

export interface Asked { method: string; path: string; from: number; to: number; kb: number; status: number; again: boolean; same: boolean; dropped: boolean }
export interface Line { build: string; engine: string; size: string; slow: number; round: number; action: string; error?: string; seen?: Recorded; asked?: Asked[]; focus?: string }
/** `worker`: a thread of the agent ses_sweep_spare1 there. `far`: the linked computer's Inbox. */
export interface Build { label: string; origin: string; token: string; project: string; worker: string; far?: Build }
export interface Job { block?: number; builds: Build[]; threads: Threads; project: string; engine: "chromium" | "webkit"; size: "computer" | "phone"; slow: number; round: number; out: string; only?: string[]; trace?: string; delay?: { path: string; ms: number }; prove?: boolean; tries?: { name: string; code: string }[]; invalidations?: boolean }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class World {
  readonly threads: Threads;
  readonly phone: boolean;
  page!: Page;
  browser!: Browser;
  /** The thread the last `newThread` made. */
  made = "";
  private cdp?: CDPSession;
  private asked: { request: Request; at: number }[] = [];
  private bodies = new Map<string, string>();
  readonly label: string;
  readonly origin: string;
  private readonly job: Job;
  private openedAt = 0;

  constructor(build: Build, job: Job) {
    this.label = build.label;
    this.origin = build.origin;
    this.job = job;
    this.threads = job.threads;
    this.phone = job.size === "phone";
  }

  async start() {
    const { engine, slow, delay } = this.job;
    this.browser = await { chromium, webkit }[engine].launch();
    const context = await this.browser.newContext(this.phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1900, height: 1000 } });
    this.page = await context.newPage();
    await this.page.addInitScript(recorder);
    this.page.on("request", (request) => void this.asked.push({ request, at: Date.now() }));
    if (delay) await this.page.route((url) => new RegExp(delay.path).test(url.pathname), async (route) => { await sleep(delay.ms); await route.continue().catch(() => {}); });
    if (engine === "chromium") {
      this.cdp = await context.newCDPSession(this.page);
      if (slow > 1) await this.cdp.send("Emulation.setCPUThrottlingRate", { rate: slow });
    }
    await this.fresh();
  }

  is = (what: string) => this.page.evaluate<boolean>(`!!(${what})`);
  async wait(what: string, ms = 25_000) {
    const end = Date.now() + ms;
    while (!(await this.is(what))) {
      if (Date.now() > end) throw new Error(`getting ready: never came: ${what}`);
      await sleep(40);
    }
  }
  rest = (ms = 250, most = 6_000) => this.page.evaluate(`__look.rest(${ms}, ${most})`);

  async fresh() {
    if (!this.phone) await this.page.setViewportSize({ width: 1900, height: 1000 });
    await this.page.goto("about:blank");
    await this.page.goto(`${this.origin}/`);
    this.openedAt = Date.now();
    await this.wait(`__look.drawn(".ib-lbody [data-thread-id]")`, 60_000);
    await this.rest(800);
  }

  /** What a window still gets in its first seconds has come: the builds open one after another, and would each meet it at another action. */
  settled = () => sleep(this.openedAt + 10_000 - Date.now());

  /** Loads the page again, as a person does; the recorder starts with the document. */
  async reload(selector: string) {
    await this.page.evaluate(`(() => { __look.cancel(); sessionStorage.setItem("__look-load", ${JSON.stringify(selector)}); })()`);
    await this.page.reload({ waitUntil: "commit" });
  }

  async toList() {
    for (let i = 0; i < 8; i++) {
      const at = await this.page.evaluate<string>(`(() => {
        if (document.querySelector("dialog[open], [role=menu], [data-side].bg-popover, .ib-sb-sheet")) return "layer";
        if (/thread=|settings|board|project=|draft|artifact|pulls/.test(location.hash) || document.querySelector("section.ib-pane")) return "place";
        if (document.querySelector("[data-view-switch]")) return "view";
        if (document.querySelector(".ib-sb")?.dataset.state === "collapsed" && innerWidth > 800) return "sidebar";
        return "";
      })()`);
      if (!at) break;
      if (at === "layer") await this.page.keyboard.press("Escape");
      else if (at === "place") await this.page.evaluate(`void (location.hash = "")`);
      else if (at === "view") await this.tap("[data-view-switch-new]");
      else await this.page.keyboard.press("ControlOrMeta+b");
      await this.rest(250, 3_000);
    }
    if (!this.phone && this.page.viewportSize()!.width !== 1900) await this.page.setViewportSize({ width: 1900, height: 1000 });
    await this.wait(`!document.querySelector("section.ib-pane, dialog[open]") && __look.drawn(".ib-lbody [data-thread-id]")`, 8_000);
    await this.page.evaluate(`void document.activeElement?.blur?.(); document.querySelectorAll(".ib-listcol, .ib-listcol *, .ib-side, .ib-side *").forEach((el) => { if (el.scrollTop > 0) el.scrollTop = 0; })`);
    await this.rest();
  }

  async go(hash: string, selector: string) {
    await this.page.evaluate(`void (location.hash = ${JSON.stringify(hash)})`);
    await this.wait(`__look.drawn(${JSON.stringify(selector)})`);
    await this.rest();
  }
  openThread = (kind: keyof Threads) => this.go(`#thread=${this.threads[kind]}`, `section.ib-pane[data-thread-id="${this.threads[kind]}"] .ib-body`);

  /** Where a real press lands on `selector`, after a person's short look at it; refuses a covered or missing target. */
  private async aim(selector: string): Promise<{ x: number; y: number }> {
    const nth = /^\((.*)\):(\d+)$/.exec(selector);
    const find = `(${String((sel: string, n: number) => {
      const all = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getBoundingClientRect().width > 0 && e.checkVisibility());
      const el = n ? all[n - 1] : (all.find((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }) ?? all[0]);
      if (!el) throw new Error(`nothing to press: ${sel}`);
      const under = () => {
        const r = el.getBoundingClientRect();
        const y = r.y + Math.min(r.height / 2, 200);
        const tried = [Math.min(r.width / 2, 200), r.width / 4, r.width / 10].map((dx) => {
          const hit = document.elementFromPoint(r.x + dx, y);
          return { x: r.x + dx, y, hit, ok: !!hit && el.contains(hit) };
        });
        return tried.find((one) => one.ok) ?? tried[0]!;
      };
      if (!under().ok) el.scrollIntoView({ block: "center" });
      const { x, y, hit, ok } = under();
      if (!ok) throw new Error(`covered: ${sel} by ${hit?.className}`);
      return { x, y };
    })})(${JSON.stringify(nth ? nth[1] : selector)}, ${nth ? nth[2] : 0})`;
    // A long list may keep only the rows in view in the page: walk down to the one meant.
    if (/data-thread-id="/.test(selector)) for (let i = 0; i < 120 && !(await this.is(`document.querySelector(${JSON.stringify(selector)})`)); i++) {
      await this.page.evaluate(`(async () => { const el = [...document.querySelectorAll(".ib-lbody, .ib-listcol *")].find((e) => e.scrollHeight > e.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(e).overflowY)); el.scrollTop += el.clientHeight * 0.8; await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))); })()`);
    }
    await this.page.evaluate(find);
    await this.rest(150, 1_500);
    return this.page.evaluate<{ x: number; y: number }>(find);
  }
  private aimed: { selector: string; at: { x: number; y: number } } | null = null;
  /** Points at what the timed press will hit, before the recorder listens. */
  async point(action: Action) {
    let selector = "";
    const spy = new Proxy(this, { get: (target, name) => (name === "tap" || name === "rightClick" ? async (s: string) => { selector = s; } : name === "page" ? { keyboard: { press: async () => {}, type: async () => {} } } : name === "phone" ? target.phone : typeof (target as any)[name] === "function" ? async () => {} : (target as any)[name]) });
    await action.press(spy as World);
    if (!selector) return;
    const at = await this.aim(selector);
    if (!this.phone) await this.page.mouse.move(at.x, at.y);
    await sleep(250);
    this.aimed = { selector, at: await this.aim(selector) };
  }
  private async press(selector: string, button: "left" | "right") {
    const at = this.aimed?.selector === selector ? this.aimed.at : await this.aim(selector);
    this.aimed = null;
    if (this.phone) return this.page.touchscreen.tap(at.x, at.y);
    await this.page.mouse.move(at.x, at.y);
    // Sent together: waiting for the page to answer the press would add a frame between it and the release.
    await Promise.all([this.page.mouse.down({ button }), this.page.mouse.up({ button })]);
  }
  tap = (selector: string) => this.press(selector, "left");
  rightClick = (selector: string) => this.press(selector, "right");
  tapText = async (selector: string, words: string) => {
    await this.page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.textContent.trim().startsWith(${JSON.stringify(words)}))?.setAttribute("data-sweep", ${JSON.stringify(words)})`);
    await this.tap(`[data-sweep="${words}"]`);
  };
  size = (width: number, height: number) => this.page.setViewportSize({ width, height });
  over = async (selector: string) => {
    const box = (await this.page.locator(selector).first().boundingBox())!;
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  focus = (selector: string) => this.page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el.tabIndex < 0) el.tabIndex = -1; el.focus({ preventScroll: true }); })()`);

  /** A wheel turned `times` times at a steady 60 a second, like a trackpad. `wheeled` is true once the last turn has landed. */
  async wheel(by: number, times: number) {
    await this.page.evaluate("window.__wheeled = false");
    const start = performance.now();
    const sent: Promise<void>[] = [];
    for (let i = 0; i < times; i++) {
      sent.push(this.page.mouse.wheel(0, by));
      await sleep(Math.max(0, start + (i + 1) * 16.7 - performance.now()));
    }
    await Promise.all(sent);
    await this.page.evaluate("window.__wheeled = true");
  }
  async swipe(selector: string, by: number) {
    await this.page.evaluate("window.__wheeled = false");
    const box = (await this.page.locator(selector).first().boundingBox())!;
    const view = this.page.viewportSize()!;
    // The middle of the part on screen: a box taller than the phone has its own middle outside it, which Chromium refuses.
    const middle = (from: number, length: number, most: number) => Math.round((Math.max(0, from) + Math.min(most, from + length)) / 2);
    await this.cdp!.send("Input.synthesizeScrollGesture", { x: middle(box.x, box.width, view.width), y: middle(box.y, box.height, view.height), yDistance: by, speed: 3000, gestureSourceType: "touch", preventFling: true });
    await this.page.evaluate("window.__wheeled = true");
  }
  wheeled = () => "window.__wheeled === true";

  markThread = async () => void (await this.page.evaluate(`window.__was = document.querySelector("section.ib-pane").dataset.threadId`));
  otherThread = () => `(() => { const p = document.querySelector("section.ib-pane"); return p && p.dataset.threadId !== window.__was && __look.drawn("section.ib-pane .ib-body"); })()`;
  countOpen = async () => void (await this.page.evaluate("window.__open = document.querySelectorAll('section.ib-pane .ib-message[data-open]').length"));
  async expandAll() {
    if (await this.is(`document.querySelector("section.ib-pane .ib-message:not([data-open]), [data-middle-fold]")`)) await this.tap(this.phone ? "[data-middle-fold], [data-expand-all]" : "[data-expand-all]");
    await this.allOpen();
  }
  /** Expand all opens a few messages at a time, most of them out of view: it is done when the thread no longer grows. */
  async allOpen() {
    let was = -1;
    for (let same = 0, i = 0; same < 4; i++) {
      if (i > 360) throw new Error("getting ready: Expand all was not done in 3 minutes");
      await sleep(500);
      const now = await this.page.evaluate<number>(`document.querySelectorAll("section.ib-pane *").length`);
      same = now === was ? same + 1 : 0;
      was = now;
    }
    await this.rest(600, 12_000);
  }
  async write(open: (w: World) => Promise<void>, words: string) {
    await open(this);
    await this.page.locator(".ib-rbox textarea").first().fill(words);
    await this.rest(900);
  }
  /** The sent words stand in the thread as a message, not in the box. */
  sent = (words: string) => `[...document.querySelectorAll("section.ib-pane article[data-author=person]")].slice(-3).some((el) => el.textContent.includes(${JSON.stringify(words)}))`;
  async openFile(n: number) {
    await this.tap(`(section.ib-pane .ib-att-t):${n}`);
    await this.wait(`__look.drawn("[data-attachment-pane]")`);
    await this.rest(700);
  }
  async openSearch() {
    if (this.phone) await this.tap(".ib-lhead .ib-lhead-search, [data-open-search]");
    else await this.page.keyboard.press("ControlOrMeta+k");
    await this.wait(`__look.drawn("dialog[data-search-palette] input")`);
    await this.rest();
  }
  /** The search index is built: what a search costs once the Inbox has been searched before. */
  async indexReady() {
    for (let i = 0; i < 200; i++) {
      const answer = (await (await fetch(`${this.origin}/api/inbox/search?q=queue`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { indexing?: boolean };
      if (!answer.indexing) return;
      await sleep(100);
    }
    throw new Error("getting ready: the search index was not built in 20 s");
  }
  /** Search is open with all of "queue" but its last letter; `settled`: and its answer is there. */
  async typeAllButOne(settled = true) {
    await this.openSearch();
    await this.page.keyboard.type("queu", { delay: 60 });
    if (settled) await this.rest(400, 8_000);
    await this.page.evaluate(`window.__was = document.querySelector("dialog[data-search-palette]").innerText`);
  }
  arrive = () => this.say({ project_path: this.job.project, subject: "Queue is drained", body: "The queue is empty again.", agent_session: `ses_arrive_${this.job.round}` });
  async openMany(n: number) {
    const rows = await this.page.evaluate<string[]>(`[...document.querySelectorAll(".ib-lbody [data-thread-id]")].slice(12, ${12 + n}).map((el) => el.dataset.threadId)`);
    for (const id of rows) await this.go(`#thread=${id}`, `section.ib-pane[data-thread-id="${id}"]`);
  }
  async say(args: Record<string, unknown>, origin = this.origin): Promise<string> {
    const response = await fetch(`${origin}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { agent_host: "claude-code", ...args } } }) });
    const id = /msg_[0-9A-Z]{26}/.exec(await response.text())?.[0];
    if (!id) throw new Error("getting ready: the agent's message was not sent");
    return id;
  }
  async news(n: number) {
    for (let i = 0; i < n; i++) await this.say({ project_path: this.job.project, subject: `News ${i}`, body: `Part ${i} is in.\n\n- one\n- two`, agent_session: `ses_news_${this.job.round}_${i}` });
    await sleep(1_500);
  }
  async newThread() {
    this.made = await this.say({ project_path: this.job.project, subject: "Ready to look at", body: "It is in.\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::", agent_session: `ses_made_${Date.now()}` });
    await sleep(1_500);
  }

  listenRequests() {
    this.asked = [];
  }
  /** What the action asked the server for: when, how much, and whether the page had just that already. */
  async requests(epoch: number): Promise<Asked[]> {
    const out: Asked[] = [];
    const paths = new Set<string>();
    for (const { request } of this.asked) {
      const url = new URL(request.url());
      if (url.origin !== new URL(this.page.url()).origin || url.pathname.endsWith("/events")) continue;
      const response = await Promise.race([request.response().catch(() => null), sleep(3_000).then(() => null)]);
      const body = response ? await Promise.race([response.body().catch(() => null), sleep(3_000).then(() => null)]) : null;
      const timing = request.timing();
      const dropped = request.failure() !== null;
      // Chromium keeps no body this big for its tools: its size is still known.
      const size = body?.length || (dropped || !response ? 0 : await Promise.race([request.sizes().then((s) => s.responseBodySize, () => 0), sleep(3_000).then(() => 0)]));
      const path = url.pathname.replace(/^\/api\/inbox/, "");
      const id = `${request.method()} ${path}`;
      const hash = body ? createHash("sha1").update(body).digest("hex") : "";
      const held = `${id}?${[...url.searchParams].filter(([k]) => !/^(since|known|t|_)/.test(k)).join("&")}`;
      out.push({ method: request.method(), path, from: timing.startTime - epoch, to: timing.responseEnd >= 0 ? timing.startTime + timing.responseEnd - epoch : -1, kb: size / 1024, status: response?.status() ?? 0, again: paths.has(id), same: response?.status() === 304 || (hash !== "" && this.bodies.get(held) === hash), dropped });
      paths.add(id);
      if (hash) this.bodies.set(held, hash);
    }
    return out;
  }
}

export async function measure(w: World, action: Action, arrange?: string): Promise<{ seen: Recorded; asked: Asked[] }> {
  if (action.from === "fresh") await w.fresh();
  else {
    await w.settled();
    await w.toList();
  }
  if (action.from !== "fresh" && action.from !== "list") await w.openThread(action.from);
  await action.ready?.(w);
  await w.point(action);
  await w.rest(200, 2_000);
  await w.page.evaluate("window.__wheeled = false");
  if (arrange) await w.page.evaluate(arrange);
  const done = typeof action.done === "string" ? action.done : action.done(w);
  await w.page.evaluate(`__look.arm({ done: () => !!(${done}), every: ${action.every ?? 1} })`);
  w.listenRequests();
  await action.press(w);
  await w.page.evaluate("0");
  await sleep(50);
  const pressed = await Promise.race([w.page.evaluate<Recorded>("__look.result"), sleep(40_000).then(() => null)]);
  if (!pressed) throw new Error("the action did not happen: the page saw no input");
  return { seen: pressed, asked: await w.requests(pressed.epoch) };
}

async function main() {
  const job = JSON.parse(readFileSync(0, "utf8")) as Job;
  const worlds = job.builds.map((build) => new World(build, job));
  for (const w of worlds) await w.start();
  const actions = ACTIONS.filter((a) => (!a.on || a.on === job.size) && a.not !== job.engine && (!job.only || job.only.some((id) => a.id === id || a.group === id)));
  const shots = join(job.out, "failed");
  mkdirSync(shots, { recursive: true });
  let turn = job.round;
  // Each build as it is, then with each change put into its page just before the press.
  const runs = worlds.flatMap((w) => [{ w, label: w.label, put: "" }, ...(job.tries ?? []).map((t) => ({ w, label: `${w.label}+${t.name}`, put: t.code }))]);
  for (const listed of actions) {
    turn += 1;
    for (const { w, label, put } of turn % 2 ? runs : [...runs].reverse()) {
      const action = put ? { ...listed, ready: async (w: World) => { await listed.ready?.(w); await w.page.evaluate(put); await w.rest(400, 8_000); } } : listed;
      const line: Line = { build: label, engine: job.engine, size: job.size, slow: job.slow, round: job.round, action: action.id };
      try {
        if (job.trace) await w.browser.startTracing(w.page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "disabled-by-default-v8.cpu_profiler", "v8.execute", "blink.user_timing", "loading", "cc", "benchmark", ...(job.invalidations ? ["disabled-by-default-devtools.timeline.invalidationTracking"] : [])] });
        Object.assign(line, await measure(w, action));
        line.focus = await w.page.evaluate<string>(`(() => { const el = document.activeElement; return !el || el === document.body ? "nothing" : el.tagName.toLowerCase() + "." + String(el.className).split(" ")[0] + (el.closest(".ib-lbody") ? " in the list" : el.closest("section.ib-pane") ? " in the thread" : "") + " " + (el.closest("[data-thread-id]")?.dataset.threadId ?? ""); })()`);
      } catch (error) {
        line.error = String((error as Error).message).split("\n")[0];
        await w.page.screenshot({ path: join(shots, `${action.id}-${label}-${job.engine}-${job.size}.png`), timeout: 5_000 }).catch(() => {});
        await w.page.evaluate("__look.cancel()").catch(() => {});
        await w.fresh().catch(() => {});
      }
      if (put) await w.fresh().catch(() => {});
      if (job.trace) {
        const trace = await w.browser.stopTracing();
        if (!line.error) writeFileSync(join(job.trace, `${action.id}-${label}-${job.size}-${job.slow}x-${job.round}.json`), trace);
      }
      appendFileSync(join(job.out, "presses.jsonl"), `${JSON.stringify(line)}\n`);
      const s = line.seen;
      process.stderr.write(`${line.build} ${action.id}: ${line.error ? `FAILED ${line.error}` : `first ${Math.round(s!.firstMs)} content ${Math.round(s!.contentMs)} still ${Math.round(s!.stillMs)} gap ${Math.round(s!.longestGapMs)} asked ${line.asked!.length} look ${s!.lookMs.toFixed(1)}`}\n`);
    }
  }
  for (const w of worlds) await w.browser.close();
}

if (import.meta.main) await main();

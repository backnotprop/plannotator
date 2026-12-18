// Node 24. Driven by history.ts: opens, reopens and switches threads over a large history, one browser profile.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { launchRawChromium } from "../../tests/e2e/raw-cdp.ts";

const { size, origin, probes, unseenAfter, long, pictures, probeSessions, chat } = JSON.parse(readFileSync(0, "utf8")) as {
  size: string; origin: string; probes: string[]; unseenAfter: string[]; long: string; pictures: string; probeSessions: string[]; chat: string | null;
};
const phone = size === "phone";
// BENCH_FRAMES=1: pictures instead of timings' only purpose: a 1900-wide window, the sidebar closed, and a frame
// every 200 ms of a thread-link reopen and of a switch, printed as `FRAME <label> <ms> <base64 jpeg>`.
const framing = !!process.env.BENCH_FRAMES;
const page = await launchRawChromium(phone ? { width: 390, height: 844 } : framing ? { width: 1900, height: 1000 } : { width: 1440, height: 900 });
const cpu = Number(process.env.BENCH_CPU || 1);
if (cpu > 1) await page.call("Emulation.setCPUThrottlingRate", { rate: cpu });
// BENCH_NET="60,20": a slow network, the round trip in ms and the bandwidth in Mbit/s (a phone, Tailscale, a hosted Inbox).
const net = (process.env.BENCH_NET || "").split(",").map(Number);
if (net.length === 2 && net.every((n) => n > 0)) {
  const bytes = (net[1]! * 1_000_000) / 8;
  await page.call("Network.enable");
  await page.call("Network.emulateNetworkConditions", { offline: false, latency: net[0], downloadThroughput: bytes, uploadThroughput: bytes });
}
const samples: Record<string, number[]> = {};
const facts: Record<string, number> = {};

const rowOf = (id: string) => '.ib-lbody [data-thread-id="' + id + '"]';
const paneOf = (id: string) => 'section.ib-pane[data-thread-id="' + id + '"]';

/**
 * Installed before an action: each frame notes whether a thread pane is on screen with no message drawn (a blank
 * frame), when `selector` is first in view, then for 1 s after that how far the topmost drawn message moved (a jump),
 * the layout shifts, and the long tasks. Resolves with those numbers.
 */
function watchScript(selector: string, contains: string | null, paneSelector: string | null, fromOrigin = false) {
  return `(() => {
    const start = ${fromOrigin ? 0 : 'performance.now()'};
    const out = { ms: -1, blank: 0, frames: 0, jumpPx: 0, shift: 0, longMs: 0, lateChanges: 0, anchorLost: 0, readMs: 0, readKiB: 0, reads: [], dcl: 0 };
    try { performance.setResourceTimingBufferSize(10000); } catch {}
    const inView = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
    const shifts = new PerformanceObserver((l) => { for (const e of l.getEntries()) out.shift += e.value; });
    try { shifts.observe({ type: 'layout-shift', buffered: false }); } catch {}
    const longs = new PerformanceObserver((l) => { for (const e of l.getEntries()) out.longMs += e.duration; });
    try { longs.observe({ type: 'longtask', buffered: false }); } catch {}
    let anchor = null, top0 = 0, seenAt = 0, mo = null;
    window.__benchDone = new Promise((resolve, reject) => {
      const frame = () => {
        const now = performance.now();
        out.frames += 1;
        const panes = [...document.querySelectorAll('section.ib-pane')].filter(inView);
        if (panes.length && !panes.some((p) => [...p.querySelectorAll('.ib-body[data-message-id]')].some(inView))) out.blank += 1;
        if (out.ms < 0) {
          const hit = [...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => inView(el) && (${JSON.stringify(contains)} === null || el.textContent.includes(${JSON.stringify(contains)})));
          if (hit) {
            out.ms = now - start;
            seenAt = now;
            const pane = ${JSON.stringify(paneSelector)} && document.querySelector(${JSON.stringify(paneSelector)});
            if (pane) {
              anchor = [...pane.querySelectorAll('.ib-body[data-message-id]')].find(inView) ?? null;
              if (anchor) top0 = anchor.getBoundingClientRect().top;
              mo = new MutationObserver((records) => { out.lateChanges += records.length; });
              mo.observe(pane, { subtree: true, childList: true, characterData: true });
            }
          } else if (now - start > 30000) { reject(new Error('Not visible: ' + ${JSON.stringify(selector)})); return; }
        } else if (anchor) {
          const id = anchor.dataset.messageId;
          const same = anchor.isConnected ? anchor : document.querySelector('.ib-body[data-message-id="' + id + '"]');
          if (!same) out.anchorLost = 1;
          else out.jumpPx = Math.max(out.jumpPx, Math.abs(same.getBoundingClientRect().top - top0));
        }
        if (out.ms >= 0 && now - seenAt >= 1000) {
          shifts.disconnect(); longs.disconnect(); mo?.disconnect();
          // The Inbox reads (list, thread) that ended before the content was drawn: the time spent waiting on them.
          for (const e of performance.getEntriesByType('resource')) {
            if (e.startTime < start || !e.name.includes('/api/inbox/') || e.startTime > start + out.ms) continue;
            const path = new URL(e.name).pathname.replace('/api/inbox/', '').replace(/msg_[A-Z0-9]+/g, ':id');
            out.reads.push([path.slice(0, 28), Math.round(e.startTime - start), Math.round(e.responseStart - e.requestStart), Math.round(e.responseEnd - start), Math.round((e.decodedBodySize || 0) / 1024)]);
            if (!e.name.includes('/api/inbox/threads') || e.responseEnd > start + out.ms) continue;
            out.readMs = Math.max(out.readMs, Math.round(e.responseEnd - start));
            out.readKiB += Math.round((e.decodedBodySize || 0) / 1024);
          }
          out.ms = Math.round(out.ms); out.longMs = Math.round(out.longMs); out.jumpPx = Math.round(out.jumpPx); out.shift = Math.round(out.shift * 1000) / 1000;
          const nav = performance.getEntriesByType('navigation')[0];
          if (nav && start === 0) out.dcl = Math.round(nav.domContentLoadedEventEnd);
          resolve(out);
          return;
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  })()`;
}

type Watched = { reads?: unknown[]; dcl?: number; ms: number; blank: number; frames: number; jumpPx: number; shift: number; longMs: number; lateChanges: number; anchorLost: number; readMs: number; readKiB: number };

async function timed(key: string, selector: string, action: () => Promise<void>, opts: { contains?: string; pane?: string } = {}): Promise<Watched> {
  await page.evaluate(watchScript(selector, opts.contains ?? null, opts.pane ?? null));
  await action();
  const out = await page.evaluate<Watched>("window.__benchDone", 45_000);
  (samples[key] ??= []).push(out.ms);
  for (const k of ["blank", "jumpPx", "shift", "longMs", "lateChanges", "anchorLost", "readMs", "readKiB"] as const) (samples[key + "." + k] ??= []).push(out[k]);
  console.log(size, key, JSON.stringify(out));
  return out;
}

/** Timed from navigation itself: the watcher is put in the new document before its scripts run. */
async function timedLoad(key: string, url: string, selector: string, pane?: string): Promise<Watched> {
  const { identifier } = await page.call("Page.addScriptToEvaluateOnNewDocument", {
    // From the page's time origin (navigation start): what the person waits for.
    source: watchScript(selector, null, pane ?? null, true),
  });
  await page.goto(url);
  const out = await page.evaluate<Watched>("window.__benchDone", 45_000);
  await page.call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  (samples[key] ??= []).push(out.ms);
  for (const k of ["blank", "jumpPx", "shift", "longMs", "lateChanges", "readMs", "readKiB"] as const) (samples[key + "." + k] ??= []).push(out[k]);
  console.log(size, key, JSON.stringify(out));
  return out;
}

async function click(selector: string) {
  const at = await page.evaluate(`(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw Error("Missing: " + ${JSON.stringify(selector)});
    el.scrollIntoView({ block: 'center' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = el.getBoundingClientRect();
    const x = r.x + Math.min(r.width / 2, 200), y = r.y + r.height / 2;
    if (!el.contains(document.elementFromPoint(x, y))) throw Error("Covered: " + el.className + " by " + document.elementFromPoint(x, y)?.className);
    return { x, y };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await page.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
}

/** Arm the click target first (scrolled into view, untimed), then time the click itself. */
async function openRow(key: string, id: string) {
  await page.evaluate(`(async () => { const el = document.querySelector(${JSON.stringify(rowOf(id))}); el?.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 300)); })()`);
  return timed(key, paneOf(id) + " .ib-body[data-message-id]", () => click(rowOf(id)), { pane: paneOf(id) });
}

let said = 0;
async function agentSays(threadId: string, session: string): Promise<string> {
  const token = "Line " + ++said + " from the agent " + Date.now().toString(36);
  const response = await fetch(origin + "/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: said, method: "tools/call", params: { name: "send_message", arguments: {
      reply_to: threadId, body: token + ". The preview is rebuilt; I check the phone size next.", agent_session: session, agent_host: "pi",
    } } }),
  });
  const reply = await response.text();
  if (!response.ok || reply.includes('"isError":true')) throw new Error(reply.slice(0, 600));
  return token;
}

/** BENCH_PROFILE=1: a CPU profile around one action, its top functions by self and by total time (a non-minified build reads best). */
const profiling = !!process.env.BENCH_PROFILE;
async function profiled<T>(label: string, action: () => Promise<T>): Promise<T> {
  if (contexts) return contextsChanged(label, action);
  if (!profiling) return action();
  await page.call("Profiler.enable");
  await page.call("Profiler.setSamplingInterval", { interval: 200 });
  await page.call("Profiler.start");
  const result = await action();
  const { profile } = await page.call("Profiler.stop");
  type Node = { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] };
  const nodes = new Map<number, Node>(profile.nodes.map((n: Node) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of nodes.values()) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map<number, number>();
  profile.samples.forEach((id: number, i: number) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000));
  const name = (n: Node) => (n.callFrame.functionName || "(anon)") + " " + n.callFrame.url.split("/").pop() + ":" + n.callFrame.lineNumber;
  const selfBy = new Map<string, number>();
  const totalBy = new Map<string, number>();
  for (const [id, ms] of self) {
    const n = nodes.get(id)!;
    selfBy.set(name(n), (selfBy.get(name(n)) ?? 0) + ms);
    const seen = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const k = name(nodes.get(at)!);
      if (seen.has(k)) continue;
      seen.add(k);
      totalBy.set(k, (totalBy.get(k) ?? 0) + ms);
    }
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => Math.round(v) + "ms " + k);
  console.log("PROFILE", label, "self", JSON.stringify(top(selfBy, 30)));
  console.log("PROFILE", label, "total", JSON.stringify(top(totalBy, 60)));
  return result;
}

/**
 * BENCH_CONTEXTS=1: which React context values change in the commits of a profiled action. A changed value makes React
 * walk every fiber under its provider for consumers (propagateContextChanges), the whole list's rows under App's.
 * Read through the DevTools hook, put in the page before React loads; each changed provider is named by its context's
 * displayName or the component that renders it (a build with keepNames reads best).
 */
const contexts = !!process.env.BENCH_CONTEXTS;
const CONTEXT_HOOK = `(() => {
  const names = (f) => { const out = []; for (let at = f.return; at && out.length < 3; at = at.return) if (typeof at.type === 'function' && at.type.name) out.push(at.type.name); return out.join('<'); };
  // The value each provider had at the last commit, under both of its fibers: a fiber skipped in a commit keeps an
  // alternate from an older one, so comparing with the alternate would count changes that happened long before.
  const seen = new WeakMap();
  const walk = (root) => {
    const log = window.__ctxLog;
    const stack = [root];
    let fibers = 0;
    while (stack.length) {
      const f = stack.pop(); fibers++;
      if (f.tag === 10 && f.memoizedProps) {
        const value = f.memoizedProps.value;
        const had = seen.has(f) ? seen.get(f) : f.alternate && seen.has(f.alternate) ? seen.get(f.alternate) : value;
        seen.set(f, value);
        if (f.alternate) seen.set(f.alternate, value);
        if (log && had !== value) {
          const ctx = f.type && (f.type._context || f.type);
          // The value's shape tells apart the providers one component renders in a row (App's, under NativeDiagramProvider).
          const shape = value === null ? 'null' : typeof value !== 'object' ? typeof value : (value instanceof Map ? 'Map' : Object.keys(value).slice(0, 4).join(','));
          const key = (ctx && ctx.displayName ? ctx.displayName + ' in ' : '') + names(f) + ' {' + shape + '}';
          log[key] = (log[key] || 0) + 1;
        }
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    if (!log) return;
    log['(fibers)'] = Math.max(log['(fibers)'] || 0, fibers);
    log['(commits)'] = (log['(commits)'] || 0) + 1;
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject(r) { this.renderers.set(1, r); return 1; },
    onCommitFiberRoot(_id, root) { try { walk(root.current); } catch (e) { (window.__ctxLog || {})['(error) ' + e.message] = 1; } },
    onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onScheduleFiberRoot() {}, setStrictMode() {}, checkDCE() {} };
})()`;
async function contextsChanged<T>(label: string, action: () => Promise<T>): Promise<T> {
  if (!contexts) return action();
  await page.evaluate("window.__ctxLog = {}");
  const result = await action();
  await sleep(400);
  console.log("CONTEXTS", label, JSON.stringify(Object.entries(await page.evaluate<Record<string, number>>("window.__ctxLog || {}")).sort((a, b) => b[1] - a[1])));
  return result;
}

/** The frames of an action (BENCH_FRAMES): a screencast from its start, the first frame at or after every 200 ms. */
async function framed<T>(label: string, forMs: number, action: () => Promise<T>): Promise<T> {
  if (!framing) return action();
  const start = Date.now();
  const frames: { at: number; data: string }[] = [];
  const stop = page.listen((method, params) => {
    if (method !== "Page.screencastFrame") return;
    frames.push({ at: Math.round(params.metadata.timestamp * 1000 - start), data: params.data });
    void page.call("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
  });
  await page.call("Page.startScreencast", { format: "jpeg", quality: 55, everyNthFrame: 1 });
  const result = await action();
  const left = start + forMs - Date.now();
  if (left > 0) await sleep(left);
  await page.call("Page.stopScreencast").catch(() => {});
  stop();
  // A screencast sends a frame only when something changed: each mark shows the last frame before it.
  for (let at = 0, i = -1; at <= forMs; at += 200) {
    while (i + 1 < frames.length && frames[i + 1]!.at <= at) i++;
    if (i >= 0) console.log("FRAME", label, at, frames[i]!.data);
  }
  return result;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : -1; };

async function benchmark() {
  console.log((await page.call("Browser.getVersion")).product, "cpu x" + cpu, "net " + (process.env.BENCH_NET || "local"));
  await page.call("Performance.enable", { timeDomain: "timeTicks" }).catch(() => {});
  if (contexts) await page.call("Page.addScriptToEvaluateOnNewDocument", { source: CONTEXT_HOOK });
  const firstRow = ".ib-lbody [data-thread-id]";
  // 1. Open the Inbox (empty profile).
  await timedLoad("openMs", origin + "/", firstRow);
  await sleep(1500);
  if (framing) {
    // The sidebar closed, as the person looks at a window (kept for the reopens).
    for (const type of ["keyDown", "keyUp"]) await page.call("Input.dispatchKeyEvent", { type, key: "b", code: "KeyB", windowsVirtualKeyCode: 66, modifiers: 2 });
    await sleep(800);
  }
  // 2. Switch to threads never opened, then the long one and the one with pictures.
  for (const [k, id] of probes.entries()) { await (k === 1 ? profiled("switchUnseen", () => openRow("switchUnseenMs", id)) : k === 2 ? framed("switchUnseen", 1000, () => openRow("switchUnseenMs", id)) : openRow("switchUnseenMs", id)); await sleep(700); }
  await profiled("longUnseen", () => openRow("longUnseenMs", long)); await sleep(1200);
  await openRow("picturesUnseenMs", pictures); await sleep(1500);
  // 3. Back to threads seen a moment ago (this window holds them).
  for (const [k, id] of probes.slice(0, 4).entries()) { await (k === 1 ? profiled("switchSeen", () => openRow("switchSeenMs", id)) : openRow("switchSeenMs", id)); await sleep(700); }
  // 4. An agent's message, written to drawn, in the open thread.
  const open = probes[3]!;
  for (let i = 0; i < 5; i++) {
    let token = "";
    await timed("agentLineMs", paneOf(open) + " .ib-body[data-message-id]", async () => { token = await agentSays(open, probeSessions[3]!); }, { contains: "Line " + (said + 1) + " from the agent" });
    void token;
    await sleep(900);
  }
  // An agent writes in a seen thread while the window is away: after the reopen it is "seen earlier, changed since".
  await page.goto("about:blank");
  await agentSays(probes[5]!, probeSessions[5]!);
  // 5. Reopen: the same browser profile, the page closed and opened again.
  for (let i = 0; i < 3; i++) {
    await page.goto("about:blank");
    await sleep(400);
    // BENCH_FRAMES: the second reopen's frames (the list painting), instead of its profile.
    await (i === 1 ? (framing ? framed("reopen", 1600, () => timedLoad("reopenMs", origin + "/", firstRow)) : profiled("reopen", () => timedLoad("reopenMs", origin + "/", firstRow))) : timedLoad("reopenMs", origin + "/", firstRow));
    await sleep(1500);
  }
  // 6. Reopen at a thread link (the window as it was left), a seen one.
  for (const id of probes.slice(0, 3)) {
    await page.goto("about:blank");
    await sleep(400);
    const reopen = () => timedLoad("reopenThreadMs", origin + "/#thread=" + id, paneOf(id) + " .ib-body[data-message-id]", paneOf(id));
    await (id === probes[1] ? framed("reopenThread", 2600, reopen) : reopen());
    await sleep(1500);
  }
  await page.goto("about:blank");
  await timedLoad("reopenLongMs", origin + "/#thread=" + long, paneOf(long) + " .ib-body[data-message-id]", paneOf(long));
  await sleep(1500);
  // 7. After a reopen to the list: threads seen before it, and threads never seen.
  await page.goto("about:blank");
  await timedLoad("reopenMs", origin + "/", firstRow);
  await sleep(1500);
  for (const id of probes.slice(3, 5)) { await openRow("switchSeenEarlierMs", id); await sleep(700); }
  await openRow("switchChangedEarlierMs", probes[5]!); await sleep(700);
  await openRow("picturesSeenEarlierMs", pictures); await sleep(1500);
  for (const id of unseenAfter) { await openRow("switchUnseenAfterMs", id); await sleep(700); }
  const memory = await page.heapAfterGc();
  facts.heapMiB = Math.round(memory.jsHeapUsed / 1048576);
  facts.nodes = memory.nodes;
  facts.storageKiB = Math.round((await page.evaluate<number>("navigator.storage.estimate().then((e) => e.usage ?? 0)")) / 1024);
}

/**
 * BENCH_CHAT: cold opens of a caught-up coordinator chat from the sidebar (storage cleared each time), then 20 keys
 * typed in its reply box at once. `chatMs` ends when a chat message is in view. `chatGapMs` is the longest frame gap
 * from the press to 300 ms after that, `chatMissed` the frames missed in that time. `chatKeyMs` is each key's wait until
 * its letter is in the box, `chatKeyBackfillMs` the same for keys pressed while older rows were still unbuilt.
 * `chatInitialKiB`: decoded chat reads that ended before it was readable.
 */
const CHAT_WATCH = `(() => {
  const start = performance.now();
  const out = { ms: -1, gapMs: 0, missed: 0, typingGapMs: 0, initialKiB: 0, doneMs: -1 };
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
  let last = start;
  window.__chat = out;
  const frame = (now) => {
    const gap = now - last;
    last = now;
    if (out.ms < 0 || now - start <= out.ms + 300) {
      out.gapMs = Math.max(out.gapMs, gap);
      out.missed += Math.max(0, Math.round(gap / 16.7) - 1);
    } else out.typingGapMs = Math.max(out.typingGapMs, gap);
    if (out.ms < 0 && [...document.querySelectorAll('[data-co-chat] .ib-body[data-message-id]')].some(inView)) {
      out.ms = now - start;
      for (const e of performance.getEntriesByType('resource')) {
        if (e.startTime >= start && e.name.includes('/api/inbox/threads/${chat}') && e.responseEnd <= now) out.initialKiB += (e.decodedBodySize || 0) / 1024;
      }
    }
    if (out.ms >= 0 && out.doneMs < 0 && !document.querySelector('[data-co-chat] [data-message-article][inert]')) out.doneMs = now - start;
    if (!window.__chatStop) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})()`;

async function chatBenchmark() {
  console.log((await page.call("Browser.getVersion")).product, "cpu x" + cpu, "chat");
  const box = "[data-co-chat] .ib-rbox textarea";
  for (let i = 0; i < 4; i++) {
    await page.goto("about:blank");
    await page.call("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await page.goto(origin + "/");
    await page.evaluate(`new Promise((resolve, reject) => { const t = performance.now(); const f = () => document.querySelector('[data-coordinator-nav]') ? resolve() : performance.now() - t > 30000 ? reject(Error('No coordinator')) : requestAnimationFrame(f); f(); })`, 45_000);
    await sleep(2000);
    await page.evaluate(CHAT_WATCH);
    await click("[data-coordinator-nav]");
    await page.evaluate(`new Promise((resolve, reject) => { const t = performance.now(); const f = () => window.__chat.ms >= 0 && document.querySelector(${JSON.stringify(box)}) ? resolve() : performance.now() - t > 30000 ? reject(Error('Chat not readable')) : requestAnimationFrame(f); f(); })`, 45_000);
    await page.evaluate(`document.querySelector(${JSON.stringify(box)}).focus()`);
    let typed = "";
    for (const ch of "The preview is ready") {
      const start = performance.now();
      for (const type of ["keyDown", "keyUp"] as const) await page.call("Input.dispatchKeyEvent", type === "keyDown" ? { type, key: ch, text: ch, unmodifiedText: ch } : { type, key: ch });
      typed += ch;
      const unbuilt = await page.evaluate<number>(`new Promise((resolve) => { const f = () => document.querySelector(${JSON.stringify(box)}).value.endsWith(${JSON.stringify(typed)}) ? resolve(document.querySelectorAll('[data-co-chat] [data-message-article][inert]').length) : requestAnimationFrame(f); f(); })`);
      const ms = Math.round(performance.now() - start);
      (samples.chatKeyMs ??= []).push(ms);
      if (unbuilt) (samples.chatKeyBackfillMs ??= []).push(ms);
      await sleep(60);
    }
    await sleep(3000);
    const out = await page.evaluate<Record<string, number>>("window.__chatStop = true, window.__chat");
    for (const [k, v] of Object.entries(out)) (samples["chat" + k[0]!.toUpperCase() + k.slice(1)] ??= []).push(Math.round(v));
    console.log(size, "chat", JSON.stringify(out));
    // Leave no draft: unsent work would change how the next open reads the chat.
    await page.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2, commands: ["selectAll"] });
    await page.call("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    for (const type of ["keyDown", "keyUp"]) await page.call("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(2500);
  }
  const keys = samples.chatKeyMs ?? [];
  const sorted = [...keys].sort((a, b) => a - b);
  facts.chatKeyP95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? -1;
  facts.chatKeyMaxMs = sorted.at(-1) ?? -1;
  facts.chatKeyBackfillMaxMs = Math.max(-1, ...(samples.chatKeyBackfillMs ?? []));
  facts.chatKeysDuringBackfill = samples.chatKeyBackfillMs?.length ?? 0;
}

try {
  await (chat ? chatBenchmark() : benchmark());
  const summary: Record<string, number> = { ...facts };
  for (const [key, xs] of Object.entries(samples)) {
    if (key.includes(".")) { if (xs.some((x) => x > 0)) summary[key] = key.endsWith("blank") || key.endsWith("anchorLost") ? xs.reduce((a, b) => a + b, 0) : key.endsWith("readMs") || key.endsWith("readKiB") ? median(xs) : Math.max(...xs); }
    else summary[key] = median(xs);
  }
  console.log("SAMPLES", size, JSON.stringify(samples));
  console.log("RESULT", size, JSON.stringify(summary));
} catch (error) {
  console.error(await page.evaluate(`[location.hash, document.body.innerText.slice(0, 600)]`).catch(() => "page gone"));
  throw error;
} finally {
  await page.close();
}

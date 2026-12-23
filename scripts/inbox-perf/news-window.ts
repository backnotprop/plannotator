// Node 24, started by news.ts: one real window that counts what it hears, asks for and draws. One JSON command a line in, one answer a line out.
import { createInterface } from "node:readline";
import { launchRawChromium } from "../../tests/e2e/raw-cdp.ts";

const page = await launchRawChromium({ width: 1900, height: 1000 });
await page.call("Security.enable");
await page.call("Security.setIgnoreCertificateErrors", { ignore: true });
await page.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await page.call("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    Error.stackTraceLimit = 40;
    performance.setResourceTimingBufferSize(100000);
    const log = (window.__news = { frames: [], reqs: [], moves: [], commits: [], shifts: [], long: [], opens: 0 });
    const names = ${JSON.stringify(["hello", "record", "status", "reach", "deliveries", "drafts", "ask", "pins", "pulls-hidden", "priority", "artifact-pins", "tags", "show", "snoozes", "thread-pulls", "runs", "run-steps", "subagents", "ships", "coordinators", "rules", "super-counts", "rows", "sound", "sidebar", "show-archived", "agent-faces", "reactions", "capabilities", "tailscale", "machine", "machines", "cards", "outbox", "grid-seen", "spaces", "canvas", "canvas-job", "later"])};
    // What a request is owed to: the frame or timer whose task it left in, carried through timers and the microtasks after them.
    const later = window.setTimeout.bind(window);
    let cause = "load";
    let task = 0;
    const under = (why) => { cause = why; const mine = ++task; later(() => { if (task === mine) cause = "none"; }, 0); };
    for (const name of ["setTimeout", "setInterval"]) {
      const real = window[name].bind(window);
      window[name] = (fn, ms, ...args) => {
        const why = name === "setInterval" ? "every " + ms + " ms" : (ms >= 2000 ? cause.split(" +")[0] + " +" + ms + " ms" : cause);
        return real(typeof fn === "function" ? (...given) => { under(why); return fn(...given); } : fn, ms, ...args);
      };
    }
    const Source = window.EventSource;
    window.EventSource = new Proxy(Source, { construct(target, args) {
      const source = new target(...args);
      log.opens += 1;
      for (const name of names) source.addEventListener(name, (event) => {
        let kind = null;
        if (name === "record") try { kind = JSON.parse(event.data).kind ?? null; } catch {}
        under(name === "record" ? "record:" + kind : name);
        log.frames.push({ t: performance.now(), name, kind, size: event.data.length, data: name === "deliveries" ? event.data : undefined });
      });
      return source;
    } });
    const hash = (text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 ^ text.charCodeAt(i)) >>> 0; return h; };
    const last = new Map();
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input?.url ?? input, location.href);
      if (!url.pathname.startsWith("/api/inbox/")) return send(input, init);
      const method = (init?.method ?? input?.method ?? "GET").toUpperCase();
      const stack = (new Error().stack ?? "").split("\\n").slice(2).map((line) => /at (?:async )?(?:new )?([^ (]+)/.exec(line)?.[1] ?? "").filter((name) => name && !name.startsWith("http") && !/^(get|request|tracked|getWithin|fetch|Object\\.|Promise)/.test(name)).slice(0, 8).join("<");
      const one = { t: performance.now(), method, path: url.pathname, stack, cause, out: log.reqs.filter((r) => r.end === undefined && !r.failed).length };
      log.reqs.push(one);
      const key = method + url.pathname + url.search.replace(/since=[^&]*/, "");
      return send(input, init).then((response) => {
        one.head = performance.now();
        one.status = response.status;
        one.href = url.href;
        void response.clone().text().then((text) => {
          one.end = performance.now();
          one.size = text.length;
          const now = hash(text);
          one.same = last.get(key) === now;
          one.first = !last.has(key);
          last.set(key, now);
          if (url.pathname === "/api/inbox/threads") try {
            const model = JSON.parse(text);
            one.rows = model.delta ? model.delta.rows.length : -1;
            one.keys = Object.keys(model).filter((k) => !["delta", "cursor", "list_version", "serverSession"].includes(k)).join();
          } catch {}
        }, () => { one.failed = true; });
        return response;
      }, (error) => { one.failed = true; throw error; });
    };
    let queue = null;
    const draw = (records) => {
      if (!queue) { queue = { t: performance.now(), n: 0, where: {} }; log.moves.push(queue); setTimeout(() => (queue = null), 0); }
      for (const record of records) {
        const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const place = el?.closest?.(".ib-lbody, .ib-side, section.ib-pane, dialog, .ib-lhead")?.className?.split?.(" ")[0] ?? el?.tagName ?? "?";
        queue.n += 1;
        queue.where[place] = (queue.where[place] ?? 0) + 1;
      }
    };
    new MutationObserver(draw).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    const nameOf = (fiber) => { const type = fiber.type?.render ?? fiber.type?.type ?? fiber.type; return type?.displayName ?? type?.name ?? "?"; };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map(), supportsFiber: true, inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot(_, root) {
      const start = performance.now();
      const seen = {};
      let n = 0;
      const walk = (fiber, fresh) => {
        for (; fiber; fiber = fiber.sibling) {
          if ([0, 1, 11, 14, 15].includes(fiber.tag) && (fresh || fiber.flags & 1)) { n += 1; const name = nameOf(fiber); seen[name] = (seen[name] ?? 0) + 1; }
          const before = fiber.alternate;
          if (fiber.child && (!before || fiber.child !== before.child)) walk(fiber.child, fresh || !before);
        }
      };
      walk(root.current.child, !root.current.alternate?.child);
      log.commits.push({ t: start, n, seen, cost: performance.now() - start });
    } };
    new PerformanceObserver((list) => { for (const e of list.getEntries()) log.shifts.push({ t: e.startTime, value: e.value, input: e.hadRecentInput, of: e.sources.slice(0, 3).map((s) => (s.node?.nodeType === 1 ? s.node : s.node?.parentElement)?.className + " y" + Math.round(s.previousRect.y) + ">" + Math.round(s.currentRect.y)) }); }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((list) => { for (const e of list.getEntries()) log.long.push({ t: e.startTime, ms: e.duration }); }).observe({ type: "longtask", buffered: true });
  })()`,
});
const TAKE = `(() => {
  const log = window.__news, out = {};
  for (const [name, list] of Object.entries(log)) if (Array.isArray(list)) { out[name] = [...list]; list.length = 0; }
  const timing = new Map();
  for (const e of performance.getEntriesByType("resource")) timing.set(e.name, [...(timing.get(e.name) ?? []), e]);
  performance.clearResourceTimings();
  for (const r of out.reqs) {
    const e = timing.get(r.href)?.find((e) => e.startTime >= r.t - 1 && e.responseEnd <= (r.end ?? 0) + 1);
    if (e && r.end) Object.assign(r, { proto: e.nextHopProtocol, wait: e.requestStart - e.startTime, server: e.responseStart - e.requestStart, body: e.responseEnd - e.responseStart, main: r.head - Math.max(e.responseStart, r.t), wire: e.encodedBodySize });
    delete r.href;
  }
  return JSON.stringify({ ...out, now: performance.now(), opens: log.opens, nodes: document.getElementsByTagName("*").length });
})()`;

for await (const line of createInterface({ input: process.stdin })) {
  const ask = JSON.parse(line) as { op: string; url?: string; code?: string; ms?: number };
  let answer: unknown;
  try {
    if (ask.op === "goto") answer = await page.goto(ask.url!, 60_000).then(() => true);
    else if (ask.op === "wait") {
      answer = await page.waitFor(ask.code!, ask.ms ?? 30_000);
      if (!answer) throw new Error(`never came: ${ask.code} | ${await page.evaluate("document.body.innerText.slice(0, 400)")}`);
    } else if (ask.op === "eval") answer = (await page.evaluate(ask.code!)) ?? null;
    else if (ask.op === "take") answer = JSON.parse(await page.evaluate<string>(TAKE));
    else if (ask.op === "shot") answer = (await page.call<{ data: string }>("Page.captureScreenshot", { format: "png" })).data;
    else if (ask.op === "clear") answer = await page.call("Storage.clearDataForOrigin", { origin: ask.url, storageTypes: "all" });
    else if (ask.op === "close") break;
    console.log(JSON.stringify({ ok: answer }));
  } catch (error) {
    console.log(JSON.stringify({ error: String(error) }));
  }
}
await page.close();
process.exit(0);

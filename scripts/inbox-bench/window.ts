// Node 24. Keep the Network domain off so response bodies don't bias the heap.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { launchRawChromium } from "../../tests/e2e/raw-cdp.ts";

const { size, navigationOnly, origin, chat, probe, probeSession, sessions } = JSON.parse(readFileSync(0, "utf8"));
const phone = size === "phone";
const page = await launchRawChromium(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
const cpu = Number(process.env.BENCH_CPU || 1);
if (cpu > 1) await page.call("Emulation.setCPUThrottlingRate", { rate: cpu });
// BENCH_LAYOUT=all: an engine that lays out every list row, as one without content-visibility.
if (process.env.BENCH_LAYOUT === "all") {
  await page.call("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: ".ib-lbody .ib-rw, .ib-lbody .ib-mrow { content-visibility: visible !important; }" })))` });
}
const metrics: Record<string, number> = {};
const row = '.ib-lbody [data-thread-id="' + probe + '"]';
const pane = 'section.ib-pane[data-thread-id="' + probe + '"]';
const field = pane + " .ib-rbox textarea";
const nav = "[data-coordinator-nav]";
const worker = "[data-co-row] .ib-co-steps";

async function shown(selector: string, condition = "true", countRows = false) {
  // Stop on the frame after the requested content is in view, with one opportunity to paint.
  return page.evaluate<number>(`new Promise((resolve,reject) => {
    const start = performance.now();
    function check() {
      const visible = [...document.querySelectorAll(${JSON.stringify(selector)})].some(el => {
        const r = el.getBoundingClientRect();
        return r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth &&
          el.checkVisibility({opacityProperty:true, visibilityProperty:true}) && (${condition});
      });
      if (visible) {
        // Capture this frame. The worker list can mount before the next animation callback.
        const rows = ${countRows} ? document.querySelectorAll('[data-co-row]').length : 0;
        requestAnimationFrame(() => resolve(rows));
      } else if (performance.now() - start > 15000) reject(Error("Not visible: " + ${JSON.stringify(selector)}));
      else requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  })`);
}

async function click(selector: string) {
  const at = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!el.contains(document.elementFromPoint(x,y))) throw Error("Covered: " + el.className + " by " + document.elementFromPoint(x,y)?.className);
    return { x, y };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await page.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  }
}

async function measure(key: string, action: () => Promise<void>) {
  const start = performance.now();
  await action();
  metrics[key] = Math.round(performance.now() - start);
  console.log(size, key, metrics[key]);
}

async function tasks(name = "TaskDuration") {
  const { metrics } = await page.call("Performance.getMetrics");
  return metrics.find((m: { name: string }) => m.name === name).value * 1000;
}

// The browser's own work during an action: script, style and layout ms.
async function work(key: string, action: () => Promise<void>) {
  const names = ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration"];
  const before = await Promise.all(names.map((name) => tasks(name)));
  await action();
  const after = await Promise.all(names.map((name) => tasks(name)));
  ["Script", "Style", "Layout"].forEach((part, i) => metrics[key + part + "Ms"] = Math.round(after[i]! - before[i]!));
}

async function advance(id: string, session: string) {
  const response = await fetch(origin + "/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "steps", arguments: {
      thread_id: id, agent_session: session, agent_host: "pi",
      steps: [{ step: "Review layout", status: "done" }, { step: "Verify build", status: "doing" }],
    } } }),
  });
  const reply = await response.text();
  if (!response.ok || !reply.includes('"changed":true')) throw new Error(reply.slice(0, 600));
}

async function benchmark() {
  console.log((await page.call("Browser.getVersion")).product, "cpu x" + cpu);
  await measure("inboxMs", async () => {
    await page.goto(origin);
    await shown(row);
  });
  await sleep(600);
  await work("thread", () => measure("threadMs", async () => {
    await click(row);
    await shown(pane + " .ib-body[data-message-id]");
  }));
  const progress = pane + " [data-steps-button]";
  await shown(progress, 'el.textContent.includes("Review layout")');
  await sleep(500);
  await measure("stepMs", async () => {
    await advance(probe, probeSession);
    await shown(progress, 'el.textContent.includes("Verify build")');
  });
  await shown(pane + " [data-reply-button]");
  await click(pane + " [data-reply-button]");
  await shown(field);
  await sleep(300);
  await click(field);
  await sleep(400);
  let typed = "";
  const times = [];
  for (const text of "The preview is ready") {
    const start = performance.now();
    await page.call("Input.insertText", { text });
    typed += text;
    await shown(field, "el.value === " + JSON.stringify(typed));
    times.push(performance.now() - start);
    await sleep(60);
  }
  times.sort((a,b) => a-b);
  metrics.typeP50Ms = Math.round(times[9]!);
  metrics.typeP95Ms = Math.round(times[18]!);
  await sleep(1000);
  await work("back", () => measure("backMs", async () => {
    await page.evaluate("history.back()");
    await shown(row, '!location.hash.includes("thread=") && !document.querySelector(' + JSON.stringify(pane) + ')');
  }));
  await sleep(500);
  if (chat) await coordinator();
  else {
    if (await page.evaluate("!!document.querySelector('[data-coordinator-nav]')")) throw Error("Unexpected coordinator");
    metrics.ordinaryRows = await page.evaluate("document.querySelectorAll('.ib-lbody [data-thread-id]').length");
  }
  if (navigationOnly) return;
  await sleep(1000);
  const before = await page.heapAfterGc();
  metrics.heapMiB = Math.round(before.jsHeapUsed / 1048576);
  metrics.nodes = before.nodes;
  console.log("INTERACTIONS", size, JSON.stringify(metrics));
  const busy = await tasks();
  const start = performance.now();
  await sleep(60_000);
  metrics.idleElapsedMs = Math.round(performance.now() - start);
  metrics.idleBusyMs = Math.round(await tasks() - busy);
  metrics.idleHeapMiB = Math.round((await page.heapAfterGc()).jsHeapUsed / 1048576);
}

async function coordinator() {
  if (phone) {
    await click('[data-sidebar="trigger"]');
    await shown(nav);
    await sleep(400);
  }
  // From the click, in the page: the frame that first holds the chat message, a worker row and its count in view
  // (it paints them), and the list read with Grid's fields that fills the counts.
  await page.evaluate(`(() => {
    const t = window.__co = { start: performance.now() };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name.includes("/api/inbox/threads?") && e.name.includes("grid=1") && e.startTime > t.start) {
        t.gridReads = (t.gridReads ?? 0) + 1;
        if (t.grid !== undefined) continue;
        t.gridStart = e.startTime - t.start;
        t.grid = e.responseEnd - t.start;
      }
    }).observe({ type: "resource" });
    const inView = (el) => { const r = el.getBoundingClientRect(); return r.height && r.top < innerHeight && r.bottom > 0 && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); };
    (function look() {
      // The callback's own time: a frame's timestamp can precede the long task that delayed it.
      const now = performance.now();
      if (t.chat === undefined && [...document.querySelectorAll(${JSON.stringify('section[data-thread-id="' + chat + '"] .ib-body[data-message-id]')})].some(inView)) t.chat = now - t.start;
      if (t.row === undefined && [...document.querySelectorAll("[data-co-row]")].some((el) => el.getBoundingClientRect().height && inView(el))) t.row = now - t.start;
      if (t.count === undefined && [...document.querySelectorAll(${JSON.stringify(worker)})].some((el) => el.textContent === "0/2" && inView(el))) t.count = now - t.start;
      if (t.chat === undefined || t.row === undefined || t.count === undefined) requestAnimationFrame(look);
    })();
  })()`);
  const startCoordinator = performance.now();
  await measure("coordinatorMs", async () => {
    await click(nav);
    metrics.rowsAtChat = await shown('section[data-thread-id="' + chat + '"] .ib-body[data-message-id]',
      'el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))', true);
  });
  if (phone) {
    await shown("[data-co-phone-toggle]", 'el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))');
    await click("[data-co-phone-toggle]");
  }
  metrics.rowsAtWorker = await shown(worker, 'el.textContent === "0/2"', true);
  metrics.chatAndRowMs = Math.round(performance.now() - startCoordinator);
  const at = await page.evaluate<{ chat?: number; row?: number; count?: number; gridStart?: number; grid?: number; gridReads?: number }>("window.__co");
  metrics.chatFrameMs = Math.round(at.chat ?? -1);
  metrics.countFrameMs = Math.round(at.count ?? -1);
  metrics.firstRowMs = Math.round(at.row ?? -1);
  metrics.gridStartMs = Math.round(at.gridStart ?? -1);
  metrics.gridListMs = Math.round(at.grid ?? -1);
  metrics.gridReads = at.gridReads ?? 0;
  if (navigationOnly) return;
  await sleep(800);
  const id = await page.evaluate('document.querySelector("[data-co-row]").dataset.coRow');
  const target = '[data-co-row="' + id + '"] .ib-co-steps';
  await shown(target, 'el.textContent === "0/2"');
  try {
    await measure("panelStepMs", async () => {
      await advance(id, sessions[id]);
      await shown(target, 'el.textContent === "1/2"');
    });
  } catch (error) {
    if (!String(error).includes("Not visible:")) throw error;
    console.log("PANEL TIMEOUT", await page.evaluate(`document.querySelector(${JSON.stringify(target)})?.textContent`));
    metrics.panelTimeout = 1;
  }
}
try {
  await benchmark();
  console.log("RESULT", size, JSON.stringify(metrics));
} catch (error) {
  console.error(await page.evaluate(`[location.hash, document.body.innerText.slice(0,700), document.body.innerText.slice(-500),
    [...document.querySelectorAll('section.ib-pane, .ib-rbox, [data-co-row], [data-coordinator-nav], .ib-lbody [data-thread-id]')].slice(0,6).map(el=>el.outerHTML.slice(0,220))]`));
  throw error;
} finally {
  await page.close();
}
process.exit(0);

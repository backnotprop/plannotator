// Node 24, started by run.ts --holds: news arrives while a person reads, scrolls or types. How long is a key press or a frame held?
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { World, type Build, type Job } from "./drive.ts";
import { replyOpen } from "./table.ts";
import type { Kind } from "./world.ts";

interface Key { at: number; ms: number }
interface Gap { at: number; ms: number }
interface Task { at: number; ms: number; style: number; scripts: { what: string; ms: number; layout: number }[] }
interface Seen { keys: Key[]; gaps: Gap[]; moves: { at: number; dy: number }[]; tasks: Task[]; asked: { at: number; path: string; kb: number }[]; from: number; to: number }
export interface HoldLine { build: string; engine: string; size: string; slow: number; round: number; place: string; news: string; sent: { at: number; kind: string }[]; seen?: Seen; error?: string }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const EVERY = 2_000;

/** In the page. Times are the epoch's, so news sent from outside stands on the same clock. */
function watch() {
  const o = performance.timeOrigin;
  const seen: Seen = { keys: [], gaps: [], moves: [], tasks: [], asked: [], from: performance.now() + o, to: 0 };
  let on = true;
  let last = performance.now();
  let eye: { el: Element; top: number } | null = null;
  // A key's frame ends where its resize observers run, right before its paint (recorder.ts): a message sent from it can wait 80 ms in WebKit.
  const pressed: number[] = [];
  const mark = document.createElement("i");
  mark.style.cssText = "position:fixed;left:-20px;top:0;height:1px;width:1px";
  document.body.append(mark);
  const ended = new ResizeObserver(() => {
    const now = performance.now();
    for (const at of pressed.splice(0)) seen.keys.push({ at: at + o, ms: now - at });
  });
  ended.observe(mark);
  const key = (e: KeyboardEvent) => void pressed.push(e.timeStamp);
  addEventListener("keydown", key, { capture: true });
  // What is under the eyes: the element at the middle of the pane or list, followed until it leaves.
  const look = () => {
    const box = (document.querySelector("section.ib-pane .ib-body") ?? document.querySelector(".ib-lbody"))!.getBoundingClientRect();
    const el = document.elementFromPoint(box.x + box.width / 3, innerHeight / 2);
    return el ? { el, top: el.getBoundingClientRect().top } : null;
  };
  const frame = () => {
    if (!on) return;
    const now = performance.now();
    if (pressed.length) mark.style.width = mark.style.width === "1px" ? "2px" : "1px";
    seen.gaps.push({ at: last + o, ms: now - last });
    last = now;
    if ((window as unknown as { __still?: boolean }).__still) {
      if (eye?.el.isConnected) {
        const top = eye.el.getBoundingClientRect().top;
        if (Math.abs(top - eye.top) >= 1) { seen.moves.push({ at: now + o, dy: Math.round(top - eye.top) }); eye.top = top; }
      } else {
        if (eye) seen.moves.push({ at: now + o, dy: Number.NaN });
        eye = look();
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  performance.setResourceTimingBufferSize(20_000);
  performance.clearResourceTimings();
  let loaf: PerformanceObserver | undefined;
  if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
    loaf = new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { startTime: number; duration: number; styleAndLayoutStart: number; scripts: { invoker: string; sourceFunctionName: string; sourceURL: string; sourceCharPosition: number; duration: number; forcedStyleAndLayoutDuration: number }[] }[])
        seen.tasks.push({ at: e.startTime + o, ms: e.duration, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts: [...e.scripts].sort((a, b) => b.duration - a.duration).slice(0, 4).map((s) => ({ what: `${s.invoker} ${s.sourceFunctionName} ${s.sourceURL.split("/").pop()}:${s.sourceCharPosition}`, ms: s.duration, layout: s.forcedStyleAndLayoutDuration })) });
    });
    loaf.observe({ type: "long-animation-frame" });
  }
  (window as unknown as { __holds: () => Promise<Seen> }).__holds = async () => {
    const stop = performance.now() + o;
    await new Promise((done) => setTimeout(done, 300));
    on = false;
    ended.disconnect();
    mark.remove();
    // The script's own stop holds a frame: the run's frames end just before it.
    seen.gaps = seen.gaps.filter((gap) => gap.at + gap.ms <= stop - 100);
    removeEventListener("keydown", key, { capture: true });
    loaf?.disconnect();
    seen.to = performance.now() + o;
    seen.asked = (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).map((r) => ({ at: r.startTime + o, path: new URL(r.name).pathname.replace(/msg_\w+/, "<id>"), kb: r.transferSize / 1024 }));
    return seen;
  };
}

type Does = (w: World, until: number) => Promise<void>;
const read: Does = async (w, until) => { await w.page.evaluate("window.__still = true"); await sleep(until - Date.now()); await w.page.evaluate("window.__still = false"); };
const type: Does = async (w, until) => {
  for (let i = 0; Date.now() < until; i++) {
    const next = Date.now() + 120;
    await w.page.keyboard.press(i % 6 === 5 ? "Space" : "abcdefgh"[i % 8]!);
    await sleep(next - Date.now());
  }
};
const scroll = (selector: string): Does => async (w, until) => {
  await w.over(selector);
  for (let i = 0; Date.now() < until; i++) await (w.phone ? w.swipe(selector, i % 2 ? 1_500 : -1_500) : w.wheel(i % 2 ? -40 : 40, 90));
};
const toReply = async (w: World) => { await replyOpen(w); const box = w.page.locator(".ib-rbox textarea").first(); await box.fill(""); await box.focus(); };

const PLACES: { id: string; open?: Kind; ready?: (w: World) => Promise<void>; does: Does; not?: (w: World, engine: string) => boolean }[] = [
  { id: "read-list", does: read },
  { id: "scroll-list", does: scroll(".ib-lbody"), not: (w, engine) => w.phone && engine === "webkit" },
  { id: "read-heavy", open: "heavy", does: read },
  { id: "scroll-heavy", open: "heavy", does: scroll("section.ib-pane .ib-body"), not: (w, engine) => w.phone && engine === "webkit" },
  { id: "type-short", open: "short", ready: toReply, does: type },
  { id: "type-heavy", open: "heavy", ready: toReply, does: type },
];

/** Every two seconds one thing an agent does: a message in a thread in view, a turn that starts, a new thread, a turn that ends. */
async function news(w: World, to: Build, how: string, open: Kind | undefined, until: number, tag: string) {
  const sent: { at: number; kind: string }[] = [];
  let last = "";
  const worker = { project_path: to.project, agent_session: "ses_sweep_spare1" };
  await sleep(1_000);
  for (let i = 0; Date.now() < until - 1_000; i++) {
    const next = Date.now() + EVERY;
    const kind = how === "here" ? "message here" : ["message", "turn starts", "new thread", "turn ends"][i % 4]!;
    sent.push({ at: Date.now(), kind });
    if (kind === "message here") await w.say({ project_path: to.project, agent_session: `ses_sweep_${open}`, reply_to: w.threads[open!], body: `Part ${i} is in.\n\n- one\n- two` });
    else if (kind === "message") await w.say({ ...worker, reply_to: to.worker, body: `Part ${i} is in.\n\n- one\n- two` }, to.origin);
    else if (kind === "new thread") await w.say({ ...worker, subject: (last = `News ${tag} ${i}`), body: "The queue is empty again.", agent_session: `ses_${tag}_${i}` }, to.origin);
    else {
      const busy = kind === "turn starts";
      const answer = await fetch(`${to.origin}/api/inbox/bridge/event`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${to.token}` }, body: JSON.stringify({ session: worker.agent_session, host: "claude-code", type: "state", busy, ...(busy ? {} : { idle_since: Date.now() }) }) });
      if (!answer.ok) throw new Error(`a turn was not taken: ${answer.status}`);
    }
    await sleep(next - Date.now());
  }
  return { sent, last };
}

async function main() {
  const job = JSON.parse(readFileSync(0, "utf8")) as Job & { seconds: number };
  const worlds: { w: World; build: Build }[] = [];
  for (const build of job.builds) worlds.push({ w: new World(build, job), build });
  for (const { w } of worlds) await w.start();
  const kinds = job.builds[0]!.far ? ["quiet", "linked"] : ["quiet", "own", "here"];
  let turn = job.round;
  let n = 0;
  for (const place of PLACES.filter((p) => !job.only || job.only.includes(p.id))) for (const how of job.round % 2 ? [...kinds].reverse() : kinds) {
    if (how === "here" && !place.open) continue;
    turn += 1;
    for (const { w, build } of turn % 2 ? worlds : [...worlds].reverse()) {
      if (place.not?.(w, job.engine)) continue;
      const line: HoldLine = { build: w.label, engine: job.engine, size: job.size, slow: job.slow, round: job.round, place: place.id, news: how, sent: [] };
      const tag = `r${job.round}n${++n}`;
      try {
        await w.settled();
        await w.toList();
        if (place.open) await w.openThread(place.open);
        await place.ready?.(w);
        await w.rest(600, 6_000);
        await w.page.evaluate(`(${String(watch)})()`);
        if (job.block) await w.page.evaluate(`void setTimeout(() => setInterval(() => { const end = performance.now() + ${job.block}; while (performance.now() < end); }, 2000), 500)`);
        const until = Date.now() + job.seconds * 1_000;
        const [said] = await Promise.all([how === "quiet" ? { sent: [], last: "" } : news(w, how === "linked" ? build.far! : build, how, place.open, until, tag), place.does(w, until)]);
        line.sent = said.sent;
        line.seen = await w.page.evaluate<Seen>("window.__holds()");
        if (how !== "quiet" && !line.sent.length) throw new Error("no news was sent");
        if (place.does === type && line.seen.keys.length < job.seconds * 2) throw new Error(`only ${line.seen.keys.length} key presses reached the page`);
        if (said.last) {
          await w.toList();
          // A new thread waits behind "N new · Show": it is pressed until the row is there.
          await w.wait(`[...document.querySelectorAll(".ib-lbody [data-thread-id]")].some((el) => el.textContent.includes(${JSON.stringify(said.last)})) || void document.querySelector("[data-inbox-notice]")?.click()`, 10_000).catch(() => { throw new Error("the news never came into the list"); });
        }
      } catch (error) {
        line.error = String((error as Error).message).split("\n")[0];
        await w.fresh().catch(() => {});
      }
      if (job.block) await w.fresh();
      appendFileSync(join(job.out, "holds.jsonl"), `${JSON.stringify(line)}\n`);
      const s = line.seen;
      const worst = (xs: { ms: number }[]) => Math.round(Math.max(0, ...xs.map((x) => x.ms)));
      process.stderr.write(`${w.label} ${place.id} ${how}: ${line.error ? `FAILED ${line.error}` : `keys ${s!.keys.length} worst ${worst(s!.keys)}, frames ${s!.gaps.length} worst ${worst(s!.gaps)}, moves ${s!.moves.length}, asked ${s!.asked.length}, news ${line.sent.length}`}\n`);
    }
  }
  for (const { w } of worlds) await w.browser.close();
}

if (import.meta.main) await main();

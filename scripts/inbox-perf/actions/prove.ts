// Node 24, started by run.ts --prove: does the recorder see what is put in on purpose? A 50 ms delay, a 10 px shift, and a press that does nothing.
import { readFileSync } from "node:fs";
import { measure, World } from "./drive.ts";
import { ACTIONS } from "./table.ts";

const job = JSON.parse(readFileSync(0, "utf8"));
const w = new World(job.builds[0], job);
await w.start();
const TIMES = job.engine === "webkit" ? 24 : 14;
const quick = ACTIONS.find((a) => a.id === "filter-menu")!;
const thread = ACTIONS.find((a) => a.id === "open-short-again")!;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const BUSY = `addEventListener("click", () => { const end = performance.now() + 50; while (performance.now() < end); }, { capture: true, once: true })`;
const SHIFT = `addEventListener("pointerdown", () => { const look = () => { const body = document.querySelector("section.ib-pane .ib-body"); if (!body) return requestAnimationFrame(look); setTimeout(() => { const box = document.createElement("div"); box.className = "ib-put-in"; box.style.height = "10px"; body.before(box); }, 350); }; look(); }, { capture: true, once: true })`;
const DEAD = `for (const type of ["pointerdown", "mousedown", "click"]) addEventListener(type, (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, { capture: true, once: true })`;

const plain: number[] = [];
const late: number[] = [];
for (let i = 0; i < TIMES; i++) for (const slow of i % 2 ? [true, false] : [false, true]) (slow ? late : plain).push((await measure(w, quick, slow ? BUSY : undefined)).seen.contentMs);
const delay = median(late) - median(plain);

const with10 = async (arrange?: string) => {
  const { seen } = await measure(w, thread, arrange);
  return seen.jumps.some((j) => j.at > seen.contentMs && j.moved.some((m) => Math.abs(m.dy) === 10 && m.dx === 0) && (j.came.some((c) => c.name.includes("ib-put-in")) || j.moved.some((m) => m.name.includes("ib-"))));
};
let shifts = 0;
let without = 0;
for (let i = 0; i < 5; i++) {
  if (await with10(SHIFT)) shifts += 1;
  if (await with10()) without += 1;
}
let refused = "";
try {
  await measure(w, quick, DEAD);
} catch (error) {
  refused = (error as Error).message.split("\n")[0]!;
}
// A frame is 16.7 ms: a delay is seen to the frame.
const good = Math.abs(delay - 50) <= 17 && shifts === 5 && without === 0 && refused.includes("did not happen");
console.log(JSON.stringify({ engine: job.engine, delayPutIn: 50, delaySeen: Math.round(delay * 10) / 10, plain: plain.map(Math.round), late: late.map(Math.round), shiftSeen: `${shifts} of 5`, shiftSeenWithout: `${without} of 5`, deadPress: refused, good }));
await w.browser.close();
process.exit(good ? 0 : 1);

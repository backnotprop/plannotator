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
const busy = (ms: number) => `addEventListener("pointerdown", () => { const end = performance.now() + ${ms}; while (performance.now() < end); }, { capture: true, once: true })`;
const SHIFT = `addEventListener("pointerdown", () => { const look = () => { const body = document.querySelector("section.ib-pane .ib-body"); if (!body) return requestAnimationFrame(look); setTimeout(() => { const box = document.createElement("div"); box.className = "ib-put-in"; box.style.height = "10px"; body.before(box); }, 350); }; look(); }, { capture: true, once: true })`;
const DEAD = `for (const type of ["pointerdown", "mousedown", "click"]) addEventListener(type, (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, { capture: true, once: true })`;

// The first 50 ms hide a wait for the next frame, up to 16.7 ms, that is there without them; the second 50 hide nothing.
const seen: Record<number, number[]> = { 0: [], 50: [], 100: [] };
for (let i = 0; i < TIMES; i++) for (const ms of i % 2 ? [0, 50, 100] : [100, 50, 0]) seen[ms]!.push((await measure(w, quick, ms ? busy(ms) : undefined)).seen.contentMs);
const [none, fifty, hundred] = [0, 50, 100].map((ms) => median(seen[ms]!)) as [number, number, number];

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
const good = fifty - none > 25 && fifty - none < 67 && Math.abs(hundred - fifty - 50) <= 10 && shifts === 5 && without === 0 && refused.includes("did not happen");
console.log(JSON.stringify({ engine: job.engine, put50: Math.round(fifty - none), put50more: Math.round(hundred - fifty), presses: Object.values(seen).map((xs) => xs.map(Math.round)), shiftSeen: `${shifts} of 5`, shiftSeenWithout: `${without} of 5`, deadPress: refused, good }));
await w.browser.close();
process.exit(good ? 0 : 1);

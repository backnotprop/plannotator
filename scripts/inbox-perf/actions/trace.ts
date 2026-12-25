/**
 * Where the time of one traced press went (run.ts --trace): script, style, layout and paint on the page's main thread, who
 * made the browser work out style or layout in the middle of a script, and the functions that held it. Shares, not times:
 * tracing slows everything. Build with readable names (`esbuild.minifyIdentifiers: false`) to read the functions.
 *
 *   bun scripts/inbox-perf/actions/trace.ts <trace.json>...
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { gunzipSync } from "node:zlib";

type Event = { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; id?: string; args: any };
const ms = (us: number) => Math.round(us / 100) / 10;

export function explain(events: Event[], windowMs = 4_000): string {
  // Getting ready is in the trace too: the timed press is the last one, or the first turn of the wheel after it.
  const inputs = events.filter((e) => e.name === "EventDispatch" && /^(pointerdown|touchstart|keydown|wheel)$/.test(e.args?.data?.type)).sort((a, b) => a.ts - b.ts);
  const last = inputs.findLastIndex((e) => e.args.data.type !== "wheel");
  const touched = inputs[last]?.args.data.type === "touchstart" && inputs[last - 1]?.args.data.type === "pointerdown" ? last - 1 : last;
  const press = inputs[last + 1] ?? inputs[touched];
  if (!press) return "no input in this trace";
  const from = press.ts;
  const to = from + windowMs * 1_000;
  const main = events.filter((e) => e.pid === press.pid && e.tid === press.tid && e.ts >= from && e.ts < to);
  const sum = (name: string) => main.filter((e) => e.name === name && e.ph === "X").reduce((n, e) => n + (e.dur ?? 0), 0);
  const out = [`main thread, ms: busy ${ms(main.filter((e) => /RunTask$/.test(e.name)).reduce((n, e) => n + (e.dur ?? 0), 0))}, style ${ms(sum("UpdateLayoutTree"))}, layout ${ms(sum("Layout"))}, paint ${ms(sum("PrePaint") + sum("Paint") + sum("Layerize") + sum("Commit"))}, garbage ${ms(sum("MinorGC") + sum("MajorGC"))}`];

  const forced = new Map<string, { n: number; us: number; elements: number }>();
  for (const e of main) {
    if (e.name !== "UpdateLayoutTree" && e.name !== "Layout") continue;
    const stack = e.args?.beginData?.stackTrace as { functionName: string; url: string; lineNumber: number }[] | undefined;
    const who = stack?.length ? stack.slice(0, 4).map((f) => f.functionName || "(anonymous)").join(" < ") : "the frame itself";
    const key = `${e.name === "Layout" ? "layout" : "style"}: ${who}`;
    const held = forced.get(key) ?? { n: 0, us: 0, elements: 0 };
    held.n += 1;
    held.us += e.dur ?? 0;
    held.elements += e.args?.elementCount ?? e.args?.beginData?.dirtyObjects ?? 0;
    forced.set(key, held);
  }
  out.push("style and layout, by who asked (elements restyled, or boxes laid out):", ...[...forced].sort((a, b) => b[1].us - a[1].us).slice(0, 12).map(([who, f]) => `  ${ms(f.us)} ms, ${f.n} times, ${f.elements}: ${who}`));

  // The CPU profile's samples: a function's own time, and all the time it was on the stack.
  const nodes = new Map<string, { name: string; parent?: string }>();
  const own = new Map<string, number>();
  const under = new Map<string, number>();
  for (const id of new Set(events.filter((e) => e.name === "Profile" && e.pid === press.pid && e.tid === press.tid).map((e) => e.id))) {
    let at = events.find((e) => e.name === "Profile" && e.id === id && e.pid === press.pid)!.args.data.startTime as number;
    for (const chunk of events.filter((e) => e.name === "ProfileChunk" && e.id === id && e.pid === press.pid)) {
      const { cpuProfile, timeDeltas = [] } = chunk.args.data;
      for (const node of cpuProfile?.nodes ?? []) nodes.set(`${id}/${node.id}`, { name: node.callFrame.functionName || `(anonymous ${String(node.callFrame.url).split("/").pop()}:${node.callFrame.lineNumber}:${node.callFrame.columnNumber})`, parent: node.parent ? `${id}/${node.parent}` : undefined });
      (cpuProfile?.samples ?? []).forEach((sample: number, i: number) => {
        const delta = timeDeltas[i] ?? 0;
        at += delta;
        if (at < from || at > to) return;
        const seen = new Set<string>();
        let node = nodes.get(`${id}/${sample}`);
        if (!node || /^\((idle|root|program)\)$/.test(node.name)) return;
        own.set(node.name, (own.get(node.name) ?? 0) + delta);
        for (; node; node = node.parent ? nodes.get(node.parent) : undefined) if (!seen.has(node.name)) {
          seen.add(node.name);
          under.set(node.name, (under.get(node.name) ?? 0) + delta);
        }
      });
    }
  }
  const top = (map: Map<string, number>, n: number) => [...map].filter(([name]) => name !== "(root)").sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, us]) => `${name} ${ms(us)}`).join(", ");
  out.push(`own time: ${top(own, 18)}`, `with what it called: ${top(under, 45)}`);
  return out.join("\n");
}

if (import.meta.main) for (const file of process.argv.slice(2)) {
  const bytes = readFileSync(file);
  const parsed = JSON.parse((file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));
  console.log(`\n## ${basename(file)}\n${explain((parsed.traceEvents ?? parsed) as Event[])}`);
}

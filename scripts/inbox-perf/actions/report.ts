/**
 * presses.jsonl to tables: per action the median and worst of every press, then what jumped, what blanked and what was asked for.
 *
 *   bun scripts/inbox-perf/actions/report.ts <presses.jsonl>...
 */
import { readFileSync } from "node:fs";
import type { Line } from "./drive";
import type { Jump } from "./recorder";
import { ACTIONS } from "./table";

const at = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.round((s.length - 1) * q))]! : NaN;
};
const ms = (xs: number[]) => {
  const known = xs.filter((x) => !Number.isNaN(x));
  return known.length ? `${Math.round(at(known, 0.5))} / ${Math.round(at(known, 1))}` : "–";
};
/** A move the person did not ask for: after the content was there, over 1 px, with no animation running. */
export const jumped = (jump: Jump, content: number) => jump.at > content + 1 && !jump.running.length && (jump.moved.some((m) => Math.abs(m.dx) > 1 || Math.abs(m.dy) > 1) || jump.scrolled.some((s) => Math.abs(s.by) > 1));

export function report(text: string): string {
  const lines = text.trim().split("\n").map((line) => JSON.parse(line) as Line);
  const where = (l: Line) => `${l.engine}, ${l.size}${l.slow > 1 ? `, ${l.slow}x slower CPU` : ""}`;
  const builds = [...new Set(lines.map((l) => l.build))];
  const out: string[] = [];
  for (const place of [...new Set(lines.map(where))].sort()) {
    const here = lines.filter((l) => where(l) === place);
    out.push(`\n## ${place}\n`, `Median / worst, ms from the input. ${builds.join(" → ")}.`, "", `| Action | Presses | First change | Content there | Still | Longest pause | Pause after still | Frames dropped | Requests | KB | Jumps after content |`, "|---|---|---|---|---|---|---|---|---|---|---|");
    const jumps: string[] = [];
    const asked: string[] = [];
    for (const action of ACTIONS) {
      const runs = builds.map((b) => here.filter((l) => l.action === action.id && l.build === b));
      if (!runs.some((r) => r.length)) continue;
      const good = runs.map((r) => r.filter((l) => l.seen));
      const cell = (pick: (l: Line) => number) => good.map((r) => (r.length ? ms(r.map(pick)) : "–")).join(" → ");
      const count = (l: Line) => (action.group === "scroll" ? 0 : l.seen!.jumps.filter((j) => jumped(j, l.seen!.contentMs)).length);
      out.push(`| ${action.says}${action.motion ? ` (meant: ${action.motion})` : ""} | ${runs.map((r, i) => `${good[i]!.length}/${r.length}`).join(" → ")} | ${cell((l) => l.seen!.firstMs)} | ${cell((l) => l.seen!.contentMs)} | ${cell((l) => l.seen!.stillMs)} | ${cell((l) => l.seen!.longestGapMs)} | ${cell((l) => l.seen!.laterGapMs ?? NaN)} | ${cell((l) => l.seen!.dropped)} | ${cell((l) => l.asked!.length)} | ${cell((l) => l.asked!.reduce((n, a) => n + a.kb, 0))} | ${cell(count)} |`);
      runs.forEach((r, i) => {
        const failed = r.filter((l) => l.error);
        if (failed.length) jumps.push(`- **${action.says}, ${builds[i]}: ${failed.length} of ${r.length} did not happen.** ${failed[0]!.error}`);
        const kinds = new Map<string, { n: Set<number>; at: number[]; text: string }>();
        for (const l of good[i]!) {
          const add = (key: string, time: number, text = key) => {
            const held = kinds.get(key) ?? { n: new Set(), at: [], text };
            held.n.add(l.round);
            held.at.push(time);
            kinds.set(key, held);
          };
          if (action.group !== "scroll") for (const j of l.seen!.jumps) if (jumped(j, l.seen!.contentMs)) {
            const m = j.moved[0];
            const what = m ? `${m.name} moved ${m.dx}, ${m.dy} px${m.also ? ` with ${m.also} more` : ""}` : `${j.scrolled[0]!.name} scrolled ${j.scrolled[0]!.by} px by itself (its content grew ${j.scrolled[0]!.grown})`;
            const why = [...j.came.map((c) => `came ${c.name} ${c.h} px`), ...j.went.map((c) => `went ${c.name} ${c.h} px`), ...j.grew.filter((g) => g.dh || g.dw).slice(0, 2).map((g) => `${g.name} grew ${g.dw}, ${g.dh}`)].slice(0, 3).join("; ");
            add(m ? `${m.name}|${Math.sign(m.dy)}${Math.sign(m.dx)}` : j.scrolled[0]!.name, j.at, `${what}. In the same frame: ${why || "nothing else"}`);
          }
          for (const b of l.seen!.blanks) add(`${b.region} empty`, b.ms, `the ${b.region} stood empty`);
          for (const s of l.seen!.loading) if (s.ms > 0) add(`loading ${s.name}`, s.ms, `loading shown: ${s.name}`);
        }
        for (const k of kinds.values()) if (k.n.size > 1 || good[i]!.length < 3) jumps.push(`- ${action.says}, ${builds[i]}, ${k.n.size} of ${good[i]!.length}, at or for ${ms(k.at)} ms: ${k.text}`);
        const reads = new Map<string, { n: number; kb: number[]; to: number[]; again: number; same: number; dropped: number; before: number }>();
        for (const l of good[i]!) for (const a of l.asked!) {
          const path = `${a.method} ${a.path.replace(/(msg|att|prj|crd)_[0-9A-Z]{26}/g, "$1")}`;
          const held = reads.get(path) ?? { n: 0, kb: [], to: [], again: 0, same: 0, dropped: 0, before: 0 };
          held.n += 1;
          held.kb.push(a.kb);
          held.to.push(a.to);
          held.again += Number(a.again);
          held.same += Number(a.same);
          held.dropped += Number(a.dropped);
          held.before += Number(a.to > 0 && a.to <= l.seen!.contentMs);
          reads.set(path, held);
        }
        const n = good[i]!.length;
        if (reads.size) asked.push(`- ${action.says}, ${builds[i]}: ${[...reads].sort((a, b) => b[1].kb.reduce((x, y) => x + y, 0) - a[1].kb.reduce((x, y) => x + y, 0)).slice(0, 12).map(([path, r]) => `${path} ×${(r.n / n).toFixed(1)} (${Math.round(at(r.kb, 0.5))} KB, back at ${Math.round(at(r.to, 0.5))} ms${r.before ? `, ${r.before} of ${r.n} before the content` : ""}${r.again ? `, ${r.again} asked twice` : ""}${r.same ? `, ${r.same} unchanged` : ""}${r.dropped ? `, ${r.dropped} given up` : ""})`).join("; ")}`);
      });
    }
    out.push("", "### Moved, empty, loading or failed", "", ...(jumps.length ? jumps : ["Nothing."]), "", "### Asked for", "", ...asked);
  }
  return `${out.join("\n")}\n`;
}

if (import.meta.main) console.log(report(process.argv.slice(2).map((file) => readFileSync(file, "utf8").trim()).join("\n")));

// Summarize a .cpuprofile: top self time, top inclusive time, and the JS callers of file checks.
import { readFileSync } from "node:fs";

type Node = { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[]; hitCount?: number };
const p = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { nodes: Node[]; samples: number[]; timeDeltas: number[] };
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const name = (n: Node) => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.replace(/^.*\/w\//, "")}:${n.callFrame.lineNumber + 1}`;
const self = new Map<string, number>();
const incl = new Map<string, number>();
const statCallers = new Map<string, number>();
let total = 0;
let idle = 0;
p.samples.forEach((id, i) => {
  const dt = p.timeDeltas[i] ?? 0;
  total += dt;
  const n = byId.get(id)!;
  const k = name(n);
  if (/\(idle\)|\(program\)|\(garbage collector\)/.test(n.callFrame.functionName)) idle += n.callFrame.functionName === "(idle)" ? dt : 0;
  self.set(k, (self.get(k) ?? 0) + dt);
  const seen = new Set<string>();
  let cur: number | undefined = id;
  const chain: string[] = [];
  while (cur !== undefined) {
    const nn = byId.get(cur)!;
    const kk = name(nn);
    chain.push(kk);
    if (!seen.has(kk)) {
      seen.add(kk);
      incl.set(kk, (incl.get(kk) ?? 0) + dt);
    }
    cur = parent.get(cur);
  }
  if (/statSync|existsSync|realpathSync|lstatSync|accessSync|readdirSync|readFileSync|exists /.test(chain[0]!) || /statSync|existsSync|realpathSync|lstatSync/.test(chain.slice(0, 3).join(" "))) {
    const caller = chain.slice(0, 6).join("  <-  ");
    statCallers.set(caller, (statCallers.get(caller) ?? 0) + dt);
  }
});
const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(v / 1000).toFixed(0).padStart(7)} ms ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`).join("\n");
console.log(`profile total ${(total / 1e6).toFixed(1)} s, idle ${(idle / 1e6).toFixed(1)} s`);
console.log("--- self ---\n" + top(self, 30));
console.log("--- inclusive ---\n" + top(incl, 60));
console.log("--- file-check callers ---\n" + top(statCallers, 15));

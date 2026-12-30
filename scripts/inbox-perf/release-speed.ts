/**
 * Is this build's Inbox slower than the last release's? README.md, "Against the last release" (.github/workflows/inbox-speed.yml).
 * Runs loop.ts --window for both checkouts in turn on this machine and judges the ratio inside each pair.
 *
 *   bun scripts/inbox-perf/release-speed.ts --base <release checkout, installed, apps/inbox built> [--repo <checkout>] [--pairs 2] [--seconds 20]
 */
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Red from `ratio` times the release and at least `floor` more. How they were chosen: README.md. */
export const LIMITS = {
  refreshMs: { what: "Refresh pressed → rows drawn, ms", ratio: 1.5, floor: 50 },
  openLongMs: { what: "Long thread opened → drawn, ms", ratio: 1.4, floor: 50 },
  listP50: { what: "List read p50, ms", ratio: 1.25, floor: 10 },
  listP95: { what: "List read p95, ms", ratio: 1.5, floor: 30 },
  blockedPct: { what: "Server loop blocked, % of time", ratio: 1.25, floor: 3 },
  longest: { what: "Worst stall, ms", ratio: 1.4, floor: 50 },
  rssMb: { what: "Server memory, MB", ratio: 1.2, floor: 50 },
} as const;
export type Measured = Record<keyof typeof LIMITS, number>;
export type Pair = { base: Measured; now: Measured };
const KEYS = Object.keys(LIMITS) as (keyof typeof LIMITS)[];

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The measurements that got clearly slower: the median pair is past both limits, and at most one pair in five disagrees that it is slower. */
export function slower(pairs: Pair[]): (keyof typeof LIMITS)[] {
  if (!pairs.length) throw new Error("no pairs measured");
  return KEYS.filter((key) => {
    const { ratio, floor } = LIMITS[key];
    for (const { base, now } of pairs) if (!Number.isFinite(base[key]) || !Number.isFinite(now[key])) throw new Error(`${key} was not measured`);
    const past = median(pairs.map((p) => p.now[key] / Math.max(p.base[key], 0.1))) >= ratio && median(pairs.map((p) => p.now[key] - p.base[key])) >= floor;
    return past && pairs.filter((p) => p.now[key] <= p.base[key]).length <= Math.floor(pairs.length / 5);
  });
}

export function table(pairs: Pair[], red: string[]): string {
  const n = (x: number) => String(Math.round(x * 10) / 10);
  return ["| | Last release | This build | Ratio in each pair | Red from |", "|---|---:|---:|---|---:|", ...KEYS.map((key) => {
    const { what, ratio } = LIMITS[key];
    const ratios = pairs.map((p) => (p.now[key] / Math.max(p.base[key], 0.1)).toFixed(2)).join(", ");
    return `| ${red.includes(key) ? `**${what}: slower**` : what} | ${n(median(pairs.map((p) => p.base[key])))} | ${n(median(pairs.map((p) => p.now[key])))} | ${ratios} | ${ratio}× |`;
  })].join("\n");
}

async function main() {
  const flag = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  const base = resolve(flag("--base")!);
  const repo = resolve(flag("--repo") ?? join(import.meta.dir, "..", ".."));
  const count = Number(flag("--pairs") ?? 2);
  const seconds = flag("--seconds") ?? "20";
  for (const checkout of [base, repo]) if (!existsSync(join(checkout, "apps/inbox/dist/index.html"))) throw new Error(`${checkout}: build apps/inbox first`);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-release-speed-")));
  const run = async (args: string[]): Promise<string> => {
    const child = Bun.spawn([process.execPath, ...args], { stdout: "pipe", stderr: "inherit" });
    const out = await new Response(child.stdout).text();
    if ((await child.exited) !== 0) throw new Error(`failed: bun ${args.join(" ")}`);
    return out;
  };
  // This build's worlds, written by the release's own store: what a person who updates has.
  const seed = join(base, "scripts/inbox-perf/seed-now.ts");
  copyFileSync(join(import.meta.dir, "seed.ts"), seed);
  await run([seed, "--preset", "busy", "--launched", "0.4", "--out", join(scratch, "busy")]);
  await run([seed, "--preset", "medium", "--seed", "7", "--out", join(scratch, "far")]);
  const measure = async (label: string, checkout: string): Promise<Measured> => {
    const out = JSON.parse(await run([join(import.meta.dir, "loop.ts"), "--repo", checkout, "--root", join(scratch, "busy"), "--far", join(scratch, "far"), "--seconds", seconds, "--label", label, "--window"]));
    const { timers: _, stalls: __, ...line } = out;
    console.log(JSON.stringify(line));
    if (out.errors) throw new Error(`${label}: ${out.errors} requests failed under load, first: ${out.error}`);
    return out;
  };
  const pairs: Pair[] = [];
  const measurePairs = async (n: number) => {
    for (let i = 0; i < n; i++) {
      const baseFirst = pairs.length % 2 === 0;
      const first = baseFirst ? await measure("release", base) : await measure("now", repo);
      const second = baseFirst ? await measure("now", repo) : await measure("release", base);
      pairs.push(baseFirst ? { base: first, now: second } : { base: second, now: first });
    }
  };
  try {
    await measurePairs(count);
    // One pair that looks slower is enough to look again: the runner's speed can move inside the other and hide it.
    if (pairs.some((pair) => slower([pair]).length)) await measurePairs(3);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const red = slower(pairs);
  const summary = `${red.length ? `The Inbox is slower than the last release: ${red.map((key) => LIMITS[key].what).join("; ")}.` : "The Inbox is not slower than the last release."}\n\n${table(pairs, red)}\n`;
  console.log(summary);
  if (process.env.E2E_SPEED_SUMMARY) appendFileSync(process.env.E2E_SPEED_SUMMARY, summary);
  process.exit(red.length ? 1 : 0);
}

if (import.meta.main) await main();

/**
 * What a reviewer waits for in code review, timed in real Chrome, for two
 * builds of the CLI in turns on the same repositories:
 *
 *   bun scripts/review-perf/window.ts --base <binary> --next <binary> [--runs 7] [--size medium|large] [--out results.json]
 *
 * Every run starts a fresh `plannotator review` in its own scratch data dir,
 * opens the page and does what a person does: scroll, change what is shown,
 * hide whitespace. The builds alternate within a run, and the first alternates
 * between runs, so a slow minute hits both.
 */
import { existsSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { replayedChange, scratch, SIZES, startReview, type Size } from "./world";

type Sample = Record<string, number>;

const SEEN = {
  "plannotator-plan-look-choice-resolved": "true",
  "plannotator-edit-mode-announcement-seen": "3",
  "plannotator-announce-tui-herdr-seen": "1",
  "plannotator-announce-inbox-seen": "1",
  "plannotator-announce-ask-session-seen": "1",
  "plannotator-announce-agent-tool-seen": "1",
  "plannotator-guide-intro-seen": "2",
  "plannotator-guide-hint-acked": "true",
  "plannotator-review-dest-spotlight-seen": "1",
  "plannotator-auto-viewed-notice-seen": "1",
};

/** From the press to the first frame drawn with the new diff. */
async function pressToDiff(page: Page, press: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const state = window as unknown as { pressed: number; drawn?: number };
    addEventListener("click", () => { state.pressed = performance.now(); }, { capture: true, once: true });
    state.pressed = 0;
    state.drawn = undefined;
    const look = new MutationObserver(() => {
      const answered = performance.getEntriesByType("resource").some((entry) =>
        entry.name.includes("/api/diff/switch") && entry.startTime >= state.pressed && (entry as PerformanceResourceTiming).responseEnd > 0);
      if (!state.pressed || !answered) return;
      look.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => { state.drawn = performance.now() - state.pressed; }));
    });
    look.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  await press();
  const drawn = await page.waitForFunction(() => (window as unknown as { drawn?: number }).drawn);
  return (await drawn.jsonValue())!;
}

async function show(page: Page, name: string): Promise<number> {
  await page.getByLabel(/^Changes shown/).click();
  const option = page.getByRole("menuitem", { name });
  await option.waitFor();
  return pressToDiff(page, () => option.click());
}

async function review(browser: Browser, binary: string, cwd: string): Promise<Sample> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  // Chrome keeps 250 timings unless told otherwise, and a large diff reads more files than that.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const asked = new Set<string>();
  page.on("request", (request) => { if (request.url().includes("/api/file-content")) asked.add(request.url()); });
  const started = performance.now();
  const session = await startReview(binary, cwd);
  try {
    await context.addCookies(Object.entries(SEEN).map(([name, value]) => ({ name, value, url: session.url })));
    await page.goto(session.url, { waitUntil: "commit" });
    await page.waitForFunction(() =>
      [...document.querySelectorAll("diffs-container")].some((file) => file.shadowRoot?.querySelector("[data-line]")));
    const sample: Sample = { "open: command to diff on screen": performance.now() - started };

    await page.mouse.move(900, 500);
    for (let step = 0; step < 15; step++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(120);
    }
    await page.waitForFunction((asked) => performance.getEntriesByType("resource")
      .filter((entry) => entry.name.includes("/api/file-content")).length >= asked, asked.size);
    const reads = await page.evaluate(() => performance.getEntriesByType("resource")
      .filter((entry) => entry.name.includes("/api/file-content")).map((entry) => entry.duration).sort((a, b) => a - b));
    if (reads.length === 0) throw new Error("Scrolling asked for no file: the page changed, so this benchmark must too");
    sample["scroll: a file's full text arrives"] = reads[Math.floor(reads.length / 2)]!;

    sample["show uncommitted changes"] = await show(page, "Uncommitted changes");
    sample["show last commit"] = await show(page, "Last commit");
    sample["show all changes"] = await show(page, "All changes since");
    await page.getByLabel("Diff display options").click();
    sample["hide whitespace"] = await pressToDiff(page, () => page.getByRole("switch", { name: "Hide whitespace" }).click());
    return sample;
  } finally {
    await context.close();
    await session.stop();
  }
}

const flag = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};
const [basePath, nextPath] = [flag("base"), flag("next")];
const sizes = flag("size") ? [flag("size") as Size] : (Object.keys(SIZES) as Size[]);
const runs = Number(flag("runs") ?? 7);
if (!basePath || !nextPath || !Number.isInteger(runs) || runs < 1 || sizes.some((size) => !(size in SIZES))) {
  console.error("Usage: bun scripts/review-perf/window.ts --base <binary> --next <binary> [--runs 7] [--size medium|large] [--out results.json]");
  process.exit(2);
}
for (const binary of [basePath, nextPath]) {
  if (!existsSync(binary)) throw new Error(`No binary at ${binary}`);
}
const builds = { base: resolve(basePath), next: resolve(nextPath) };
const world = scratch("window");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const results: Record<string, unknown> = {};
  for (const size of sizes) {
    const cwd = replayedChange(world.dir, size);
    const samples = { base: [] as Sample[], next: [] as Sample[] };
    // One unmeasured pass each: the first launch of a new binary is checked by the OS.
    await review(browser, builds.base, cwd);
    await review(browser, builds.next, cwd);
    for (let run = 0; run < runs; run++) {
      for (const build of run % 2 ? (["next", "base"] as const) : (["base", "next"] as const)) {
        samples[build].push(await review(browser, builds[build], cwd));
      }
    }
    const spread = (list: Sample[], name: string) => {
      const sorted = list.map((sample) => sample[name]!).sort((a, b) => a - b);
      return { median: Math.round(sorted[sorted.length >> 1]!), min: Math.round(sorted[0]!), max: Math.round(sorted.at(-1)!) };
    };
    const rows = Object.keys(samples.base[0]!).map((name) => {
      const [base, next] = [spread(samples.base, name), spread(samples.next, name)];
      const text = (part: typeof base) => `${part.median} (${part.min}-${part.max})`;
      return { action: name, "base ms": text(base), "next ms": text(next), saved: `${Math.round((1 - next.median / base.median) * 100)}%`, apart: next.max < base.min };
    });
    console.log(`\n${size}, ${runs} runs each, median (min-max), load ${loadavg()[0]!.toFixed(1)}`);
    console.table(rows);
    results[size] = samples;
  }
  const out = flag("out");
  if (out) writeFileSync(out, JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  world.remove();
}

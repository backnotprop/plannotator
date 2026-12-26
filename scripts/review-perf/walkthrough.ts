/**
 * One whole review by a person, in real Chrome, on two builds at once:
 *
 *   bun scripts/review-perf/walkthrough.ts --base <build> --next <build> [--shots <folder>]
 *
 * Open, read to the end, expand hidden lines, comment, mark viewed, stage,
 * look at every kind of diff, hide whitespace, have a file edited meanwhile,
 * refresh, reload, send. After each step everything readable on the page must
 * be the same on both builds, and at the end so must Git's index and what the
 * agent receives. A build is a CLI binary, or a checkout whose Pi extension is
 * built.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { flag } from "./checkouts";
import { awkwardChange, scratch, SEEN, startReview } from "./world";

const builds = [flag("base"), flag("next")];
if (builds.some((build) => !build)) throw new Error("Needs --base <build> --next <build>");
const shots = flag("shots");
if (shots) mkdirSync(shots, { recursive: true });

/** Everything on the screen, with the diffs' own shadow roots, in reading order. How far beyond it lines are drawn ahead varies from run to run. */
const readable = (page: Page) => page.evaluate(() => {
  const out: string[] = [];
  const onScreen = (parent: Element | null) => {
    const box = parent?.getBoundingClientRect();
    return !box || (box.bottom > 0 && box.top < innerHeight);
  };
  const walk = (node: Node) => {
    if (node instanceof HTMLElement) {
      if (!node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return;
      if (node.tagName === "STYLE" || node.tagName === "SCRIPT") return;
      if (node.getAttribute("aria-label")) out.push(`[${node.getAttribute("aria-label")}]`);
      if (node.shadowRoot) node.shadowRoot.childNodes.forEach(walk);
    }
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim() && onScreen(node.parentElement)) out.push(node.textContent.trim());
    node.childNodes.forEach(walk);
  };
  walk(document.body);
  return out.join("\n");
});

/** The page once it stops changing. A lone "–" is a number still being worked out: the slower build shows it for longer. */
async function settled(page: Page): Promise<string> {
  let last = "";
  for (let same = 0, tries = 0; same < 4 && tries < 150; tries++) {
    const now = await readable(page);
    const waiting = tries < 60 && /^–$/m.test(now);
    same = now === last && !waiting ? same + 1 : 0;
    last = now;
    await page.waitForTimeout(200);
  }
  return last;
}

/** Without what differs between any two runs: the folder, the port, times, the reviewer's random name, comment ids and the hash of the folder. */
const everyRun = (text: string, cwd: string, url: string) => text
  .replaceAll(cwd, "<repo>")
  .replaceAll(new URL(url).host, "<host>")
  .replaceAll(/\b[a-z]+-[a-z]+-tater\b/g, "<reviewer>")
  .replaceAll(/\b(just now|now|\d+ ?(s|m|sec|min|second|minute)s?( ago)?)\b/g, "<time>")
  .replaceAll(/"(id|createdAt|updatedAt)":("[^"]*"|\d+)/g, '"$1":"<any>"')
  .replaceAll(/\blocal-[0-9a-f]{16}\b/g, "<folder>");

interface Walk { steps: Map<string, string>; feedback: string; problems: string[] }

async function walk(browser: Browser, build: string, cwd: string, name: string): Promise<Walk> {
  const session = await startReview(resolve(build), cwd);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await context.addCookies(Object.entries(SEEN).map(([key, value]) => ({ name: key, value, url: session.url })));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("response", (response) => { if (response.status() >= 400) problems.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  const steps = new Map<string, string>();
  const record = async (step: string) => {
    const text = everyRun(await settled(page), cwd, session.url);
    steps.set(step, text);
    if (shots) await page.screenshot({ path: join(shots, `${String(steps.size).padStart(2, "0")}-${step.replaceAll(/\W+/g, "-")}-${name}.png`) });
  };
  const show = async (view: string) => {
    await page.getByLabel(/^Changes shown/).click();
    const answered = page.waitForResponse((response) => response.url().includes("/api/diff/switch"));
    await page.getByRole("menuitem", { name: new RegExp(`^${view}`) }).click();
    await answered;
  };
  const readToTheEnd = async (step: string) => {
    await page.mouse.move(900, 500);
    const seen: string[] = [];
    for (let screen = 0; screen < 12; screen++) {
      seen.push(await settled(page));
      await page.mouse.wheel(0, 700);
    }
    steps.set(step, everyRun([...new Set(seen.join("\n").split("\n"))].join("\n"), cwd, session.url));
    await page.mouse.wheel(0, -20_000);
  };
  try {
    await page.goto(session.url);
    await page.locator("diffs-container [data-line]").first().waitFor();
    await record("opened");
    await readToTheEnd("read to the end");

    const expand = page.locator("diffs-container [data-expand-button]").first();
    await expand.click();
    await record("expanded hidden lines");

    const line = page.locator("diffs-container [data-line]").filter({ hasText: "line thirty" }).first();
    await line.hover();
    await page.locator("[data-gutter-utility-slot] [data-utility-button]").first().click();
    await page.locator("textarea:focus").waitFor();
    await page.keyboard.type("Why thirty and not 30?");
    await record("typed a comment");
    await page.keyboard.press("Meta+Enter");
    await record("saved the comment");

    // Reading to the end marked the files viewed.
    await page.getByTitle(/^Mark as not viewed/).first().click();
    await record("marked a file not viewed");
    await page.getByTitle(/^Mark as viewed/).first().click();
    await record("marked it viewed again");
    await page.locator('[data-item-path="src/edited.ts"]').first().click();
    await record("opened a file from the tree");
    const staged = page.waitForResponse((response) => response.url().includes("/api/git-add"));
    await page.getByLabel("Stage this file", { exact: true }).first().click();
    await staged;
    await page.getByText("Diff out of date").first().waitFor(); // staging counts as a change
    await record("staged a file");
    steps.set("git status after staging", spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).stdout);

    for (const view of ["Uncommitted changes", "Staged changes", "Unstaged changes", "Last commit", "Committed changes", "All changes since"]) {
      await show(view);
      await record(view);
    }
    for (const step of ["whitespace hidden", "whitespace shown"]) {
      await page.getByLabel("Diff display options").click();
      const answered = page.waitForResponse((response) => response.url().includes("/api/diff/switch"));
      await page.getByRole("switch", { name: "Hide whitespace" }).click();
      await answered;
      await page.keyboard.press("Escape");
      await record(step);
    }

    await page.waitForTimeout(6_000);
    steps.set("no notice without a change", String(await page.getByText("Diff out of date").count()));
    appendFileSync(join(cwd, "src/edited.ts"), "// the agent added this\n");
    await page.getByText("Diff out of date").first().waitFor();
    await record("out of date");
    await page.getByRole("button", { name: "Refresh" }).first().click();
    await page.getByText("Diff out of date").first().waitFor({ state: "detached" });
    await record("refreshed");

    await page.reload();
    await page.locator("diffs-container [data-line]").first().waitFor();
    await record("reloaded");
    await page.getByRole("button", { name: "Restore" }).click();
    await record("draft restored");
    await page.getByRole("button", { name: /Send Feedback/ }).first().click();
    await page.waitForTimeout(500);
    await record("sent");
    const feedback = await Promise.race([session.decision, Bun.sleep(15_000).then(() => "NOTHING RECEIVED")]);
    if (!feedback.includes("Why thirty and not 30?")) problems.push("the comment did not reach the agent");
    return { steps, feedback: everyRun(feedback, cwd, session.url), problems };
  } catch (error) {
    if (shots) await page.screenshot({ path: join(shots, `failed-${name}.png`) });
    throw new Error(`${name}, after "${[...steps.keys()].at(-1)}": ${(error as Error).message}`);
  } finally {
    await context.close();
    await session.stop();
  }
}

const world = scratch("walkthrough");
const browser = await chromium.launch({ channel: "chrome" });
let different = 0;
try {
  const [base, next] = await Promise.all(builds.map((build, index) => {
    const dir = join(world.dir, String(index));
    mkdirSync(dir);
    return walk(browser, build!, awkwardChange(dir), index ? "next" : "base");
  })) as [Walk, Walk];
  const compare = (step: string, left: string, right: string) => {
    if (left === right) { console.log(`same       ${step} (${left.split("\n").length} lines)`); return; }
    different++;
    console.log(`DIFFERENT  ${step}`);
    const [a, b] = [left.split("\n"), right.split("\n")];
    for (const gone of a.filter((text) => !b.includes(text)).slice(0, 8)) console.log(`   - ${gone.slice(0, 200)}`);
    for (const added of b.filter((text) => !a.includes(text)).slice(0, 8)) console.log(`   + ${added.slice(0, 200)}`);
  };
  for (const step of new Set([...base.steps.keys(), ...next.steps.keys()])) compare(step, base.steps.get(step) ?? "", next.steps.get(step) ?? "");
  compare("what the agent receives", base.feedback, next.feedback);
  compare("failed requests and page errors", base.problems.sort().join("\n"), next.problems.sort().join("\n"));
  console.log(`\nThe agent received:\n${next.feedback.slice(0, 600)}\nProblems on next: ${next.problems.join("; ") || "none"}`);
} finally {
  await browser.close();
  world.remove();
}
console.log(`${different} different`);
process.exit(different ? 1 : 0);

// Node 24, started by loop.ts --window: one real window on the busy Inbox. Prints one JSON line of medians, in ms.
// The release before this one is driven by the same selectors: when one changes, keep the old one beside it here.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { launchRawChromium } from "../../tests/e2e/raw-cdp.ts";

const REFRESHES = 5;
const OPENS = 4;
const { origin, long, session, host, project } = JSON.parse(readFileSync(0, "utf8")) as Record<"origin" | "long" | "session" | "host" | "project", string>;
const page = await launchRawChromium({ width: 1900, height: 1000 });
const nav = ".ib-side [data-inbox-nav]";
const row = (id: string) => `.ib-lbody [data-thread-id="${id}"]`;

/** Clicks `target` and gives the time from the press to the frame after `selector` is in view. */
async function press(target: string, selector: string): Promise<number> {
  const at = await page.evaluate<{ x: number; y: number }>(`(async () => {
    const el = document.querySelector(${JSON.stringify(target)});
    if (!el) throw Error("Missing: " + ${JSON.stringify(target)});
    el.scrollIntoView({ block: "nearest" });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    if (document.querySelector(${JSON.stringify(selector)})) throw Error("There before the press: " + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    const x = r.x + Math.min(r.width / 2, 200), y = r.y + r.height / 2;
    if (!el.contains(document.elementFromPoint(x, y))) throw Error("Covered: " + document.elementFromPoint(x, y)?.className);
    window.__press = new Promise((done, fail) => addEventListener("pointerdown", () => {
      const start = performance.now();
      const look = () => {
        const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
        if (r && r.height > 0 && r.bottom > 0 && r.top < innerHeight) requestAnimationFrame(() => done(performance.now() - start));
        else if (performance.now() - start > 20000) fail(Error("Not drawn: " + ${JSON.stringify(selector)}));
        else requestAnimationFrame(look);
      };
      look();
    }, { capture: true, once: true }));
    return { x, y };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await page.call("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  return page.evaluate<number>("window.__press");
}

/** The list draws the rows near the view: this scrolls down, as a person would, until `selector` is one of them. */
async function scrollTo(selector: string) {
  await page.evaluate(`(async () => {
    const list = document.querySelector(".ib-lbody");
    for (let i = 0; i < 40 && !document.querySelector(${JSON.stringify(selector)}); i++) {
      list.scrollTop += innerHeight / 2;
      await new Promise((done) => setTimeout(done, 100));
    }
  })()`);
}

async function openInbox() {
  await page.goto("about:blank");
  await page.call("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
  await page.goto(`${origin}/`);
  if (!(await page.waitFor(`document.querySelector(".ib-lbody [data-thread-id]")`, 30_000))) throw new Error("The list was not drawn");
  await sleep(1_500);
}

/** An agent's new thread: the window holds it back until Refresh. It asks, so its row comes in at the top. */
async function newThread(n: number): Promise<string> {
  const response = await fetch(`${origin}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "send_message", arguments: { subject: `Pass ${n}`, project_path: project, body: "The retry queue drains.\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::", agent_session: session, agent_host: host } } }),
  });
  const id = /msg_[0-9A-Z]{26}/.exec(await response.text())?.[0];
  if (!id) throw new Error("The new thread was not sent");
  return id;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round((s[(s.length - 1) >> 1]! + s[s.length >> 1]!) * 5) / 10;
};
try {
  const refresh: number[] = [];
  const open: number[] = [];
  await openInbox();
  for (let n = 0; refresh.length < REFRESHES; n++) {
    if (n === REFRESHES * 3) throw new Error("New threads kept coming in without a press");
    const id = await newThread(n);
    await sleep(1_200);
    // The read behind the press before may still land and bring it in.
    if (!(await page.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(row(id))})`))) refresh.push(await press(nav, row(id)));
    await sleep(1_000);
  }
  for (let n = 0; n < OPENS; n++) {
    if (n > 0) await openInbox();
    await scrollTo(row(long));
    open.push(await press(row(long), `section.ib-pane[data-thread-id="${long}"] .ib-body[data-message-id]`));
  }
  process.stderr.write(`window: refresh ${refresh.map(Math.round)} open ${open.map(Math.round)}\n`);
  console.log(JSON.stringify({ refreshMs: median(refresh), openLongMs: median(open) }));
} catch (error) {
  process.stderr.write(`${await page.evaluate(`location.hash + " " + document.body.innerText.slice(0, 600)`).catch(() => "page gone")}\n`);
  throw error;
} finally {
  await page.close();
}

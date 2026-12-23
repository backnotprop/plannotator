// Node 24, started by loop.ts --updates: one real window on the list while agents write alone, in bursts and steadily.
// Prints one JSON line: `wait`, a record heard → the next list read starts; `ms`, the window's own record-refresh (last record heard → drawn), and its list reads.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { launchRawChromium } from "../../tests/e2e/raw-cdp.ts";

type Session = { session: string; host: string };
const { origin, threads, sessions } = JSON.parse(readFileSync(0, "utf8")) as { origin: string; threads: string[]; sessions: Session[] };
const page = await launchRawChromium({ width: 1900, height: 1000 });

await page.call("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const seen = (window.__seen = { records: [], reads: [], drawn: [] });
    const measure = performance.measure.bind(performance);
    performance.measure = (name, options) => {
      if (name === "pn:record-refresh") seen.drawn.push([options.start, options.end]);
      return measure(name, options);
    };
    // The leading window passes each frame on as it handles it: heard at the source, never late behind a busy page.
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (data) {
      if (data?.type === "frame" && data.frame?.name === "record") seen.records.push(performance.now());
      return post.call(this, data);
    };
    // Heard as it starts: a slow answer is no unread record.
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (new URL(input?.url ?? input, location.href).pathname === "/api/inbox/threads") seen.reads.push(performance.now());
      return send(input, init);
    };
  })()`,
});

let id = 0;
async function write(n: number, body: string): Promise<void> {
  const by = sessions[n % sessions.length]!;
  const response = await fetch(`${origin}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "send_message", arguments: { reply_to: threads[n % threads.length], body, agent_session: by.session, agent_host: by.host } } }),
  });
  const text = await response.text();
  if (!text.includes('"message_id"') || text.includes('"isError":true')) throw new Error(text.slice(0, 300));
}

const at = (xs: number[], q: number) => Math.round(([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))] ?? NaN) * 10) / 10;
/** What the window heard, read and drew while `run` wrote and for the time after it. */
async function phase(run: () => Promise<void>) {
  await sleep(2_500);
  await page.evaluate("for (const list of Object.values(window.__seen)) list.length = 0");
  await run();
  // The last record heard gets time for its own read.
  for (;;) {
    await sleep(1_500);
    if (await page.evaluate<boolean>("performance.now() - (window.__seen.records.at(-1) ?? 0) > 1500")) break;
  }
  const { records, reads, drawn } = await page.evaluate<{ records: number[]; reads: number[]; drawn: [number, number][] }>("window.__seen");
  const gaps = records.slice(1).map((t, i) => t - records[i]!).filter((gap) => gap < 500);
  const last = records.at(-1) ?? NaN;
  const waits = records.map((t) => Math.min(...reads.filter((read) => read >= t)) - t);
  const end = drawn.at(-1)?.[1] ?? NaN;
  // The last record is never left unread: a list read starts after it.
  if (records.length > 0 && !(Math.max(...reads) >= last)) throw new Error(`the last record was left unread: heard ${last}, reads ${reads}`);
  return { records: records.length, reads: reads.length, wait: at(waits, 0.5), waitP90: at(waits, 0.9), ms: at(drawn.map(([a, b]) => b - a), 0.5), p90: at(drawn.map(([a, b]) => b - a), 0.9), lastMs: Math.round(end - last), gapP50: at(gaps, 0.5), gapP95: at(gaps, 0.95), gapMax: at(gaps, 1) };
}

try {
  await page.goto(`${origin}/`);
  if (!(await page.waitFor(`document.querySelector(".ib-lbody [data-thread-id]")`, 30_000))) throw new Error("The list was not drawn");
  await sleep(5_000);
  let n = 0;
  const idle = await phase(() => sleep(10_000));
  if (idle.records > 0) throw new Error(`records came with nobody writing: ${JSON.stringify(idle)}`);
  const alone = await phase(async () => {
    for (let i = 0; i < 25; i++) {
      await write(n++, `Update ${i}: the retry queue drains.`);
      await sleep(1_500);
    }
  });
  const asked = await phase(async () => {
    for (let i = 0; i < 15; i++) {
      await write(n++, `Update ${i}.\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::\n\n:::question\nTell the team?\n\n- [ ] Yes\n- [ ] No\n:::`);
      await sleep(1_500);
    }
  });
  const bursts = [];
  for (let b = 0; b < 5; b++) {
    bursts.push(await phase(async () => {
      await Promise.all(Array.from({ length: 40 }, async (_, i) => {
        await sleep(i * 20);
        await write(n++, `Burst ${b}.${i}`);
      }));
    }));
  }
  const steadily = (every: number, count: number) => phase(async () => {
    const out: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      out.push(write(n++, `Steady ${i}`));
      await sleep(every);
    }
    await Promise.all(out);
  });
  const steady50 = await steadily(50, 200);
  const steady150 = await steadily(150, 60);
  console.log(JSON.stringify({ idleReads: idle.reads, alone, asked, burst: { records: bursts.map((b) => b.records), reads: bursts.map((b) => b.reads), lastMs: bursts.map((b) => b.lastMs) }, steady50, steady150 }));
} finally {
  await page.close();
}

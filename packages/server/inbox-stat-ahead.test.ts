/**
 * Another program searching the whole disk makes every file call wait, and the Inbox's passes ask about a hundred files:
 * the window froze for seconds. Here each look for a claim folder is slow on purpose, in a real Inbox in a temp data dir.
 *
 * What this catches: a pass that waits for those looks on the main thread again; a claim made meanwhile that is never
 * noticed; a reply that went in while the pass looked read as lost (it could then go in twice); a pass run after its stop.
 */
import { afterEach, expect, mock, test } from "bun:test";
import * as realFs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { inboxModClaimDir } from "@plannotator/shared/inbox/claims";
import { lookAhead, passTimeout, statAhead } from "@plannotator/shared/stat-ahead";
import { listPath, listQuery } from "../inbox/earlyList";
import { startInboxServer } from "./inbox";
import { inboxClaimAbandoned } from "./inbox-stuck-delivery";

const fs = { ...realFs };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-stat-ahead-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

/** Every synchronous look for a claim folder takes `ms`; returns how many were made. */
function slowClaims(ms: number) {
  let calls = 0;
  const slow = <F extends (...args: any[]) => unknown>(fn: F) =>
    ((...args: any[]) => {
      if (/[\\/]claims[\\/]/.test(String(args[0]))) {
        calls++;
        Bun.sleepSync(ms);
      }
      return fn(...args);
    }) as F;
  const slowed = { ...fs, statSync: slow(fs.statSync), existsSync: slow(fs.existsSync as (...args: any[]) => boolean) };
  mock.module("node:fs", () => ({ ...slowed, default: slowed }));
  cleanups.push(() => mock.module("node:fs", () => ({ ...fs, default: fs })));
  return () => calls;
}

test("slow file looks do not hold the Inbox: no pass and no list read waits for them", async () => {
  const root = scratch();
  const project = join(root, "ledger");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data") });
  cleanups.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const { id } = server.store.ensureProject({ name: "ledger", root: project });
  for (let i = 0; i < 12; i++) {
    const session = `ses_${i}`;
    const asked = server.store.sendMessage({ project_id: id, author: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, body: "Ship it?", subject: `Thread ${i}` }).message;
    await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ host: "claude-code", session, project_path: project, waitMs: 0, busy: true }) }).then((r) => r.text());
    server.store.sendReply(asked.id, { words: "Go on", idempotency_key: session });
  }
  const list = () => fetch(`${base}${listPath(null, false)}`).then((r) => r.text());
  const window = new AbortController();
  cleanups.push(() => window.abort());
  const events = await fetch(`${base}/api/inbox/events?cursor=${server.store.cursor()}&window=win-0123456789abcdef&machines=1&list=${encodeURIComponent(listQuery(false))}&list_agents=1`, { signal: window.signal });
  void (async () => {
    for await (const _ of events.body as unknown as AsyncIterable<Uint8Array>);
  })().catch(() => {});
  await list();
  await Bun.sleep(1_500);

  const calls = slowClaims(40);
  let worst = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 10);
  await Bun.sleep(1_500);
  await list();
  await Bun.sleep(1_000);
  clearInterval(beat);
  // One pass asked 48 times: 1.9 s on the loop. The 5 minute wait's own sweep still asks a few.
  expect(calls()).toBeLessThan(30);
  expect(worst).toBeLessThan(700);
}, 30_000);

test("a claim made after one pass is there for the next", async () => {
  const claim = join(scratch(), "claim");
  const ask = async () => (await lookAhead())(() => statAhead(claim) !== null);
  expect(await ask()).toBe(false);
  mkdirSync(claim);
  expect(await ask()).toBe(true);
});

test("a reply delivered while the pass looked is not read as lost", async () => {
  const dir = join(scratch(), "inbox");
  const claim = inboxModClaimDir(dir, "msg_1", "ses_1")!;
  mkdirSync(claim, { recursive: true });
  const gone = { there: false, polls: false, startedAt: null };
  const later = Date.now() + 3_600_000;
  const lost = () => inboxClaimAbandoned(dir, "msg_1", "ses_1", gone, later);
  expect((await lookAhead())(lost)).toBe(true);
  const pass = await lookAhead();
  writeFileSync(join(claim, "delivered"), "");
  expect(pass(lost)).toBe(false);
});

test("a pass stopped while it looks never runs", async () => {
  // Something to look at, so the look is still under way when the stop comes.
  (await lookAhead())(() => statAhead(join(scratch(), "claim")));
  let ran = 0;
  const stop = passTimeout(() => void ran++, 0);
  setTimeout(stop, 0);
  await Bun.sleep(50);
  expect(ran).toBe(0);
});

/**
 * The Codex wake over sessions the Inbox launched (inbox-codex-wake.ts): each is handed its turns in a chain of its own.
 * What this catches: an agent whose turn takes long to hand over (its boat machine wakes, its code goes there) holding up
 * every other agent's, and an item that comes for it meanwhile left waiting or handed twice.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});
const until = async (what: string, ok: () => boolean) => {
  for (const end = Date.now() + 5_000; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`timed out: ${what}`);
};

test("an agent slow to take its turn holds up no other, and what comes for it meanwhile follows in order, once", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-chains-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "ledger", root });
  const sessions = Array.from({ length: 30 }, () => crypto.randomUUID());
  const slow = sessions[0]!;
  let free!: () => void;
  const held = new Promise<void>((done) => (free = done));
  const went: string[] = [];
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, PATH: "/usr/bin:/bin" } }),
    commandOf: (item) => ({ type: "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "" }),
    deliver: async (session, _text, item) => {
      if (session === slow) await held;
      went.push(store.message(item!)!.body);
      return "delivered";
    },
    launched: () => true,
    extraClis: [],
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const roots = sessions.map((session, i) => store.startPersonThread({ project_id: project.id, body: `first ${i}`, to: { host: "codex", session }, idempotency_key: `k${i}`, thread_name: `t${i}` }).message);
  await until("every other agent has its turn", () => went.length === sessions.length - 1);
  store.sendReply(roots[0]!.id, { idempotency_key: "second", words: "second 0" });
  store.sendReply(roots[1]!.id, { idempotency_key: "other", words: "second 1" });
  await until("another goes on", () => went.includes("second 1"));
  expect(went.filter((body) => body.endsWith(" 0"))).toEqual([]);
  free();
  await until("the slow one's", () => went.includes("second 0"));
  expect(went.filter((body) => body.endsWith(" 0"))).toEqual(["first 0", "second 0"]);
  expect(went).toHaveLength(sessions.length + 2);
}, 20_000);

test("deliveries that fail at random, over restarts: every reply arrives once and in order", async () => {
  for (const seed of [1, 2, 3, 4]) {
    let state = seed;
    const chance = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
    const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-chains-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const session = crypto.randomUUID();
    let clock = Date.now();
    let failing = true;
    let tries = 0;
    let flying = 0;
    const went: string[] = [];
    const start = () => {
      const store = InboxStore.open(join(root, "data"));
      const wake = createInboxCodexWake({
        store,
        now: () => clock,
        environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: root, env: { HOME: root, PATH: "/usr/bin:/bin" } }),
        commandOf: (item) => ({ type: "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "" }),
        deliver: async (_session, _text, item) => {
          tries += 1;
          flying += 1;
          await Bun.sleep(1);
          flying -= 1;
          const roll = failing ? chance() : 1;
          if (roll < 0.4) return { failed: "connection reset" };
          if (roll < 0.5) return "hold";
          went.push(store.message(item!)!.body);
          return "delivered";
        },
        launched: () => true,
        extraClis: [],
        log: () => {},
      });
      cleanup.push(() => wake.stop());
      return { store, wake };
    };
    let run = start();
    /**
     * Until nothing is being delivered. A stop before that leaves two wakes at work on one store, which is not what this
     * test is about; and the clock's last leap would pass the 15 minutes a reply waits behind a failed one mid-pass.
     */
    const idle = async () => {
      for (let seen = -1; seen !== tries || flying > 0; ) {
        seen = tries;
        await Bun.sleep(5);
        await run.wake.sweep();
      }
    };
    const project = run.store.ensureProject({ name: "ledger", root });
    const threads = ["a", "b"].map((name) => run.store.startPersonThread({ project_id: project.id, body: `${name}0`, to: { host: "codex", session }, idempotency_key: name, thread_name: name }).message.id);
    const wanted: Record<string, string[]> = { a: ["a0"], b: ["b0"] };
    for (let i = 0; i < 25; i++) {
      const at = chance() < 0.5 ? 0 : 1;
      const name = "ab"[at]!;
      const words = `${name}${wanted[name]!.length}`;
      wanted[name]!.push(words);
      run.store.sendReply(threads[at]!, { idempotency_key: words, words });
      await Bun.sleep(chance() * 12);
      clock += chance() * 60_000;
      if (chance() < 0.15) {
        await idle();
        run.wake.stop();
        run = start();
      }
    }
    await idle();
    failing = false;
    clock += 700_000;
    await run.wake.sweep();
    await until("all of them", () => went.length >= 27);
    await Bun.sleep(50);
    expect({ seed, a: went.filter((w) => w[0] === "a"), b: went.filter((w) => w[0] === "b") }).toEqual({ seed, a: wanted.a!, b: wanted.b! });
  }
}, 60_000);

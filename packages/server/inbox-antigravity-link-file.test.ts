/**
 * The one checked reader of an agy CLI hand-over (inbox-antigravity-link-file.ts) on the delivery path: the wake
 * (inbox-antigravity-wake.ts) takes a server's address and token only from a file that passes it, at every lookup
 * and send. Against the fake agent API (tests/helpers/fake-agy.ts), a store in a temp folder; no Inbox server, and
 * the real agy is never run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { readAntigravityLinkFile } from "./inbox-antigravity-link-file";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CONVERSATION = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const OTHER = "6640fa39-c263-49df-b314-312ed85b242f";
const TOKEN = "cli-token-0123456789abcdef";
const ADDRESS = "localhost:56548";
const META = {
  "antigravity.google/artifacts_dir": `/home/x/.gemini/antigravity-cli/brain/${CONVERSATION}`,
  "antigravity.google/conversation_id": CONVERSATION,
  "antigravity.google/root_conversation_id": CONVERSATION,
};

const fakes: FakeAgy[] = [];
const wakes: InboxAntigravityWake[] = [];
afterEach(() => {
  for (const wake of wakes.splice(0)) wake.stop();
  for (const fake of fakes.splice(0)) fake.remove();
});

function world() {
  const fake = createFakeAgy();
  fakes.push(fake);
  fake.server(ADDRESS, { up: true, token: TOKEN, product: "cli", conversations: [CONVERSATION] });
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "antigravity", session: CONVERSATION, name: "Antigravity" };
  const asked = store.sendMessage({ project_id: project.id, author, body: "Ship the worker today?", wakes: true }).message;
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } });
  const linksDir = join(store.dir, "antigravity", "links");
  const refused: string[] = [];
  const start = (over: { uid?: number } = {}) => {
    const wake = createInboxAntigravityWake({
      store,
      environment,
      commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }),
      log: () => {},
      appClients: [],
      waitCheckMs: 50,
      linkRefused: (session) => refused.push(session),
      ...over,
    });
    wakes.push(wake);
    return wake;
  };
  /** A hand-over as the command writes it (folder 0700, file 0600), with these fields over it. */
  const link = (fields: Record<string, unknown> = {}, mode = 0o600, name = `${CONVERSATION}.json`) => {
    mkdirSync(linksDir, { recursive: true, mode: 0o700 });
    chmodSync(linksDir, 0o700);
    const path = join(linksDir, name);
    writeFileSync(`${path}.tmp`, JSON.stringify({ conversation: CONVERSATION, address: ADDRESS, token: TOKEN, at: new Date().toISOString(), pid: process.pid, ...fields }), { mode });
    chmodSync(`${path}.tmp`, mode);
    renameSync(`${path}.tmp`, path);
    return path;
  };
  const reply = () => store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" }).reply!;
  return { fake, store, linksDir, link, start, reply, refused };
}

describe("a hand-over that fails the checks sends nothing: not even a lookup to the server it names", () => {
  const cases: [string, (w: ReturnType<typeof world>) => void, { uid?: number }?][] = [
    [
      "a symlink to a valid file",
      (w) => {
        const real = w.link();
        renameSync(real, join(w.linksDir, "..", "elsewhere.json"));
        symlinkSync(join(w.linksDir, "..", "elsewhere.json"), real);
      },
    ],
    ["a file others can read", (w) => void w.link({}, 0o644)],
    [
      "a folder others can write",
      (w) => {
        w.link();
        chmodSync(w.linksDir, 0o777);
      },
    ],
    ["a file owned by another user", (w) => void w.link(), { uid: (process.getuid?.() ?? 0) + 1 }],
    ["a file whose name is not its conversation", (w) => void w.link({ conversation: OTHER })],
    ["an address that is not loopback", (w) => void w.link({ address: "example.com:56548" })],
    ["a token that is not well-formed", (w) => void w.link({ token: "short" })],
    ["a file over 64 KiB", (w) => void w.link({ pad: "x".repeat(70 * 1024) })],
  ];
  for (const [what, make, over] of cases) {
    test(what, async () => {
      const w = world();
      make(w);
      const wake = w.start(over);
      expect(await wake.wakes("antigravity", CONVERSATION, META)).toBe(false);
      const reply = w.reply();
      await wake.sweep();
      expect(w.fake.calls()).toHaveLength(0);
      expect(w.store.message(reply.id)!.delivery).toBeFalsy();
    });
  }
});

test("a hand-over as the command writes it delivers, read afresh at each send", async () => {
  const w = world();
  w.link();
  const wake = w.start();
  expect(await wake.wakes("antigravity", CONVERSATION, META)).toBe(true);
  const reply = w.reply();
  await wake.sweep();
  expect(w.fake.sends()).toHaveLength(1);
  expect(w.fake.sends()[0]!.tokenOk).toBe(true);
  expect(w.store.message(reply.id)!.delivery).toMatchObject({ host: "antigravity", session: CONVERSATION });
});

test("a hand-over's server that refuses: the hand-overs are told to look again", async () => {
  const w = world();
  w.fake.server(ADDRESS, { up: false, token: TOKEN, product: "cli", conversations: [CONVERSATION] });
  w.link();
  const wake = w.start();
  w.reply();
  await wake.sweep();
  expect(w.refused).toEqual([CONVERSATION]);
  expect(w.fake.sends()).toHaveLength(0);
});

describe("the reader on Windows (no owner or mode bits there)", () => {
  test("the name, address, token and no-link checks still hold; the mode is not read", () => {
    const w = world();
    const path = w.link({}, 0o644);
    expect(readAntigravityLinkFile(w.linksDir, `${CONVERSATION}.json`, { platform: "win32" })).toMatchObject({ token: TOKEN, handover: { conversation: CONVERSATION, address: ADDRESS } });
    expect(readAntigravityLinkFile(w.linksDir, `${CONVERSATION}.json`)).toBeNull();
    renameSync(path, join(w.linksDir, "..", "elsewhere.json"));
    symlinkSync(join(w.linksDir, "..", "elsewhere.json"), path);
    expect(readAntigravityLinkFile(w.linksDir, `${CONVERSATION}.json`, { platform: "win32" })).toBeNull();
    w.link({ address: "example.com:56548" });
    expect(readAntigravityLinkFile(w.linksDir, `${CONVERSATION}.json`, { platform: "win32" })).toBeNull();
  });
});

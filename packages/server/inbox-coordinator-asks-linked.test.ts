/**
 * The asks line for words sent from another computer, on two real Inboxes linked both ways. Starts two Inboxes: CI
 * runs it. The coordinator lives on Laptop; the person writes in its chat from Studio's window.
 *
 * What this catches: the person's words from a linked computer not read as their own on the computer whose watch
 * checks the coordinator (no reminder would ever name them), or still named once an ask points at them.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COORDINATOR_ASK_GRACE_MS, coordinatorAskCheck } from "@plannotator/shared/inbox/coordinator-asks";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-asks-linked-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.HOME, { recursive: true });
});
afterAll(() => {
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (port: number) => `http://127.0.0.1:${port}`;
const start = (name: string) => {
  const dataDir = join(root, name);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), "{}");
  // A tailscale that only fails: never the real one.
  return startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
};

test("the person's words sent from a linked computer are named until an ask points at them", async () => {
  const studio = await start("studio");
  const laptop = await start("laptop");
  try {
    const json = { "Content-Type": "application/json" };
    const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: json, body: "{}" })).json()) as Json;
    const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: json, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
    expect(linked.status).toBe(201);
    const laptopId = (JSON.parse(readFileSync(join(root, "studio", "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
    const get = async (path: string) => (await (await fetch(`${at(studio.port)}${path}`)).json()) as Json;
    await waitFor("Studio reads Laptop", async () => ((await get("/api/inbox/machines")).machines as Json[]).some((m) => m.id === laptopId && m.marks?.length), 15_000);

    const project = join(root, "harbor");
    mkdirSync(project, { recursive: true });
    const chat = laptop.store.sendMessage({ project_id: laptop.store.ensureProject({ name: "harbor", root: project }).id, author: { kind: "agent", host: "codex", session: "ses_laptop", name: null }, subject: "Release desk", body: "Ready." }).message;
    const far = `/api/inbox/m/${laptopId}`;
    const seen = (await get(`${far}/threads/${chat.thread_id}`)).cursor as number;
    const { serverSession } = await get("/api/inbox/health");
    const before = Date.now() - 1000;
    const replied = await fetch(`${at(studio.port)}${far}/messages/${chat.id}/reply`, { method: "POST", headers: { ...json, Origin: at(studio.port) }, body: JSON.stringify({ serverSession, idempotency_key: "asks-linked-1", words: "Update the site's footer year.", questions: [], seen_through_seq: seen }) });
    const body = (await replied.json()) as Json;
    expect(replied.status, JSON.stringify(body)).toBe(200);
    const id = body.reply.id as string;

    // What Laptop's watch reads (inbox.ts): when they last wrote, then the chat.
    expect(Date.parse(laptop.store.personLastSent(chat.thread_id)!.at)).toBeGreaterThan(before);
    const now = Date.now() + COORDINATOR_ASK_GRACE_MS + 1000;
    const check = (asks: Parameters<typeof coordinatorAskCheck>[0]["asks"]) => coordinatorAskCheck({ messages: laptop.store.windowThread(chat.thread_id)!.messages, asks, from: before, to: now - COORDINATOR_ASK_GRACE_MS, at: now });
    expect(check([])).toMatchObject({ unlogged: [id], open: 0 });
    const logged = check([{ key: "footer", name: "Footer year", state: "open", message_id: id }]);
    expect(logged).toMatchObject({ unlogged: [], open: 1 });
    expect(logged.oldest_ms).toBeGreaterThan(COORDINATOR_ASK_GRACE_MS - 60_000);
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);

/**
 * A held alert (inbox-alert-hold.ts) across two real Inboxes linked both ways, asked through the send_message tool.
 * Starts two Inboxes: CI runs it.
 *
 * What regresses if this fails: the running Inbox's tool holds nothing; the other computer's decision queue shows a
 * question before its moment is up, or never shows one that stayed; a question withdrawn on one computer reaches the
 * person on the other; an Antigravity conversation's question waits out the minute after its turn ended, in a thread here
 * or on the linked computer.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_ANTIGRAVITY_STEPS_ROUTE } from "@plannotator/core/inbox-types";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";
import { INBOX_OUTBOX_DIR, type OutboxEntry } from "./inbox-outbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-alert-hold-linked-")));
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

// A stopped Inbox lets a write on its way end by itself (its key makes the next start's try safe), so one still out
// would write its answer into the folder removed below.
const outboxesEmpty = (...names: string[]) =>
  waitFor("the writes between the two are answered", () =>
    names.every((name) => {
      const dir = join(root, name, "inbox", INBOX_OUTBOX_DIR);
      const lines = existsSync(dir) ? readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean)) : [];
      const latest = new Map(lines.map((line) => JSON.parse(line) as OutboxEntry).map((entry) => [entry.key, entry.state]));
      return [...latest.values()].every((state) => state !== "queued" && state !== "sending");
    }), 10_000);

const ASK = (what: string) => `:::question\n${what}\n\n- [ ] Keep them\n- [ ] Archive them\n\nRecommended: Archive them\n:::`;

test("the other computer hears of a question only once its moment is up, and never of one taken back before", async () => {
  const start = (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), "{}");
    return startInboxServer({ dataDir, binaryPath: null, phones: false, alertHoldMs: 4_000, tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
  };
  const studio = await start("studio");
  const laptop = await start("laptop");
  const client = new Client({ name: "inbox-alert-hold-linked-test", version: "1.0.0" });
  try {
    const at = (port: number) => `http://127.0.0.1:${port}`;
    const post = (url: string, body: Json) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const offered = (await (await post(`${at(laptop.port)}/api/inbox/machines/offer`, {})).json()) as Json;
    expect((await post(`${at(studio.port)}/api/inbox/machines/link`, { link: offered.link, address: at(laptop.port), back: at(studio.port) })).status).toBe(201);
    const prompts = async () => (((await (await fetch(`${at(studio.port)}/api/inbox/decisions?machines=1`)).json()) as Json).decisions as Json[]).map((d) => d.question.prompt as string);

    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
    const project = join(root, "shop");
    mkdirSync(project, { recursive: true });
    const send = async (session: string, args: Json) => {
      const result = await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_host: "codex", ...args } });
      expect(result.isError).toBeFalsy();
      return result.structuredContent as Json;
    };
    const withdrawn = await send("ses_one", { body: ASK("Archive the old customers?") });
    const stays = await send("ses_two", { body: ASK("Archive the old bookings?") });
    await send("ses_one", { body: "I archived them.", reply_to: withdrawn.message_id, supersedes: [`${withdrawn.message_id}/${withdrawn.questions[0].key}`] });
    // Asked at once, so that by the time it shows, the two above would have shown too had they not waited.
    await send("ses_three", { body: ":::question\nWhat should the fee be?\n\n- [ ] 10\n- [ ] 20\n:::" });
    await waitFor("the question that does not wait", async () => (await prompts()).includes("What should the fee be?"), 15_000);
    const held = laptop.store.alertHeld(String(stays.message_id));
    const shown = await prompts();
    if (held) expect(shown).toEqual(["What should the fee be?"]);
    await waitFor("the question that stayed", async () => (await prompts()).includes("Archive the old bookings?"), 15_000);
    expect(await prompts()).not.toContain("Archive the old customers?");
    expect(laptop.store.questionsOf(String(withdrawn.message_id))[0]!.state).toBe("superseded");
  } finally {
    await client.close().catch(() => {});
    await outboxesEmpty("studio", "laptop").catch(() => {});
    studio.stop();
    laptop.stop();
  }
}, 60_000);

test("an Antigravity conversation's Stop lets go of what it asked here and on the linked computer, not while its work still runs", async () => {
  const start = (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), "{}");
    return startInboxServer({ dataDir, binaryPath: null, phones: false, alertHoldMs: 60_000, antigravityWake: { appClients: [] }, tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
  };
  const studio = await start("agy-studio");
  const laptop = await start("agy-laptop");
  const client = new Client({ name: "inbox-alert-hold-linked-test", version: "1.0.0" });
  const conv = "7c2e3f40-5162-4c7d-8e8f-90a1b2c3d4e5";
  try {
    const at = (port: number) => `http://127.0.0.1:${port}`;
    const post = (url: string, body: Json, headers: Record<string, string> = {}) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const project = studio.store.ensureProject({ name: "shop", root: "/work/shop" });
    const far = studio.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: "ses_studio", name: null }, body: "The import is done." }).message;
    const offered = (await (await post(`${at(laptop.port)}/api/inbox/machines/offer`, {})).json()) as Json;
    expect((await post(`${at(studio.port)}/api/inbox/machines/link`, { link: offered.link, address: at(laptop.port), back: at(studio.port) })).status).toBe(201);
    await waitFor("the laptop has the studio's list", async () => {
      const machines = ((await (await fetch(`${at(laptop.port)}/api/inbox/machines`)).json()) as Json).machines as Json[];
      return machines.some((m) => m.state === "online" && (m.marks as string[]).includes("tag-across"));
    }, 15_000);

    await client.connect(new StreamableHTTPClientTransport(new URL(`${at(laptop.port)}/mcp`)));
    const folder = join(root, "agy-shop");
    mkdirSync(folder, { recursive: true });
    const send = async (args: Json) => {
      const result = await client.callTool({
        name: "send_message",
        _meta: { "antigravity.google/conversation_id": conv, "antigravity.google/root_conversation_id": conv },
        arguments: { project_path: folder, agent_session: conv, agent_host: "antigravity", ...args },
      });
      expect(result.isError).toBeFalsy();
      return String((result.structuredContent as Json).message_id);
    };
    const stop = async (idle: boolean) => expect((await post(`${at(laptop.port)}${INBOX_ANTIGRAVITY_STEPS_ROUTE}`, { event: "Stop", conversation: conv, idle }, { Authorization: `Bearer ${laptop.token}` })).status).toBe(200);
    const wanted = () => existsSync(join(root, "agy-laptop", "inbox", "antigravity", "steps", conv));

    // Two turns: the agent's next message lets go of an earlier one, so each asks once.
    for (const [store, ask] of [
      [laptop.store, { body: ASK("Archive the old customers?") }],
      [studio.store, { body: ASK("Archive the old bookings?"), reply_to: far.id }],
    ] as const) {
      expect(wanted()).toBe(false);
      const asked = await send(ask);
      expect(store.alertHeld(asked)).toBe(true);
      expect(wanted()).toBe(true);
      await stop(false);
      expect(store.alertHeld(asked)).toBe(true);
      await stop(true);
      await waitFor("its alert is let go", async () => !store.alertHeld(asked), 15_000);
      expect(wanted()).toBe(false);
    }
  } finally {
    await client.close().catch(() => {});
    await outboxesEmpty("agy-studio", "agy-laptop").catch(() => {});
    studio.stop();
    laptop.stop();
  }
}, 60_000);

/**
 * A held alert (inbox-alert-hold.ts) across two real Inboxes linked both ways, asked through the send_message tool.
 * Starts two Inboxes: CI runs it.
 *
 * What regresses if this fails: the running Inbox's tool holds nothing; the other computer's decision queue shows a
 * question before its moment is up, or never shows one that stayed; a question withdrawn on one computer reaches the
 * person on the other.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer } from "./inbox";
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
    studio.stop();
    laptop.stop();
  }
}, 60_000);

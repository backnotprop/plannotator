/**
 * A phone subscribed to one of two real Inboxes linked both ways: a question on either computer reaches it once.
 * Starts two Inboxes: CI runs it.
 *
 * What regresses: a linked computer's question that never reaches the phone, or one that reaches it twice; or a push
 * sent to an address that is no push service.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { waitFor } from "../../tests/helpers/inbox-world";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer } from "./inbox";
realProcessTimeout();

type Json = Record<string, any>;
const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-web-push-linked-")));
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

const ASK = (what: string) => `:::question\n${what}\n\n- [ ] Yes\n- [ ] No\n\nRecommended: Yes\n:::`;
const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };

test("a question on this computer, and one on a linked computer, each reach the phone once", async () => {
  const pushes: string[] = [];
  const start = (name: string) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), "{}");
    return startInboxServer({
      dataDir,
      binaryPath: null,
      phones: false,
      alertHoldMs: 0,
      tailscale: () => ({ status: 1, stdout: "", stderr: "" }),
      webPush: {
        graceMs: 500,
        fetch: (async (url: string) => {
          pushes.push(`${name} ${url}`);
          return new Response(null, { status: 201 });
        }) as unknown as typeof fetch,
      },
    });
  };
  const studio = await start("studio");
  const laptop = await start("laptop");
  const clients: Client[] = [];
  try {
    const at = (port: number) => `http://127.0.0.1:${port}`;
    const post = (url: string, body: Json) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const offered = (await (await post(`${at(laptop.port)}/api/inbox/machines/offer`, {})).json()) as Json;
    expect((await post(`${at(studio.port)}/api/inbox/machines/link`, { link: offered.link, address: at(laptop.port), back: at(studio.port) })).status).toBe(201);

    const phone = `${at(studio.port)}/api/inbox/web-push`;
    expect((await post(phone, { subscription: { endpoint: `${at(laptop.port)}/api/inbox/restart`, keys } })).status).toBe(422);
    const { key } = (await (await post(phone, {})).json()) as Json;
    expect(Buffer.from(key, "base64url").length).toBe(65);
    expect(((await (await post(phone, { subscription: { endpoint: "https://web.push.apple.com/phone", keys } })).json()) as Json).notify_reach.phones).toBe(1);

    const project = join(root, "shop");
    mkdirSync(project, { recursive: true });
    const ask = async (port: number, session: string, body: string) => {
      const client = new Client({ name: "inbox-web-push-test", version: "1.0.0" });
      clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(port)}/mcp`)));
      const result = await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_host: "codex", body } });
      expect(result.isError).toBeFalsy();
    };
    const sent = "studio https://web.push.apple.com/phone";
    await ask(studio.port, "ses_one", ASK("Archive the old customers?"));
    await waitFor("this computer's question", async () => pushes.length === 1, 15_000);
    await ask(laptop.port, "ses_two", ASK("Archive the old bookings?"));
    await waitFor("the linked computer's question", async () => pushes.length === 2, 15_000);
    await new Promise((done) => setTimeout(done, 2_000));
    expect(pushes).toEqual([sent, sent]);
  } finally {
    for (const client of clients) await client.close().catch(() => {});
    studio.stop();
    laptop.stop();
  }
}, 60_000);

/**
 * send_message's `look` (inbox-looks.ts), as an agent meets it on a running Inbox.
 *
 * What regresses if this fails: an agent's word lost on the way, so the person's item has no state; a wrong word or a
 * lone name taken in silence; every agent told of Review while no coordinator exists.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-looks-send-")));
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

const start = (name: string, coordinator: boolean) => {
  const dataDir = join(root, name);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), "{}");
  return startInboxServer({ dataDir, binaryPath: null, phones: false, coordinator, tailscale: () => ({ status: 1, stdout: "", stderr: "" }) });
};
const rpc = async (server: InboxServer, method: string, params: unknown) =>
  (await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })).text();

test("an agent's word and name land on its message; a wrong one is refused before anything is sent", async () => {
  const server = await start("on", true);
  try {
    const project = join(root, "shop");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "list.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>');
    const send = (args: Record<string, unknown>) => rpc(server, "tools/call", { name: "send_message", arguments: { project_path: project, agent_session: "ses_a", agent_host: "codex", body: "Built.\n\n![The list after](list.svg)", ...args } });
    expect(await send({ look_name: "The list" })).toContain("look_name: goes with");
    expect(await send({ look: "done" })).toContain("look");
    expect(server.store.threadIds()).toEqual([]);
    await send({ look: "picked", look_name: "The list" });
    const { items } = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/looks`)).json()) as { items: unknown[] };
    expect(items).toMatchObject([{ title: "The list", word: "picked", state: "picked", views: [{ label: "The list after", side: "after" }] }]);
  } finally {
    server.stop();
  }
}, 30_000);

test("send_message offers the word only where a coordinator can show it", async () => {
  for (const on of [true, false]) {
    const server = await start(`list-${on}`, on);
    try {
      expect((await rpc(server, "tools/list", {})).includes('"look_name"')).toBe(on);
    } finally {
      server.stop();
    }
  }
}, 30_000);

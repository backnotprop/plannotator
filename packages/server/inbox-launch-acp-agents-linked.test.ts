/**
 * Antigravity, Muse Code, Vibe, Kiro, Copilot CLI, Devin CLI and Droid sessions from a linked computer, on two real Inboxes in process, linked on
 * loopback (A and B, each its own temp data dir, Phones off, the test sandbox on), against each agent's fake
 * (tests/helpers/fake-*-launch.ts). For each: A's window starts it on B, its reply wakes it there, Stop and the
 * next reply (a `session/load`) go through A's forward, and every ACP process runs in B's folder with B's Inbox as its
 * MCP server. As inbox-launch-grok-linked.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_ACP_TABLE_AGENTS, type InboxMessage } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch } from "../../tests/helpers/fake-acp-cli-launch";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeMuseLaunch } from "../../tests/helpers/fake-muse-launch";
import { fakeProgramPath, removeOnceFree } from "../../tests/helpers/fake-program";
import { installFakeVibeLaunch } from "../../tests/helpers/fake-vibe-launch";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });

interface Fake {
  bin: string;
  starts(): { pid: number; cwd: string }[];
  alive(pid: number): boolean;
  rpc(method: string): { pid: number; params: any }[];
  promptTexts(): string[];
}
const AGENTS: { agent: string; sessionEnv?: string; install: (root: string) => Fake }[] = [
  { agent: "antigravity", install: installFakeAgyLaunch },
  { agent: "muse", install: installFakeMuseLaunch },
  { agent: "mistral-vibe", install: installFakeVibeLaunch },
  ...INBOX_ACP_TABLE_AGENTS.map(({ host, sessionEnv }) => ({ agent: host, sessionEnv, install: (root: string) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS[host]) })),
];

describe("Antigravity, Muse Code, Vibe, Kiro, Copilot CLI, Devin CLI and Droid sessions from another linked computer", () => {
  const servers: InboxServer[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, path: process.env.PLANNOTATOR_TEST_LAUNCH_PATH };
  let root = "";
  const fakes: Record<string, Fake> = {};
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-acp-linked-")));
    for (const { agent, install } of AGENTS) fakes[agent] = install(join(root, `fake-${agent}`));
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.PLANNOTATOR_TEST_LAUNCH_PATH = fakeProgramPath(...Object.values(fakes).map((fake) => fake.bin));
  });
  afterAll(async () => {
    for (const server of servers) server.stop();
    for (const fake of Object.values(fakes)) for (const start of fake.starts()) if (fake.alive(start.pid)) {
      try {
        process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
      } catch {} // It ended by itself in between.
    }
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", was.sandbox], ["PLANNOTATOR_TEST_LAUNCH_PATH", was.path]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await removeOnceFree(root);
  });
  const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
  const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
  const windowPost = (server: InboxServer, path: string, body: Json) =>
    fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const call = async (server: InboxServer, args: Json) => {
    const client = new Client({ name: "acp-linked", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url(server, "/mcp"))));
    const said = (await client.callTool({ name: "send_message", arguments: args })) as Json;
    await client.close();
    return said.structuredContent.message_id as string;
  };

  test("for each, A starts it on B, A's replies and tags wake it on B, Stop from A ends it, and the next reply loads the session on B", async () => {
    const start = async (name: string) => {
      const dataDir = join(root, name);
      mkdirSync(dataDir, { recursive: true });
      await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
      const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale });
      servers.push(server);
      return { server, dataDir };
    };
    const { server: a } = await start("a");
    const { server: b, dataDir: dataB } = await start("b");

    const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) });
    expect(linked.status).toBe(201);
    const B = offered.machine.id as string;
    await waitFor("A sees B online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online");

    const folder = join(root, "project");
    for (const name of ["project", "linked", "own"]) mkdirSync(join(root, name), { recursive: true });
    const project = b.store.ensureProject({ name: "project", root: folder });

    // A's New message offers them all in B's group, read through A's forward.
    const farSessions = await getJson(a, `/api/inbox/m/${B}/sessions?compose=1`);
    expect(((farSessions.launch?.agents ?? []) as Json[]).map((x) => x.agent)).toEqual(expect.arrayContaining(AGENTS.map((x) => x.agent)));

    for (const { agent, sessionEnv } of AGENTS) {
      const whole = fakes[agent]!;
      const inFolder = () => whole.starts().filter((s) => s.cwd === folder);
      const fake: Fake = { ...whole, starts: inFolder, rpc: (method) => whole.rpc(method).filter((call) => inFolder().some((s) => s.pid === call.pid)) };
      const sent = await windowPost(a, `/api/inbox/m/${B}/messages`, { to: { launch: { agent, project_id: project.id } }, body: "First job.", thread_name: `Tidy ${agent}`, idempotency_key: `far-${agent}-1` });
      expect([agent, sent.status]).toEqual([agent, 200]);
      const threadId = ((await sent.json()) as { thread_id: string }).thread_id;
      const onB = async () => (await getJson(b, `/api/inbox/threads/${threadId}`)).thread.messages as InboxMessage[];
      await waitFor(`${agent}: the root delivered on B`, async () => !!(await onB())[0]?.delivery, 20_000);
      const rootB = (await onB())[0]!;
      expect([agent, rootB.launch?.agent, !!rootB.launch?.from?.machine]).toEqual([agent, agent, true]);
      expect(fake.starts().map((s) => s.cwd)).toEqual([folder]);
      const entry = fake.rpc("session/new")[0]!.params.mcpServers[0];
      expect(entry.name).toBe(agent === "devin" ? "plannotator-inbox-session" : "plannotator-inbox");
      expect(entry.env).toContainEqual({ name: "PLANNOTATOR_DATA_DIR", value: dataB });
      if (sessionEnv) expect(entry.env).toContainEqual({ name: sessionEnv, value: rootB.to!.session });
      expect(fake.promptTexts().some((text) => text.includes("First job."))).toBe(true);

      // Offered in the "@" of a thread of A once it called B's Inbox; a tag there wakes it, as one in a thread of B does.
      const { host, session } = rootB.to as { host: string; session: string };
      await call(b, { project_path: folder, reply_to: threadId, body: "Done.", agent_session: session, agent_host: host });
      for (const [where, here, machine] of [["linked", a, B], ["own", b, undefined]] as const) {
        const asked = await call(here, { project_path: join(root, where), subject: `Harbor ${agent} ${where}`, body: "Which colours?", agent_session: `ses-owner-${where}`, agent_host: "opencode" });
        if (machine) await waitFor(`${agent}: offered on A`, async () => ((await getJson(a, `/api/inbox/threads/${asked}/taggable`)).sessions as Json[]).some((row) => row.session === session && row.taggable), 20_000);
        const words = `Use these, ${agent}, ${where}.`;
        const tagged = await windowPost(here, `/api/inbox/messages/${asked}/reply`, { idempotency_key: `tag-${agent}-${where}`, words, questions: [], seen_through_seq: (await getJson(here, `/api/inbox/threads/${asked}`)).cursor, tags: [{ host, session, ...(machine ? { machine } : {}) }] });
        expect([agent, where, tagged.status]).toEqual([agent, where, 200]);
        await waitFor(`${agent}: the ${where} tag's words`, () => fake.promptTexts().some((text) => text.includes(words)), 20_000);
      }

      // A's reply wakes it on B, while it is still running there.
      const seen = (await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).cursor as number;
      const replied = await windowPost(a, `/api/inbox/m/${B}/messages/${rootB.id}/reply`, { idempotency_key: `far-${agent}-2`, words: "Also the links. SLOW", questions: [], seen_through_seq: seen, tags: [{ host, session, machine: B }] });
      expect(replied.status).toBe(200);
      await waitFor(`${agent}: the reply went in on B`, () => fake.promptTexts().some((text) => text.includes("Also the links.")), 20_000);

      // Stop from A: B cancels the turn and its process ends.
      const stopped = await windowPost(a, `/api/inbox/m/${B}/launch/${rootB.launch!.id}/stop`, { idempotency_key: `far-${agent}-stop` });
      expect([agent, stopped.status, stopped.status === 200 ? null : await stopped.text()]).toEqual([agent, 200, null]);
      await waitFor(`${agent}: cancelled on B`, () => fake.rpc("session/cancel").length === 1, 20_000);
      const first = fake.starts()[0]!.pid;
      await waitFor(`${agent}: its process ended`, () => !fake.alive(first), 20_000);

      // The next reply from A starts it again on B, on the same session.
      const seen2 = (await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).cursor as number;
      await windowPost(a, `/api/inbox/m/${B}/messages/${rootB.id}/reply`, { idempotency_key: `far-${agent}-3`, words: "Please go on.", questions: [], seen_through_seq: seen2 });
      const loaded = await waitFor(`${agent}: it loaded the session on B`, () => fake.rpc("session/load")[0], 20_000);
      expect(loaded.params.sessionId).toBe((await onB())[0]!.launch!.session_ref);
      await waitFor(`${agent}: the reply went in on the loaded session`, () => fake.rpc("session/prompt").some((call) => call.pid === loaded.pid && JSON.stringify(call.params.prompt).includes("Please go on.")), 20_000);
      expect(fake.starts().map((s) => s.cwd)).toEqual([folder, folder]);
      expect(fake.rpc("session/new")).toHaveLength(1);

      // Stopped once more, a tag in a thread of A starts it too, as one in a thread of B does.
      expect((await windowPost(a, `/api/inbox/m/${B}/launch/${rootB.launch!.id}/stop`, { idempotency_key: `far-${agent}-stop-2` })).status).toBe(200);
      await waitFor(`${agent}: its second process ended`, () => !fake.alive(loaded.pid), 20_000);
      const again = await call(a, { project_path: join(root, "linked"), subject: `Harbor ${agent} again`, body: "Which fonts?", agent_session: "ses-owner-linked", agent_host: "opencode" });
      await waitFor(`${agent}: still offered on A`, async () => ((await getJson(a, `/api/inbox/threads/${again}/taggable`)).sessions as Json[]).some((row) => row.session === session && row.kind === "live"), 20_000);
      const tagged = await windowPost(a, `/api/inbox/messages/${again}/reply`, { idempotency_key: `tag-${agent}-stopped`, words: `Start again, ${agent}.`, questions: [], seen_through_seq: (await getJson(a, `/api/inbox/threads/${again}`)).cursor, tags: [{ host, session, machine: B }] });
      expect([agent, tagged.status]).toEqual([agent, 200]);
      await waitFor(`${agent}: the tag's words started it`, () => fake.promptTexts().some((text) => text.includes(`Start again, ${agent}.`)), 20_000);
      await Bun.sleep(500);
      expect(fake.starts()).toHaveLength(3);
      // One turn for each message, tagged in its own thread or not.
      for (const words of [`Use these, ${agent}, linked.`, `Use these, ${agent}, own.`, "Also the links.", `Start again, ${agent}.`]) expect([agent, words, fake.promptTexts().filter((text) => text.includes(words)).length]).toEqual([agent, words, 1]);
    }
  }, 600_000);
});

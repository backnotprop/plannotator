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

  test("for each, A starts it on B, A's replies wake it on B, Stop from A ends it, and the next reply loads the session on B", async () => {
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
    mkdirSync(folder, { recursive: true });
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

      // A's reply wakes it on B, while it is still running there.
      const seen = (await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).cursor as number;
      const replied = await windowPost(a, `/api/inbox/m/${B}/messages/${rootB.id}/reply`, { idempotency_key: `far-${agent}-2`, words: "Also the links. SLOW", questions: [], seen_through_seq: seen });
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
    }
  }, 300_000);
});

/**
 * A Conductor agent from a linked computer, on two real Inboxes in process, linked both ways on loopback (A and B,
 * each its own temp data dir, Phones off, the test sandbox on), against the fake Conductor. Conductor is linked on B
 * only: A's window starts the agent on B, replies and stops it through A's forward, and every call to Conductor is B's,
 * with B's key. A, which has no Conductor account, never reaches Conductor at all.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { fakeConductor, FAKE_CONDUCTOR_KEY } from "../../tests/helpers/fake-conductor";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });

describe("a Conductor agent from another linked computer", () => {
  const dirs: string[] = [];
  const servers: InboxServer[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-conductor-linked-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
  });
  afterAll(() => {
    for (const server of servers) server.stop();
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", was.sandbox], ["HOME", was.home]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
  const getJson = async (server: InboxServer, path: string) => (await (await fetch(url(server, path))).json()) as Json;
  const windowPost = (server: InboxServer, path: string, body: Json) =>
    fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });

  test("A starts it on B (where Conductor is linked), replies and stops it from A; B makes every call, and the key stays B's", async () => {
    const fake = fakeConductor();
    const reached: string[] = [];
    const start = async (name: string) => {
      const dataDir = join(root, name);
      mkdirSync(dataDir, { recursive: true });
      await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
      const server = await startInboxServer({
        dataDir,
        binaryPath: null,
        phones: false,
        tailscale: noTailscale,
        cloudAccountsFetch: (u, init) => (reached.push(`${name} ${u}`), fake.fetch(u, init)),
        cloudAgents: true,
        conductorOrigin: fake.origin,
        conductorCheckMs: 30,
      });
      servers.push(server);
      return { server, dataDir };
    };
    const { server: a, dataDir: dataA } = await start("a");
    const { server: b, dataDir: dataB } = await start("b");

    // Conductor linked on B only (Settings → Cloud agents there). Its /me goes through B.
    const link = await fetch(url(b, "/api/inbox/cloud-accounts/conductor"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: b.serverSession, key: FAKE_CONDUCTOR_KEY }) });
    expect(link.status).toBe(200);

    const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) });
    expect(linked.status).toBe(201);
    const B = offered.machine.id as string;
    await waitFor("A sees B online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online");

    // B's project, a GitHub repository.
    const folder = join(root, "project");
    mkdirSync(folder, { recursive: true });
    Bun.spawnSync(["git", "init", "-q", folder]);
    Bun.spawnSync(["git", "-C", folder, "remote", "add", "origin", "https://github.com/person/project.git"]);
    const project = b.store.ensureProject({ name: "project", root: folder });

    // A's New message offers Conductor in B's group (B's sessions read through A's forward), and not in its own.
    const farSessions = await getJson(a, `/api/inbox/m/${B}/sessions?compose=1`);
    const ownSessions = await getJson(a, "/api/inbox/sessions?compose=1");
    const agentsOf = (read: Json) => ((read.launch?.agents ?? []) as Json[]).map((x) => x.agent);
    expect(agentsOf(farSessions)).toContain("conductor");
    expect(agentsOf(ownSessions)).not.toContain("conductor");

    // A's Send, through the forward, starts it on B.
    const sent = await windowPost(a, `/api/inbox/m/${B}/messages`, { to: { launch: { agent: "conductor", project_id: project.id } }, body: "Please look at the README.", thread_name: "Readme", idempotency_key: "far-conductor-1" });
    expect(sent.status).toBe(200);
    const threadId = ((await sent.json()) as { thread_id: string }).thread_id;
    const onB = async () => (await getJson(b, `/api/inbox/threads/${threadId}`)).thread.messages as InboxMessage[];
    await waitFor("the agent's reply on B", async () => (await onB()).some((m) => m.body === "Done: Please look at the README."), 20_000);
    const rootB = (await onB())[0]!;
    expect(rootB.launch?.agent).toBe("conductor");
    expect(rootB.launch?.from?.machine).toBeTruthy();

    // A's reply goes to B, and B sends it to Conductor; the answer shows in A's read of B's thread.
    const seen = (await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).cursor as number;
    const replied = await windowPost(a, `/api/inbox/m/${B}/messages/${rootB.id}/reply`, { idempotency_key: "far-conductor-2", words: "And the CHANGELOG.", questions: [], seen_through_seq: seen });
    expect(replied.status).toBe(200);
    await waitFor("the answer, read from A", async () => (((await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).thread.messages as InboxMessage[]) ?? []).some((m) => m.body === "Done: And the CHANGELOG."), 20_000);

    // Offered in A's "@", and tagged with a file in a thread of A: its words and the file, no command, which nothing in Conductor could run.
    const client = new Client({ name: "conductor-linked", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url(a, "/mcp"))));
    const asked = (await client.callTool({ name: "send_message", arguments: { project_path: dataA, subject: "Harbor", body: "Which colours?", agent_session: "ses-owner", agent_host: "claude-code" } })) as Json;
    await client.close();
    const inA = asked.structuredContent.message_id as string;
    const session = [...fake.sessions.keys()][0]!;
    await waitFor("offered in A's list", async () => ((await getJson(a, `/api/inbox/threads/${inA}/taggable`)).sessions as Json[]).some((row) => row.session === session && row.taggable), 20_000);
    const up = (await (await fetch(url(a, `/api/inbox/uploads?${new URLSearchParams({ name: "notes.md", serverSession: a.serverSession })}`), { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "# Colours\n" })).json()) as Json;
    const tagged = await windowPost(a, `/api/inbox/messages/${inA}/reply`, { idempotency_key: "far-conductor-tag", words: "Use these.", questions: [], seen_through_seq: (await getJson(a, `/api/inbox/threads/${inA}`)).cursor, uploads: [up.upload.upload_id], tags: [{ host: "conductor", session, machine: B }] });
    expect(tagged.status).toBe(200);
    await waitFor("the tag's words", () => fake.userTexts(session).includes("Use these."), 20_000);
    expect([...fake.files.values()].map((f) => [f.name, f.sent, new TextDecoder().decode(f.bytes!)])).toEqual([["notes.md", true, "# Colours\n"]]);
    await waitFor("its answer on B", async () => (await onB()).some((m) => m.body === "Done: Use these."), 20_000);

    // It can neither read the thread nor write in it: never added to one or handed one.
    for (const mode of ["add", "handoff"]) {
      const refused = await windowPost(a, `/api/inbox/messages/${inA}/reply`, { idempotency_key: `far-conductor-${mode}`, words: "Take over.", questions: [], seen_through_seq: (await getJson(a, `/api/inbox/threads/${inA}`)).cursor, tags: [{ host: "conductor", session, machine: B, mode }] });
      expect([mode, refused.status, ((await refused.json()) as Json).code]).toEqual([mode, 409, "mode_needs_live"]);
    }

    // Stop from A: B cancels in Conductor.
    fake.setTurn((text) => (text.includes("SLOW") ? { slow: true } : { reply: `Done: ${text}`, ms: 30 }));
    const seen2 = (await getJson(a, `/api/inbox/m/${B}/threads/${threadId}`)).cursor as number;
    expect((await windowPost(a, `/api/inbox/m/${B}/messages/${rootB.id}/reply`, { idempotency_key: "far-conductor-3", words: "SLOW one", questions: [], seen_through_seq: seen2 })).status).toBe(200);
    await waitFor("its turn began", () => [...fake.sessions.values()].some((s) => s.status === "working"), 20_000);
    const stopped = await windowPost(a, `/api/inbox/m/${B}/launch/${rootB.launch!.id}/stop`, { idempotency_key: "far-conductor-stop" });
    expect([stopped.status, stopped.status === 200 ? null : await stopped.text()]).toEqual([200, null]);
    await waitFor("cancelled in Conductor", () => fake.calls.some((c) => c.path.endsWith("/cancel")), 20_000);

    // Stopped, a tag starts it again and its words go in once, with nothing else written meanwhile. It says nothing back:
    // an answer would be a message.
    fake.setTurn((text) => (text.includes("SLOW") ? { slow: true } : { reply: "", ms: 30 }));
    // Archived in Conductor itself, its start writes nothing here that would make the waiting words be looked at.
    for (const [name, server, dataDir, machine] of [["own", b, dataB, undefined], ["linked", a, dataA, B], ["archived", a, dataA, B]] as const) {
      const asker = new Client({ name: "conductor-stopped", version: "1.0.0" });
      await asker.connect(new StreamableHTTPClientTransport(new URL(url(server, "/mcp"))));
      const other = ((await asker.callTool({ name: "send_message", arguments: { project_path: dataDir, subject: `Quay ${name}`, body: "Which size?", agent_session: `ses-quay-${name}`, agent_host: "claude-code" } })) as Json).structuredContent.message_id as string;
      await asker.close();
      if (name === "linked") {
        await windowPost(b, `/api/inbox/launch/${rootB.launch!.id}/stop`, { idempotency_key: "conductor-stop-again" });
      }
      if (name === "archived") {
        const archived = await fake.fetch(`${fake.origin}/v0/workspaces/${[...fake.workspaces.keys()][0]!}/archive`, { method: "POST", headers: { Authorization: `Bearer ${FAKE_CONDUCTOR_KEY}` } });
        expect(archived.status).toBe(200);
      }
      // Not stopped by the person, it counts as starting for the first minute after its last start.
      await waitFor(`${name}: stopped`, async () => (await getJson(b, `/api/inbox/threads/${threadId}`)).run?.state === "stopped", 90_000);
      const words = `Start for these, ${name}.`;
      const cursor = (await getJson(server, `/api/inbox/threads/${other}`)).cursor as number;
      expect((await windowPost(server, `/api/inbox/messages/${other}/reply`, { idempotency_key: `stopped-${name}`, words, questions: [], seen_through_seq: cursor, tags: [{ host: "conductor", session, ...(machine ? { machine } : {}) }] })).status).toBe(200);
      const got = () => fake.userTexts(session).filter((text) => text.includes(words)).length;
      await waitFor(`${name}: its words`, () => got() > 0, 90_000);
      await Bun.sleep(1_000);
      expect([name, got()]).toEqual([name, 1]);
    }

    // Every call to Conductor was B's; A has no account and made none. The key is in no file of either Inbox's but
    // B's vault (the sandbox's file vault), and in no thread.
    expect(reached.filter((r) => r.startsWith("a "))).toEqual([]);
    expect(reached.some((r) => r.startsWith("b ") && r.includes("/v0/workspaces"))).toBe(true);
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : [join(dir, name)]));
    const holding = [...files(dataA), ...files(dataB)].filter((file) => readFileSync(file, "latin1").includes(FAKE_CONDUCTOR_KEY));
    expect(holding.every((file) => /secret|vault|keychain/i.test(file))).toBe(true);
    expect(JSON.stringify(await onB())).not.toContain(FAKE_CONDUCTOR_KEY);
  }, 300_000);
});

/**
 * A change by command shows in the next read, on a real Inbox (sandboxed: CI or the offload machine runs it). What can
 * regress: an agent's icon or given name set by command that `agents show` does not show, a thread's pull requests read
 * as "no longer there" for a thread `threads show` prints, a project's tag or a tag's rename the next list does not show.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { fakeConductor, FAKE_CONDUCTOR_KEY } from "../../../../tests/helpers/fake-conductor";
import { waitFor } from "../../../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "../../../../packages/server/inbox";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";
import { realProcessTimeout } from "../../../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const ME = { host: "codex", session: "ses-cli", name: "Codex" };

describe("a change by command shows in the next read", () => {
  const dirs: string[] = [];
  const servers: InboxServer[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cli-reads-")));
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

  test("icon, given name, project tag, tag rename and a thread's pull requests, read back", async () => {
    const fake = fakeConductor();
    fake.setTurn(() => ({ slow: true }));
    const dataDir = join(root, "a");
    mkdirSync(dataDir, { recursive: true });
    await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, cloudAccountsFetch: (u, init) => fake.fetch(u, init), cloudAgents: true, conductorOrigin: fake.origin, conductorCheckMs: 30 });
    servers.push(server);
    const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;
    expect((await fetch(url("/api/inbox/cloud-accounts/conductor"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, key: FAKE_CONDUCTOR_KEY }) })).status).toBe(200);
    const folder = join(root, "api");
    mkdirSync(folder, { recursive: true });
    Bun.spawnSync(["git", "init", "-q", folder]);
    const project = server.store.ensureProject({ name: "api", root: folder });
    server.store.sendMessage({ project_id: project.id, author: { kind: "agent", ...ME }, thread: "mine", subject: "Mine", body: "Here." });
    const sent = await fetch(url("/api/inbox/messages"), { method: "POST", headers: { "Content-Type": "application/json", Origin: url("") }, body: JSON.stringify({ serverSession: server.serverSession, to: { launch: { agent: "conductor", project_id: project.id } }, body: "Read the README.", thread_name: "Retries", idempotency_key: "start-retries" }) });
    expect(sent.status).toBe(200);
    const threadId = ((await sent.json()) as { thread_id: string }).thread_id;
    await waitFor("started", () => !!(server.store.thread(threadId)!.messages[0] as InboxMessage).launch, 20_000);
    const launchId = (server.store.thread(threadId)!.messages[0] as InboxMessage).launch!.id;

    const run = async (noun: string, argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runInboxCommand(noun, argv, { json: true, self: "plannotator", route: async () => localRouteFetch(server.port, 30_000), caller: () => ({ ok: true, by: ME }), out: (t) => void out.push(t), err: (t) => void err.push(t), tidyWaitMs: 0 });
      return { code, json: out.length ? (JSON.parse(out.join("")) as Json) : null, stderr: err.join("") };
    };
    await waitFor("listed", async () => (await run("agents", ["show", launchId])).code === 0, 20_000);

    expect((await run("agents", ["face", launchId, "glass-blue"])).code).toBe(0);
    expect((await run("agents", ["rename", launchId, "Retry helper"])).code).toBe(0);
    const shown = (await run("agents", ["show", launchId])).json!.agent;
    expect(shown).toMatchObject({ face: "glass-blue", given_name: true });
    expect(JSON.stringify(shown)).not.toContain("Retry helper");

    // An ended agent the Inbox started: once its record is deleted, the next list and show no longer have it.
    await waitFor("ended", async () => (await run("agents", ["show", launchId])).json?.agent?.state === "ended", 20_000);
    expect((await run("agents", ["delete", launchId, "--yes"])).code).toBe(0);
    expect(((await run("agents", ["list", "--all"])).json!.agents as Json[]).map((x) => x.id)).not.toContain(launchId);

    expect((await run("projects", ["tag", project.id, "q1"])).code).toBe(0);
    expect((await run("threads", ["tag", threadId, "urgent"])).code).toBe(0);
    expect((await run("tags", ["rename", "urgent", "p0"])).code).toBe(0);
    expect((await run("tags", ["list"])).json!.tags.map((t: Json) => t.name).sort()).toEqual(["p0", "q1"]);
    expect((await run("threads", ["show", threadId])).json!.thread.tags).toEqual(["p0"]);

    const pulls = await run("pulls", ["list", threadId]);
    expect([pulls.code, pulls.stderr]).toEqual([0, ""]);
  }, 60_000);
});

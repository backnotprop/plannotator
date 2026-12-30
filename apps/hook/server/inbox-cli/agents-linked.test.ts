/**
 * Agents by command on two real Inboxes linked both ways (A and B, each its own temp data dir, Phones off, the test
 * sandbox on), with the fake Conductor as the agent (never a real agent program). Starts two Inboxes: CI (or the
 * offload machine) runs it.
 *
 * What this catches: a linked computer's agent missing from `agents list`, or listed without what it is doing; a stop
 * by command that works one way only, lands on the wrong computer, or reads as the person's ("You stopped"); an agent's
 * bare call through the forward starting or stopping anything there; a stop or a start for an away computer held for
 * later; a start by command there that reads as the person's, or that a retry with the same --key makes twice.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxLastSent } from "@plannotator/core/inbox-last-sent";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { agentCommandNotice } from "@plannotator/shared/inbox/coordinator-words";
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

describe("agents by command, on two linked computers", () => {
  const dirs: string[] = [];
  const servers: InboxServer[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cli-agents-")));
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

  /** The command as an agent's shell runs it against the Inbox on `server`: exit code, JSON answer and stderr. */
  const command = async (server: InboxServer, argv: string[], by: Record<string, string | true> = ME) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("agents", argv, {
      json: true,
      self: "plannotator",
      route: async () => localRouteFetch(server.port, 30_000),
      caller: () => ({ ok: true, by }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
    });
    return { code, json: out.length ? (JSON.parse(out.join("")) as Json) : null, stderr: err.join("") };
  };

  test("each stops the other's agent by command (never 'You stopped'); a bare call is refused; nothing waits for an away computer", async () => {
    const fake = fakeConductor();
    // Every turn runs until it is stopped: the agent stays at work for the command to find.
    fake.setTurn(() => ({ slow: true }));
    const start = async (name: string) => {
      const dataDir = join(root, name);
      mkdirSync(dataDir, { recursive: true });
      await Bun.write(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
      const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, cloudAccountsFetch: (u, init) => fake.fetch(u, init), cloudAgents: true, conductorOrigin: fake.origin, conductorCheckMs: 30 });
      servers.push(server);
      const linked = await fetch(url(server, "/api/inbox/cloud-accounts/conductor"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, key: FAKE_CONDUCTOR_KEY }) });
      expect(linked.status).toBe(200);
      // The agent that runs the commands has written on each computer: a session each Inbox knows as its own.
      server.store.sendMessage({ project_id: server.store.ensureProject({ name: "mine", root: join(root, "mine") }).id, author: { kind: "agent", ...ME }, thread: "mine", subject: "Mine", body: "Here." });
      return { server, dataDir };
    };
    const { server: a } = await start("a");
    const { server: b } = await start("b");
    const offered = (await (await fetch(url(b, "/api/inbox/machines/offer"), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    expect((await fetch(url(a, "/api/inbox/machines/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: url(b, ""), back: url(a, "") }) })).status).toBe(201);
    const B = offered.machine.id as string;
    await waitFor("A sees B online", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "online");
    const A = ((await getJson(b, "/api/inbox/machines")).machines as Json[]).find((m) => !m.self)?.id as string;
    await waitFor("B sees A online", async () => ((await getJson(b, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === A)?.state === "online");

    /** An agent the person starts in their own window on `server`, at work. */
    const launched = async (server: InboxServer, label: string) => {
      const folder = join(root, label);
      mkdirSync(folder, { recursive: true });
      Bun.spawnSync(["git", "init", "-q", folder]);
      Bun.spawnSync(["git", "-C", folder, "remote", "add", "origin", `https://github.com/person/${label}.git`]);
      const project = server.store.ensureProject({ name: label, root: folder });
      const sent = await windowPost(server, "/api/inbox/messages", { to: { launch: { agent: "conductor", project_id: project.id } }, body: "Read the README.", thread_name: label, idempotency_key: `start-${label}` });
      expect(sent.status).toBe(200);
      const threadId = ((await sent.json()) as { thread_id: string }).thread_id;
      const rootOf = () => server.store.thread(threadId)!.messages[0] as InboxMessage;
      await waitFor(`${label} started`, () => !!rootOf().launch, 20_000);
      return { threadId, launchId: rootOf().launch!.id, rootOf };
    };

    for (const [here, there, label] of [[a, b, "on-b"], [b, a, "on-a"]] as const) {
      const agent = await launched(there, label);
      const thereName = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((m) => !m.self)?.name as string;
      // Listed from the other computer, with its thread, its computer and the Stop the window offers.
      const find = async () => ((await command(here, ["list", "--all"])).json?.agents as Json[] | undefined)?.find((x) => x.id === agent.launchId);
      await waitFor(`${label} listed from the other computer`, async () => (await find())?.can?.includes("stop") === true, 30_000);
      expect(await find()).toMatchObject({ computer: thereName, thread: { id: agent.threadId, name: label }, project: label });

      // An agent's bare call through the forward (no caller, as `send_message` or a script would make it) stops nothing.
      const bare = await fetch(url(here, `/api/inbox/m/${there === b ? B : A}/launch/${agent.launchId}/stop`), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(bare.status).toBe(403);
      expect(agent.rootOf().launch?.stopped_by_person_at ?? agent.rootOf().launch?.stopped_by_coordinator_at ?? null).toBeNull();

      const cancels = fake.calls.filter((c) => c.path.endsWith("/cancel")).length;
      // One way as Codex, the other with an empty `by` (no sender at all): either way an agent's stop there, never the person's.
      const stopped = await command(here, ["stop", agent.launchId], there === b ? {} : ME);
      expect([stopped.code, stopped.stderr]).toEqual([0, ""]);
      expect(stopped.json).toMatchObject({ ok: true, agent: { id: agent.launchId, computer: thereName } });
      await waitFor(`${label} cancelled where it runs`, () => fake.calls.filter((c) => c.path.endsWith("/cancel")).length > cancels, 20_000);
      // The run line there reads as a stop by command, never the person's.
      await waitFor(`${label} recorded as by command`, () => agent.rootOf().launch?.stopped_by_command === true, 20_000);
      expect(agent.rootOf().launch?.stopped_by_person_at).toBeUndefined();
      const runThere = (await getJson(there, `/api/inbox/threads/${agent.threadId}`)).thread.run as Json | null;
      expect(runThere?.stopped_by_person ?? false).toBe(false);

      // A start by command on the other computer: marked as Codex's there, its first words say so, never the person's;
      // the same --key again starts nothing.
      const workspaces = () => fake.calls.filter((c) => c.method === "POST" && c.path === "/v0/workspaces").length;
      const startArgs = ["start", `Look at ${label}'s README.`, "--project", label, "--computer", there === b ? B : A, "--agent", "conductor", "--key", `start-by-codex-${label}`];
      const started = await command(here, startArgs);
      expect([started.code, started.stderr]).toEqual([0, ""]);
      const startedId = started.json?.thread?.id as string;
      const startedRoot = () => there.store.thread(startedId)!.messages[0] as InboxMessage;
      expect(startedRoot().coordinator_note).toMatchObject({ kind: "start", agent: true, name: "Codex", host: "codex" });
      await waitFor(`${label} started by command`, () => !!startedRoot().launch, 20_000);
      // This start's own first words, with the notice: the first round's notice alone let the second round count its
      // workspaces before this start had made one (the flaky count below).
      await waitFor(`${label}'s agent read whose words they are`, () => fake.calls.some((c) => JSON.stringify(c.body ?? "").includes(agentCommandNotice("Codex").slice(0, 40)) && JSON.stringify(c.body ?? "").includes(`Look at ${label}`)), 20_000);
      expect(inboxLastSent(there.store.thread(startedId)!.messages)).toBeNull();
      const made = workspaces();
      const again = await command(here, startArgs);
      expect([again.code, again.json?.thread?.id]).toEqual([0, startedId]);
      expect(there.store.thread(startedId)!.messages.filter((m) => m.launch)).toHaveLength(1);
      expect(workspaces()).toBe(made);
      // A sender that calls itself the person, by host or by name: the other computer names it for itself, never "You".
      const posing = await command(here, ["start", "Look again.", "--project", label, "--computer", there === b ? B : A, "--agent", "conductor", "--key", `posing-${label}`], { host: "The person", name: "You" });
      expect([posing.code, posing.stderr]).toEqual([0, ""]);
      expect((there.store.thread(posing.json?.thread?.id as string)!.messages[0] as InboxMessage).coordinator_note).toMatchObject({ kind: "start", agent: true, name: "An agent", host: null });
      // Its start runs to its first words before the next round counts workspaces (a late one made that count flaky).
      await waitFor(`${label}'s posing start reached its agent`, () => JSON.stringify(fake.calls.map((c) => c.body)).includes("Look again."), 20_000);
    }

    // On its own computer, a Stop whose request claims the person by every field and flag it could carry: by command all
    // the same, never "You stopped", and nothing that was refused before (a start there) opens.
    const own = await launched(a, "own");
    await waitFor("own listed", async () => ((await command(a, ["list", "--all"])).json?.agents as Json[] | undefined)?.find((x) => x.id === own.launchId)?.can?.includes("stop") === true, 30_000);
    const posingAll = { by: { person: true }, person: true, window: true, from_window: true, serverSession: a.serverSession };
    const viaCommand = localRouteFetch(a.port, 30_000);
    // An agent at work is never deleted by a command or a bare call, whatever it claims: only an ended one.
    for (const body of [posingAll, {}]) expect((await viaCommand(`/api/inbox/launch/${own.launchId}/delete`, { method: "POST", body: JSON.stringify(body) })).status).toBe(409);
    expect(own.rootOf().launch?.deleted_at ?? null).toBeNull();
    expect((await viaCommand(`/api/inbox/launch/${own.launchId}/stop`, { method: "POST", body: JSON.stringify(posingAll) })).status).toBe(200);
    await waitFor("stopped by command", () => own.rootOf().launch?.stopped_by_command === true, 20_000);
    expect(own.rootOf().launch?.stopped_by_person_at).toBeUndefined();
    // A press only a window makes (trust) stays refused, here and through the forward.
    expect((await viaCommand(`/api/inbox/launch/${own.launchId}/trust`, { method: "POST", body: JSON.stringify(posingAll) })).status).toBe(403);
    expect((await viaCommand(`/api/inbox/m/${B}/launch/launch_far/trust`, { method: "POST", body: JSON.stringify(posingAll) })).status).toBeGreaterThanOrEqual(400);

    // The person's Delete in A's window for B's agent at work comes through B's door as the person's and goes; an
    // agent's command or a bare call through the same door deletes nothing there.
    const farBusy = await launched(b, "far-busy");
    const farDelete = `/api/inbox/m/${B}/launch/${farBusy.launchId}/delete`;
    expect((await viaCommand(farDelete, { method: "POST", body: JSON.stringify({ by: ME, idempotency_key: "far-delete-by-codex" }) })).status).toBeGreaterThanOrEqual(400);
    expect((await fetch(url(a, farDelete), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBeGreaterThanOrEqual(400);
    expect(farBusy.rootOf().launch?.deleted_at ?? null).toBeNull();
    const pressed = await windowPost(a, farDelete, { idempotency_key: "far-delete-pressed" }); // the window keys a write to another machine (api.ts post)
    expect([pressed.status, await pressed.text()]).toEqual([200, expect.stringContaining('"ok":true')]);
    await waitFor("deleted on B", () => !!farBusy.rootOf().launch?.deleted_at, 20_000);

    // B away: a stop for its agent is refused now, and nothing waits in A's outbox to stop it later.
    const later = await launched(b, "later");
    await waitFor("listed on A with its Stop", async () => ((await command(a, ["list", "--all"])).json?.agents as Json[] | undefined)?.find((x) => x.id === later.launchId)?.can?.includes("stop") === true, 30_000);
    const listedBefore = await command(a, ["show", later.launchId]);
    expect(listedBefore.code).toBe(0);
    b.stop();
    await waitFor("B offline on A", async () => ((await getJson(a, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === B)?.state === "offline", 30_000);
    const away = await command(a, ["stop", later.launchId]);
    expect(away.code).toBe(1);
    expect(JSON.parse(away.stderr).error.code).toMatch(/machine_offline|agent_not_found/);
    expect(JSON.stringify(await getJson(a, "/api/inbox/outbox"))).not.toContain(later.launchId);
    const awayStart = await command(a, ["start", "Anything.", "--project", "later", "--computer", B, "--agent", "conductor", "--key", "start-while-away"]);
    expect(awayStart.code).toBe(1);
    expect(JSON.parse(awayStart.stderr).error.code).toMatch(/machine_offline|project_not_found|computer_not_found/);
    expect(JSON.stringify(await getJson(a, "/api/inbox/outbox"))).not.toContain("start-while-away");
  }, 180_000);
});

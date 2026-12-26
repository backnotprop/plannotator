/**
 * Starting an agent on boat (inbox-launch-start-in.ts, inbox-launch-boat-linked.ts), on a real sandboxed Inbox with the
 * fake boat linked in Settings → Cloud agents (tests/helpers/fake-boat.ts: made-up key, commands run in a folder per
 * machine) and no Codex of its own: the fake `codex` is only on the boat machines' PATH. What regresses if this fails:
 *
 *  - New message's "Starts in" offers boat only while boat is linked, for Claude Code and Codex, and Codex (not on this
 *    computer) starts on boat only;
 *  - a Send with `start_in: "boat"` from this computer's window, a paired phone's door, a linked computer's window, and
 *    a coordinator's `start --in boat` each makes a launch on boat whose agent gets its turn on a machine, never here;
 *  - Try again keeps the launch on boat;
 *  - with boat unlinked, a start there is refused in words that say how to link it, and nothing is written.
 */
import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import { INBOX_BRIDGE_POLL_PATH } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

type Json = Record<string, any>;

/** No real tailscale ever runs. */
const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

const restore: (() => void | Promise<void>)[] = [];
function setEnv(name: string, value: string | undefined) {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

interface Machine {
  name: string;
  data: string;
  server: InboxServer;
  id: string;
}
const at = (m: Machine) => `http://127.0.0.1:${m.server.port}`;
const getJson = async (m: Machine, path: string, headers: Record<string, string> = {}): Promise<Json> => (await (await fetch(`${at(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin", ...headers } })).json()) as Json;
/** A write as the window sends it: this Inbox's own Origin and page session. */
const windowPost = (m: Machine, path: string, body: Json) =>
  fetch(`${at(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(m), "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ serverSession: m.server.serverSession, ...body }) });

let keys = 0;
const send = (project: string, words: string, launch: Json = {}) => ({
  idempotency_key: `00000000-0000-4000-8000-${String(++keys).padStart(12, "0")}`,
  body: words,
  thread_name: words.slice(0, 30),
  to: { launch: { agent: "codex", project_id: project, ...launch } },
});

describe("starting Codex on boat, on a sandboxed Inbox with the fake boat linked", () => {
  let root: string;
  let fake: ReturnType<typeof installFakeCodexLaunch>;
  let boat: Awaited<ReturnType<typeof fakeBoat>>;
  /** The computer with boat linked, and a linked one without. */
  let studio: Machine;
  let laptop: Machine;
  let project: { id: string; root: string };

  /** boat's REST as cloud accounts and the fleet call it: the fake, plus the account and room reads it doesn't have. */
  let down = false;
  let switchOn = true;
  let holdCreate: Promise<void> | null = null;
  let holdCommands: Promise<void> | null = null;
  /** The commands `holdCommands` held. */
  let heldCommands = 0;
  const boatFetch = async (url: string, init: RequestInit) => {
    if (down) throw new Error("boat can't be reached");
    if (holdCommands && init.method === "POST" && url.endsWith("/commands")) (heldCommands++, await holdCommands);
    if (init.method === "POST" && url.endsWith("/sandboxes")) await holdCreate;
    const headers = { ...(init.headers as Record<string, string>) };
    if (headers.authorization) headers.Authorization = headers.authorization;
    if (headers.Authorization !== `Bearer ${FAKE_BOAT_KEY}`) return Response.json({ ok: false, code: "unauthorized", message: "unauthorized" }, { status: 401 });
    if (url === "https://boat.dev/api/v1/me") return Response.json({ ok: true, user: { login: "stand-in" } });
    if (url === "https://boat.dev/api/v1/limits") return Response.json({ ok: true, canStart: true });
    if (/\/usage\?/.test(url)) return Response.json({ dollars: 0 });
    return boat.fetch(url, { ...init, headers });
  };
  const link = (key: string | null) => windowPost(studio, "/api/inbox/cloud-accounts/boat", { key });

  /** The launch a thread got, on the computer that has it. */
  const launchOf = (threadId: string) => studio.server.store.message(threadId)!.launch!;
  /** The agent got its words on a boat machine (its cwd is in a machine's home), and its turn ended. */
  const homesSeen = new Set<string>();
  /** What an agent that got no turn, or does not rest after one, is at. */
  const stuck = (threadId: string, error: Error, run: Json | null) => {
      const dir = join(studio.data, "inbox", "launch", launchOf(threadId).id);
      const log = readdirSync(dir).filter((name) => name.endsWith(".log")).map((name) => readFileSync(join(dir, name), "utf8").slice(-1500));
      const last = boat.calls.slice(-12).map((c) => `${c.method} ${c.path} ${String(c.body?.command ?? "").slice(0, 70).replaceAll("\n", " ")}`);
      const m = boat.machines.get(JSON.parse(readFileSync(join(dir, "boat.json"), "utf8")).machine);
      const wrote = [...(m?.procs ?? [])].map(([id, p]) => ({ id, exit: p.exit, bytes: p.bytes, heard: p.heard.size, last: p.out.slice(-4).map((o) => `${o.type}@${o.at} ${o.data.toString().slice(-160)}`) }));
      throw new Error(`${error.message}: ${JSON.stringify({ now: new Date().toISOString(), wrote, streams: boat.openStreams(), left: existsSync(join(dir, "boat-process.json")) ? readFileSync(join(dir, "boat-process.json"), "utf8") : null, run, kept: existsSync(join(dir, "boat-process.json")), delivery: studio.server.store.message(threadId)?.delivery ?? null, log, last, rpc: fake.calls().slice(-8) }, null, 1)}`);
  };
  const answered = async (threadId: string, words: string) => {
    await waitFor(`the turn "${words}" on boat`, () => fake.turnTexts().some((text) => text.includes(words)), 20_000).catch(async (error) => stuck(threadId, error, (await getJson(studio, `/api/inbox/threads/${threadId}`)).run));
    const homes = [...homesSeen];
    const thread = fake.rpc("thread/start").find((call) => fake.turnTexts().length > 0 && call.params.cwd && homes.some((home) => realpathSync(call.params.cwd).startsWith(home)));
    expect(thread).toBeDefined();
    let run: Json | null = null;
    await waitFor(`${threadId} is idle after its turn`, async () => (run = (await getJson(studio, `/api/inbox/threads/${threadId}`)).run ?? null) === null, 20_000).catch((error) => stuck(threadId, error, run));
    expect(launchOf(threadId).boat).toBe(true);
    // Nothing of this computer ran it: every Codex started in a machine's home.
    for (const start of fake.starts()) expect(homes.some((home) => realpathSync(start.cwd).startsWith(home))).toBe(true);
  };

  const homeOf = (id: string) => {
    const { home } = boat.machines.get(id)!;
    homesSeen.add(realpathSync(home));
    return home;
  };
  const optionsOf = (name: string) => ({
    binaryPath: null,
    phones: true,
    tailscale,
    windowGraceMs: 200,
    ...(name === "Studio" ? { cloudAgents: () => switchOn, cloudAccountsFetch: boatFetch, boatOrigin: boat.origin, boatHome: homeOf } : {}),
  });

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-start-boat-")));
    restore.push(() => rmSync(root, { recursive: true, force: true }));
    // This computer has no Codex at all: only the boat machines do.
    const empty = join(root, "empty-bin");
    mkdirSync(empty);
    fake = installFakeCodexLaunch(join(root, "fake"));
    restore.push(() => {
      fake.endAll();
    });
    boat = await fakeBoat({ path: `${fake.bin}:/usr/bin:/bin` });
    restore.push(boat.stop);
    setEnv("PLANNOTATOR_TEST_SANDBOX", root);
    setEnv("PLANNOTATOR_TEST_LAUNCH_PATH", `${empty}:/usr/bin:/bin`);
    setEnv("PLANNOTATOR_EXPERIMENTAL", "coordinator");
    setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
    setEnv("PLANNOTATOR_INBOX_TAILSCALE", undefined);
    setEnv("HOME", join(root, "home"));
    const machines: Machine[] = [];
    for (const name of ["Studio", "Laptop"]) {
      const data = join(root, name.toLowerCase());
      mkdirSync(data);
      writeFileSync(join(data, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
      const server = await startInboxServer({ ...optionsOf(name), dataDir: data });
      restore.push(() => server.stop());
      const m = { name, data, server, id: "" };
      m.id = (await getJson(m, "/api/inbox/health")).inbox_id as string;
      machines.push(m);
    }
    [studio, laptop] = machines as [Machine, Machine];
    const folder = join(root, "ledger");
    mkdirSync(folder);
    const made = studio.server.store.ensureProject({ name: "ledger", root: folder });
    project = { id: made.id, root: folder };
    // Laptop links Studio, both ways.
    const offered = (await (await fetch(`${at(studio)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(`${at(laptop)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(studio), back: at(laptop) }) });
    expect(linked.status).toBe(201);
    await waitFor("Laptop reads Studio", async () => ((await getJson(laptop, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === studio.id)?.state === "online", 30_000);
  }, 120_000);

  afterAll(async () => {
    for (const undo of restore.splice(0).reverse()) await undo();
  });

  test("unlinked: Starts in has no boat, and a start there is refused in words that say how to link it; nothing is written", async () => {
    const block = (await getJson(studio, "/api/inbox/sessions?fresh=1")).launch as Json;
    expect(block.start_in.boat).toBeUndefined();
    // Codex isn't on this computer, so it isn't offered here at all.
    expect((block.agents as Json[]).some((a) => a.agent === "codex")).toBe(false);
    const threads = studio.server.store.listRows().length;
    const refused = await windowPost(studio, "/api/inbox/messages", send(project.id, "Never sent", { start_in: "boat" }));
    const body = (await refused.json()) as Json;
    expect(refused.status).toBe(409);
    expect(body.error).toContain("boat isn't linked on this computer. Link your boat account in Settings → Cloud agents");
    expect(studio.server.store.listRows().length).toBe(threads);
    expect(boat.machines.size).toBe(0);
  });

  test("linked: Starts in offers boat for Claude Code and Codex, and Codex, not on this computer, starts there only", async () => {
    expect((await link(FAKE_BOAT_KEY)).status).toBe(200);
    const block = (await getJson(studio, "/api/inbox/sessions?fresh=1")).launch as Json;
    expect(block.start_in.boat.agents.sort()).toEqual(["claude-code", "codex"]);
    expect(block.start_in.boat.only).toContain("codex");
    expect((block.agents as Json[]).some((a) => a.agent === "codex")).toBe(true);
    expect((block.not_ready ?? []).some((a: Json) => a.agent === "codex")).toBe(false);
    // Settings → Agents' "Start new agents in" offers it the same way.
    const settings = (await getJson(studio, "/api/inbox/launch/settings")).launch as Json;
    expect(settings.boat_here).toBe(true);
    expect(settings.boat_agents).toContain("codex");
  });

  test("New message in this computer's window: Codex starts on boat and answers", async () => {
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "From the window WIN1", { start_in: "boat" }));
    expect(sent.status).toBe(200);
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, "From the window WIN1");
  }, 40_000);

  test("New message with nothing picked: Codex, which only boat can run here, starts there too", async () => {
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Nothing picked PICK0"));
    expect(sent.status).toBe(200);
    await answered(((await sent.json()) as Json).thread_id, "Nothing picked PICK0");
  }, 40_000);

  test("a paired phone's door: Codex starts on boat and answers", async () => {
    const post = (path: string, body: unknown) => fetch(`${at(studio)}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const made = (await (await post("/api/inbox/pairing", {})).json()) as { offer: { code: string } };
    const { token } = (await (await post("/api/inbox/device/pair", { code: made.offer.code, name: "iPhone", platform: "ios" })).json()) as { token: string };
    // The phone reads the same Starts in.
    const block = (await getJson(studio, "/api/inbox/device/sessions", { Authorization: `Bearer ${token}` })).launch as Json;
    expect(block.start_in.boat.agents).toContain("codex");
    const sent = await fetch(`${at(studio)}/api/inbox/device/messages`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(send(project.id, "From the phone PHONE1", { start_in: "boat" })) });
    expect(sent.status).toBe(200);
    await answered(((await sent.json()) as Json).thread_id, "From the phone PHONE1");
  }, 40_000);

  test("a linked computer's window: Laptop starts Codex on Studio's boat, and it answers", async () => {
    // Laptop's window reads Studio's Starts in through the forward.
    const block = (await getJson(laptop, `/api/inbox/m/${studio.id}/sessions?fresh=1`)).launch as Json;
    expect(block.start_in.boat.agents).toContain("codex");
    const sent = await windowPost(laptop, `/api/inbox/m/${studio.id}/messages`, send(project.id, "From the laptop LAP1", { start_in: "boat" }));
    expect(sent.status).toBe(200);
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, "From the laptop LAP1");
    expect(launchOf(thread_id).from?.machine).toBe(laptop.id);
  }, 40_000);

  test("New coordinator never starts on boat: asked for, or as the only place its agent runs, nothing is written and no machine is made", async () => {
    const threads = studio.server.store.listRows().length;
    const machines = boat.machines.size;
    const asked = await windowPost(studio, "/api/inbox/messages", { ...send(project.id, "Coordinator BOATCO1", { start_in: "boat" }), coordinator: {} });
    expect(asked.status).toBe(422);
    expect(((await asked.json()) as Json).error).toContain("A coordinator runs on a computer, not on boat.");
    const unpicked = await windowPost(studio, "/api/inbox/messages", { ...send(project.id, "Coordinator BOATCO2"), coordinator: {} });
    expect(unpicked.ok).toBe(false);
    expect(studio.server.store.listRows().length).toBe(threads);
    expect(boat.machines.size).toBe(machines);
    expect(fake.turnTexts().some((text) => /BOATCO/.test(text))).toBe(false);
  });

  test("all of it together: the code as it is here, the agent's own message with a file of its machine, and its work back in the folder", async () => {
    const repo = join(root, "shop");
    mkdirSync(repo);
    const git = (cwd: string, script: string) => {
      const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { PATH: "/usr/bin:/bin", HOME: root } });
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      return run.stdout.toString().trim();
    };
    git(repo, "git init -q -b main && git config user.name Dana && git config user.email dana@shop.invalid && git remote add origin git@git.acme.invalid:acme/shop.git && echo one > a.txt && git add -A && git commit -qm base && echo two > a.txt && echo KEY=1 > .env");
    const shop = studio.server.store.ensureProject({ name: "shop", root: repo });
    const sent = await windowPost(studio, "/api/inbox/messages", send(shop.id, "All together TOGETHER1", { start_in: "boat" }));
    expect(sent.status).toBe(200);
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, "All together TOGETHER1");
    const id = launchOf(thread_id).id;
    const machine = JSON.parse(readFileSync(join(studio.data, "inbox", "launch", id, "boat.json"), "utf8")).machine as string;
    const there = join(boat.machines.get(machine)!.home, "shop");
    expect(readFileSync(join(there, "a.txt"), "utf8")).toBe("two\n");
    expect(existsSync(join(there, ".env"))).toBe(false);
    expect(git(there, "git remote get-url origin && git config user.email")).toBe("https://git.acme.invalid/acme/shop.git\ndana@shop.invalid");
    // The person started it: it works in their folder, on their branch.
    expect(launchOf(thread_id).boat_branch).toBeUndefined();

    // Its work, and a message of its own with a file that is only there.
    git(there, "echo three > b.txt && git add b.txt && git commit -qm 'Add b' && echo notes > notes.md");
    const reply = `TOOL:${JSON.stringify({ name: "send_message", arguments: { reply_to: thread_id, body: "My notes.", attachments: ["notes.md"] } })}`;
    expect((await windowPost(studio, `/api/inbox/messages/${thread_id}/reply`, { words: reply, idempotency_key: "together-2" })).status).toBe(200);
    const mine = await waitFor("its own message", async () => ((await getJson(studio, `/api/inbox/threads/${thread_id}`)).thread.messages as Json[]).find((m) => m.body === "My notes."), 30_000);
    expect(mine.author).toMatchObject({ kind: "agent", host: "codex" });
    expect(mine.attachments.map((a: Json) => a.name)).toEqual(["notes.md"]);
    await waitFor("its work is here", () => existsSync(join(repo, "b.txt")) && existsSync(join(repo, "notes.md")), 20_000);
    await waitFor("its commit is here as it made it", () => git(repo, "git rev-parse HEAD") === git(there, "git rev-parse HEAD"), 10_000);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("two\n");
    expect(readFileSync(join(repo, ".env"), "utf8")).toBe("KEY=1\n");
    // Where it runs, for the badge and the machine graph.
    const groups = (await getJson(studio, "/api/inbox/threads?machines=1")).agents as Json[];
    expect(groups.flatMap((g) => [...g.agents, ...(g.past_cap ?? [])]).find((a) => a.launch?.id === id)?.boat).toEqual({ machine });

    // Its thread deleted: what it did last comes back, and its machine, which no one could reach any more, goes.
    git(there, "echo four > c.txt");
    expect((await windowPost(studio, `/api/inbox/threads/${thread_id}/delete`, {})).status).toBe(200);
    await waitFor("its machine is gone", () => !boat.machines.has(machine), 20_000);
    expect(readFileSync(join(repo, "c.txt"), "utf8")).toBe("four\n");
  }, 90_000);

  test("a coordinator's start --in boat: Codex starts on boat and answers; a kind boat doesn't run, or boat unlinked, is refused with why", async () => {
    // A running chat (a Claude Code session the bridge knows) made a coordinator.
    const COORDINATOR = "ses-coordinator";
    const bridge = { "Content-Type": "application/json", Authorization: `Bearer ${studio.server.token}` };
    await fetch(`${at(studio)}${INBOX_BRIDGE_POLL_PATH}`, { method: "POST", headers: bridge, body: JSON.stringify({ session: COORDINATOR, host: "claude-code", project_path: project.root, waitMs: 0 }) });
    const { message: chat } = studio.server.store.startPersonThread({ project_id: project.id, body: "Keep the ledger moving.", to: { host: "claude-code", session: COORDINATOR }, idempotency_key: "chat" });
    expect((await windowPost(studio, "/api/inbox/coordinators", { thread_id: chat.id, name: "Ledger" })).status).toBe(200);
    const command = async (body: Json) => {
      const res = await fetch(`${at(studio)}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session: COORDINATOR }, ...body }) });
      return { status: res.status, json: (await res.json()) as Json };
    };
    const git = (cwd: string, script: string) => {
      const run = Bun.spawnSync(["bash", "-c", script], { cwd, env: { PATH: "/usr/bin:/bin", HOME: root } });
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      return run.stdout.toString().trim();
    };
    git(project.root, "git init -q -b main && git config user.name Dana && git config user.email dana@ledger.invalid && echo one > a.txt && git add -A && git commit -qm base && echo loose > somebodys.txt");
    const started = await command({ verb: "start", agent: "codex", project: "ledger", name: "Rounding", body: "From the coordinator COORD1", in: "boat" });
    expect(started.status).toBe(200);
    const thread = started.json.json.thread as string;
    await answered(thread, "From the coordinator COORD1");
    // On a branch of its own, which it was told of with its first words, without what others left uncommitted.
    const { id, boat_branch: branch } = launchOf(thread);
    expect(branch).toMatch(/^boat-rounding-[a-z0-9]{4}$/);
    expect(started.json.json.branch).toBe(branch);
    // The answer says which commit it starts from; another one can be named, and one nobody has starts nothing.
    const base = git(project.root, "git rev-parse HEAD").slice(0, 10);
    expect(started.json.text).toContain(`It starts from ${base}, the checkout's last commit.`);
    const threads = studio.server.store.listRows().length;
    const nowhere = await command({ verb: "start", agent: "codex", project: "ledger", name: "Nope", body: "Never", in: "boat", from: "nowhere" });
    expect(nowhere.json.error).toContain("no branch or commit nowhere");
    const option = await command({ verb: "start", agent: "codex", project: "ledger", name: "Nope", body: "Never", in: "boat", from: "--upload-pack=x" });
    expect(option.json.error).toContain("no branch or commit --upload-pack=x");
    expect(studio.server.store.listRows().length).toBe(threads);
    expect(fake.turnTexts().find((text) => text.includes("COORD1"))).toContain(`\`${branch}\``);
    const there = join(boat.machines.get(JSON.parse(readFileSync(join(studio.data, "inbox", "launch", id, "boat.json"), "utf8")).machine)!.home, "ledger");
    expect(git(there, "git symbolic-ref --short HEAD && ls")).toBe(`${branch}\na.txt`);
    // Its commit comes back as that branch after a turn; the checkout is as it was.
    git(there, "echo two > a.txt && git commit -qam 'Round to cents'");
    expect((await windowPost(studio, `/api/inbox/messages/${thread}/reply`, { words: "Go on COORD2", idempotency_key: "coord-2" })).status).toBe(200);
    await waitFor("its commit is on its branch", () => git(project.root, "git for-each-ref --format='%(refname:short) %(subject)' 'refs/heads/boat-*'") === `${branch} Round to cents`, 20_000);
    expect(git(project.root, "git symbolic-ref --short HEAD && git status --porcelain && cat a.txt")).toBe("main\n?? somebodys.txt\none");
    // A kind boat doesn't run is refused with why, before anything is written.
    const pi = await command({ verb: "start", agent: "pi", project: "ledger", name: "Nope", body: "Never", in: "boat" });
    expect(pi.json.error).toContain("can't run on boat");
    // Unlinked: refused, saying how to link it.
    expect((await link(null)).status).toBe(200);
    const unlinked = await command({ verb: "start", agent: "codex", project: "ledger", name: "Nope", body: "Never", in: "boat" });
    expect(unlinked.json.error).toContain("Settings → Cloud agents");
    expect((await link(FAKE_BOAT_KEY)).status).toBe(200);
  }, 60_000);

  test("a coordinator looks up how an agent on boat is, here and from a linked computer, and boat is asked once for all machines, only then", async () => {
    const coordinatorOn = async (m: Machine) => {
      const session = `ses-facts-${m.name}`;
      const folder = m.server.store.ensureProject({ name: `facts-${m.name}`, root: m.data });
      await fetch(`${at(m)}${INBOX_BRIDGE_POLL_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${m.server.token}` }, body: JSON.stringify({ session, host: "claude-code", project_path: m.data, waitMs: 0 }) });
      const { message: chat } = m.server.store.startPersonThread({ project_id: folder.id, body: "Watch them.", to: { host: "claude-code", session }, idempotency_key: `facts-${m.name}` });
      expect((await windowPost(m, "/api/inbox/coordinators", { thread_id: chat.id, name: `Facts ${m.name}` })).status).toBe(200);
      return async (body: Json) => {
        const res = await fetch(`${at(m)}/api/inbox/coordinator`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: "claude-code", session }, ...body }) });
        return { status: res.status, ...((await res.json()) as { text: string; json: Json }) };
      };
    };
    const [here, there] = [await coordinatorOn(studio), await coordinatorOn(laptop)];
    const { thread: thread_id } = (await here({ verb: "start", agent: "codex", project: "ledger", name: "Facts", body: "Say how you are FACTS1", in: "boat" })).json;
    await answered(thread_id, "FACTS1");
    await waitFor("it may sleep", () => boat.machines.get(JSON.parse(readFileSync(join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat.json"), "utf8")).machine)!.ttlSeconds === 600, 10_000);
    await waitFor("Laptop knows the thread", async () => (await there({ verb: "follow", threads: [thread_id] })).status === 200, 20_000);
    // The coordinators' own watches read their threads all the while: that asks boat nothing.
    const calls = boat.calls.length;
    await Bun.sleep(2_500);
    expect(boat.calls.length).toBe(calls);
    for (const show of [() => here({ verb: "show", thread: thread_id, any: true }), () => there({ verb: "show", thread: thread_id })]) {
      const shown = await waitFor("its state", async () => {
        const one = await show();
        return one.status === 200 && one.json.cloud ? one : null;
      }, 20_000);
      expect(shown.json.cloud).toMatchObject({ machine: { state: "awake" }, conversation: { tokens: 68_000, window: 272_000 }, cost: { dollars: 0.42 } });
      expect(shown.text).toContain("machine cost: $0.42 since 2026-12-01");
      expect(shown.text).toContain("conversation: 25% full, 68,000 of 272,000 tokens");
      expect(shown.text).toContain("machine: awake");
    }
    const rows = (await here({ verb: "list" })).text.split("\n").filter((line) => line.includes(thread_id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEndWith(" · 25%, $0.42");
    // One request for every machine, whoever looked and however often, and no other: Laptop's follow before was no look.
    expect(boat.calls.filter((c) => c.path.includes("include=cost"))).toHaveLength(1);
    expect(boat.calls.length - calls).toBe(1);
    // `agent` is about this one: its machine is asked how busy it is, once for two in a row. Laptop's own agent on Studio's boat too.
    const asked = () => boat.calls.filter((c) => c.path.includes("/metrics")).length;
    const load = "machine load: memory 31% of 7.8 GB, disk 18% of 50 GB, processor 13%";
    for (let i = 0; i < 2; i++) {
      const { text } = await here({ verb: "agent", thread: thread_id });
      expect(text).toContain(load);
      expect(text).toContain('"python3" (processor 48%, 1.9 GB)');
    }
    expect(asked()).toBe(1);
    const begun = await there({ verb: "start", agent: "codex", computer: studio.id, project: "ledger", name: "Facts there", body: "Say how you are FACTS2", in: "boat" });
    const far = begun.json.thread;
    await answered(far, "FACTS2");
    expect((await there({ verb: "agent", thread: far })).text).toContain(load);
    expect(asked()).toBe(2);
    // The window's own list says how full it is, as of an agent here.
    const agent = ((await getJson(studio, "/api/inbox/threads")).agents as Json[]).flatMap((g) => g.agents as Json[]).find((a) => a.launch?.thread_id === thread_id);
    expect(agent?.context).toBe(25);
  }, 90_000);

  test("Try again after a failed start goes to boat again", async () => {
    // Codex isn't there on the machine either: the start fails, and its line offers Try again.
    fake.set({ gone: true });
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Again AGAIN1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await waitFor("the start failed", async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state === "failed", 20_000);
    fake.set({ gone: false });
    const id = launchOf(thread_id).id;
    expect((await windowPost(studio, `/api/inbox/launch/${id}/retry`, {})).status).toBe(200);
    await answered(thread_id, "Again AGAIN1");
    expect(JSON.parse(readFileSync(join(studio.data, "inbox", "launch", id, "boat.json"), "utf8")).machine).toMatch(/^bx_/);
  }, 40_000);

  test("the Inbox restarts while a start is still under way: it goes on by itself, on the same machine, once", async () => {
    // The machine is up, and copying the project to it takes long.
    holdCommands = new Promise(() => {});
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Cut off CUT1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    const id = launchOf(thread_id).id;
    const place = join(studio.data, "inbox", "launch", id, "boat.json");
    // The first command on it hangs, so the Inbox that stops here never goes on, as a process that ended.
    await waitFor("its machine is up and being made ready", () => existsSync(place) && heldCommands > 0, 20_000);
    const machine = JSON.parse(readFileSync(place, "utf8")).machine as string;
    expect(fake.turnTexts().some((text) => text.includes("CUT1"))).toBe(false);
    await studio.server.stop();
    holdCommands = null;
    const server = await startInboxServer({ ...optionsOf("Studio"), dataDir: studio.data });
    restore.push(() => server.stop());
    studio.server = server;
    await answered(thread_id, "Cut off CUT1");
    expect(JSON.parse(readFileSync(place, "utf8")).machine).toBe(machine);
    await Bun.sleep(2_500);
    expect(fake.turnTexts().filter((text) => text.includes("CUT1"))).toHaveLength(1);
    expect(readFileSync(join(studio.data, "inbox", "launch", id, "start.log"), "utf8").split("it starts again")).toHaveLength(2);
  }, 60_000);

  test("starts cut off before, once boat is linked: the one its thread waits for goes on, not one in an archived thread or one another agent took over from", async () => {
    const { store } = studio.server;
    const cut = (id: string, more: Json = {}) => ({ id, agent: "codex" as const, session_ref: null, folder: project.root, scratch: false, boat: true as const, started_at: new Date(Date.now() - 60_000).toISOString(), ...more });
    const thread = (words: string, launch?: ReturnType<typeof cut>) =>
      store.startPersonThread({ project_id: project.id, body: words, to: { host: "codex", session: launch ? `launch:${launch.id}` : "ses_ended" }, idempotency_key: words, ...(launch ? { launch } : {}) }).message.id;
    const reply = (to: string, words: string, launch: ReturnType<typeof cut>) => store.sendReply(to, { words, idempotency_key: words, to: { host: "codex", session: `launch:${launch.id}` }, launch, took_over: true });

    expect((await link(null)).status).toBe(200);
    thread("Waits WAITS1", cut("lch_waits"));
    const archived = thread("An old thread");
    reply(archived, "Archived ARCHIVED1", cut("lch_archived"));
    expect((await windowPost(studio, `/api/inbox/messages/${archived}/resolve`, { resolved: true })).status).toBe(200);
    const taken = thread("Taken TAKEN1", cut("lch_taken"));
    reply(taken, "Another one ANOTHER1", cut("lch_another", { error: { code: "failed", text: "Not here.", at: new Date().toISOString() } }));
    await studio.server.stop();
    const server = await startInboxServer({ ...optionsOf("Studio"), dataDir: studio.data });
    restore.push(() => server.stop());
    studio.server = server;
    expect((await link(FAKE_BOAT_KEY)).status).toBe(200);
    await waitFor("the one that waits goes on", () => fake.turnTexts().some((text) => text.includes("WAITS1")), 20_000);
    await Bun.sleep(2_500);
    expect(fake.turnTexts().filter((text) => /ARCHIVED1|TAKEN1|ANOTHER1/.test(text))).toEqual([]);
    for (const id of ["lch_archived", "lch_taken", "lch_another"]) expect(existsSync(join(studio.data, "inbox", "launch", id, "boat.json"))).toBe(false);
  }, 60_000);

  test("the Inbox restarts in the middle of a turn: the same turn ends in the new one, on the same machine and process", async () => {
    fake.set({ turnMs: 4_000 });
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Across a restart RESTART1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await waitFor("it works", async () => fake.turnTexts().some((text) => text.includes("RESTART1")) && (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state === "working", 20_000);
    const starts = fake.starts().length;
    const kept = join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat-process.json");
    expect(existsSync(kept)).toBe(true);
    await studio.server.stop();
    const server = await startInboxServer({ ...optionsOf("Studio"), dataDir: studio.data });
    restore.push(() => server.stop());
    studio.server = server;
    expect((await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state).toBe("working");
    await waitFor("its turn ends", async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run == null, 20_000);
    expect(existsSync(kept)).toBe(false);
    expect(fake.starts()).toHaveLength(starts);
    expect(fake.turnTexts().filter((text) => text.includes("RESTART1"))).toHaveLength(1);
    fake.set({ turnMs: 200 });
  }, 60_000);

  for (const from of ["this computer", "a linked computer"] as const) test(`the agent asks, the person answers from ${from}: the answer reaches it, with no Codex on this computer at all`, async () => {
    // Laptop's window goes to Studio's thread through the forward.
    const [at, base, n] = from === "this computer" ? [studio, "/api/inbox", 1] : [laptop, `/api/inbox/m/${studio.id}`, 2];
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, `Ask me ASKS${n}`, { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, `Ask me ASKS${n}`);
    const question = ["The header:", "", ":::question", `Which colour ${n}?`, "", "- [ ] Red", "- [ ] Blue", ":::"].join("\n");
    const words = `TOOL:${JSON.stringify({ name: "send_message", arguments: { reply_to: thread_id, body: question } })}`;
    expect((await windowPost(studio, `/api/inbox/messages/${thread_id}/reply`, { words, idempotency_key: `asks-${n}` })).status).toBe(200);
    const messages = async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).thread.messages as Json[];
    const card = await waitFor("the question", async () => (await messages()).find((m) => m.body.startsWith("The header:") && m.questions?.length), 20_000);
    const q = card.questions[0];
    const answer = { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Blue"] };
    const picked = (await (await windowPost(at, `${base}/messages/${card.id}/picks`, { unsent_only: true, questions: [{ key: q.key, revision: q.revision, answer }], idempotency_key: `asks-pick-${n}` })).json()) as Json;
    const revision = picked.questions.find((one: Json) => one.key === q.key).revision;
    // As the window sends it: no words, and how far the person has read.
    const { cursor } = (await getJson(at, `${base}/threads/${thread_id}`)) as Json;
    const answeredIt = await windowPost(at, `${base}/messages/${card.id}/reply`, { words: "", seen_through_seq: cursor, questions: [{ key: q.key, revision }], idempotency_key: `asks-answer-${n}` });
    expect([answeredIt.status, await answeredIt.text()]).toEqual([200, expect.any(String)]);
    await waitFor("the answer reaches it", () => fake.turnTexts().some((text) => text.includes(`Which colour ${n}?`) && text.includes("Blue") && !text.includes("TOOL:")), 20_000);
  }, 60_000);

  test("boat is unlinked while a turn runs, and the Inbox restarts: linked again, that turn is followed to its end", async () => {
    fake.set({ turnMs: 6_000 });
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Unlinked on the way UNLINK1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    const runOf = async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run as Json | null;
    await waitFor("it works", async () => fake.turnTexts().some((text) => text.includes("UNLINK1")) && (await runOf())?.state === "working", 20_000);
    const starts = fake.starts().length;
    expect((await link(null)).status).toBe(200);
    await studio.server.stop();
    const server = await startInboxServer({ ...optionsOf("Studio"), dataDir: studio.data });
    restore.push(() => server.stop());
    studio.server = server;
    await Bun.sleep(500);
    expect((await link(FAKE_BOAT_KEY)).status).toBe(200);
    await waitFor("it is seen at work again", async () => (await runOf())?.state === "working", 10_000);
    await waitFor("its turn ends", async () => (await runOf()) === null, 20_000);
    expect(fake.starts()).toHaveLength(starts);
    expect(fake.turnTexts().filter((text) => text.includes("UNLINK1"))).toHaveLength(1);
    await waitFor("nothing is owed", () => !existsSync(join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat-owed")), 10_000);
    fake.set({ turnMs: 200 });
  }, 60_000);

  test("a start that failed does not keep its machine up", async () => {
    fake.set({ gone: true });
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Fails FAILS1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await waitFor("the start failed", async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state === "failed", 20_000);
    fake.set({ gone: false });
    const { machine } = JSON.parse(readFileSync(join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat.json"), "utf8"));
    await waitFor("it may sleep", () => boat.machines.get(machine)!.ttlSeconds === 600, 10_000);
  }, 60_000);

  test("the thread says which files stayed here, as the agent's own quiet note", async () => {
    const folder = join(root, "keeps");
    mkdirSync(folder);
    writeFileSync(join(folder, ".env"), "KEY=made-up\n");
    const kept = studio.server.store.ensureProject({ name: "keeps", root: folder });
    const sent = await windowPost(studio, "/api/inbox/messages", send(kept.id, "With a secret STAYS1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, "With a secret STAYS1");
    const notes = ((await getJson(studio, `/api/inbox/threads/${thread_id}`)).thread.messages as Json[]).filter((m) => m.body.includes("stayed on this computer"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ launch_note: true, author: { kind: "agent", host: "codex", session: launchOf(thread_id).session_ref } });
    expect(notes[0]!.body).toContain("`.env`");
  }, 40_000);

  test("the switch turned off again: boat is named nowhere, and nothing stays connected to it", async () => {
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Running RUN1", { start_in: "boat" }));
    await answered(((await sent.json()) as Json).thread_id, "Running RUN1");
    expect((await windowPost(studio, "/api/inbox/launch/settings", { start_in: "boat" })).status).toBe(200);
    expect(boat.openStreams()).toBeGreaterThan(0);
    switchOn = false;
    try {
      expect(JSON.stringify((await getJson(studio, "/api/inbox/launch/settings")).launch)).not.toMatch(/"boat/);
      expect(JSON.stringify(((await getJson(studio, "/api/inbox/sessions?fresh=1")).launch as Json).start_in)).not.toMatch(/"boat/);
      await waitFor("nothing is open to boat", () => boat.openStreams() === 0, 40_000);
    } finally {
      switchOn = true;
      expect((await windowPost(studio, "/api/inbox/launch/settings", { start_in: "inbox" })).status).toBe(200);
    }
  }, 60_000);

  test("a message written while the switch is off starts nothing, and goes in by itself once it is on again", async () => {
    const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, "Before OFF1", { start_in: "boat" }));
    const { thread_id } = (await sent.json()) as Json;
    await answered(thread_id, "Before OFF1");
    const machine = JSON.parse(readFileSync(join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat.json"), "utf8")).machine as string;
    // A reply starts it again only past the minute its own start had.
    await Bun.sleep(INBOX_RUN_START_GRACE_MS + 1_000);
    switchOn = false;
    try {
      boat.sleepLost(machine);
      await waitFor("nothing is open to boat", () => boat.openStreams() === 0, 40_000);
      expect((await windowPost(studio, `/api/inbox/messages/${thread_id}/reply`, { words: "While off OFF2", idempotency_key: "off-2" })).status).toBe(200);
      await waitFor("its line says so", async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state === "failed", 20_000);
      expect(boat.machines.get(machine)!.state).toBe("archived");
    } finally {
      switchOn = true;
    }
    await waitFor("it went in", () => fake.turnTexts().some((text) => text.includes("OFF2")), 30_000);
  }, 180_000);

  test("a linked computer's thread whose Codex lost its conversation: a new one starts in it, reads the thread first, and gets each reply once", async () => {
    const forward = `/api/inbox/m/${studio.id}`;
    const { thread_id } = (await (await windowPost(laptop, `${forward}/messages`, send(project.id, "Before it is lost LOST1", { start_in: "boat" }))).json()) as Json;
    await answered(thread_id, "Before it is lost LOST1");
    const old = launchOf(thread_id).session_ref!;
    const machine = JSON.parse(readFileSync(join(studio.data, "inbox", "launch", launchOf(thread_id).id, "boat.json"), "utf8")).machine as string;
    await Bun.sleep(INBOX_RUN_START_GRACE_MS + 1_000);
    fake.set({ noThread: true });
    try {
      boat.sleepLost(machine);
      for (const [key, words] of [["lost-2", "To the next LOST2"], ["lost-3", "And this LOST3"]]) {
        const { cursor } = await getJson(laptop, `${forward}/threads/${thread_id}`);
        const sent = await windowPost(laptop, `${forward}/messages/${thread_id}/reply`, { words, questions: [], seen_through_seq: cursor, idempotency_key: key });
        expect([200, 202]).toContain(sent.status);
      }
      // Well inside a minute: the delivery's own failed try is no start under way.
      const told = (word: string) => fake.turnTexts().filter((text) => text.includes(word));
      await waitFor("both went in", () => told("LOST2").length > 0 && told("LOST3").length > 0, 30_000);
      expect([told("LOST2").length, told("LOST3").length]).toEqual([1, 1]);
      expect(told("LOST2")[0]).toContain("you have not seen it. Read it first with read_thread");
      const all = fake.turnTexts().join("\n");
      expect(all.indexOf("LOST2")).toBeLessThan(all.indexOf("LOST3"));
      expect(launchOf(thread_id).session_ref).not.toBe(old);
      expect(launchOf(thread_id).lost_sessions).toEqual([old]);
    } finally {
      fake.set({});
    }
  }, 180_000);

  // A machine whose thread is gone costs the person money and no window shows it.
  describe("a deleted thread leaves no machine on the account", () => {
    const machineOf = (launch: string): string | null => {
      const file = join(studio.data, "inbox", "launch", launch, "boat.json");
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).machine as string) : null;
    };
    const begin = async (words: string) => {
      const sent = await windowPost(studio, "/api/inbox/messages", send(project.id, words, { start_in: "boat" }));
      const { thread_id } = (await sent.json()) as Json;
      return { thread: thread_id as string, launch: launchOf(thread_id).id };
    };
    const atRest = async (words: string) => {
      const one = await begin(words);
      await answered(one.thread, words);
      return { ...one, machine: machineOf(one.launch)! };
    };
    const remove = async (thread: string) => expect((await windowPost(studio, `/api/inbox/threads/${thread}/delete`, {})).status).toBe(200);
    const creates = () => boat.calls.filter((c) => c.method === "POST" && c.path === "/sandboxes").length;
    const gone = async (one: { launch: string; machine: string }) => {
      await waitFor("its machine is gone", () => !boat.machines.has(one.machine), 25_000);
      await waitFor("nothing of it is kept", () => !existsSync(join(studio.data, "inbox", "launch", one.launch)), 10_000);
    };
    const restart = async (whileOff: () => unknown = () => {}) => {
      await studio.server.stop();
      await whileOff();
      const server = await startInboxServer({ ...optionsOf("Studio"), dataDir: studio.data });
      restore.push(() => server.stop());
      studio.server = server;
    };

    test("deleted from a linked computer", async () => {
      const one = await atRest("Gone from the laptop GONE1");
      expect((await windowPost(laptop, `/api/inbox/m/${studio.id}/threads/${one.thread}/delete`, { idempotency_key: "gone-laptop-1" })).status).toBe(200);
      await gone(one);
    }, 60_000);

    test("deleted from a linked computer while this Inbox is off: it goes once the Inbox is back", async () => {
      const one = await atRest("Gone from the laptop, off GONE0");
      await restart(async () => expect((await windowPost(laptop, `/api/inbox/m/${studio.id}/threads/${one.thread}/delete`, { idempotency_key: "gone-laptop-2" })).status).toBe(202));
      await gone(one);
    }, 90_000);

    test("deleted while its machine sleeps: it is not woken for that", async () => {
      const one = await atRest("Gone asleep GONE2");
      boat.sleep(one.machine);
      const before = boat.calls.length;
      await remove(one.thread);
      await gone(one);
      expect(boat.calls.slice(before).filter((c) => c.path.endsWith("/resume"))).toEqual([]);
    }, 60_000);

    test("deleted while it works: its machine goes and no other is made", async () => {
      fake.set({ turnMs: 15_000 });
      const one = await begin("Gone at work GONE3");
      await waitFor("it works", async () => (await getJson(studio, `/api/inbox/threads/${one.thread}`)).run?.state === "working", 20_000);
      const machine = machineOf(one.launch)!;
      const made = creates();
      await remove(one.thread);
      await gone({ ...one, machine });
      await Bun.sleep(1_500);
      expect(creates()).toBe(made);
      fake.set({ turnMs: 200 });
    }, 60_000);

    test("deleted while its machine is being made", async () => {
      const held = Promise.withResolvers<void>();
      holdCreate = held.promise;
      const before = new Set(boat.machines.keys());
      const one = await begin("Gone before it was made GONE4");
      await Bun.sleep(300);
      await remove(one.thread);
      const made = creates();
      holdCreate = null;
      held.resolve();
      await waitFor("boat made it", () => creates() > made, 10_000);
      await waitFor("it is gone again", () => [...boat.machines.keys()].every((id) => before.has(id)), 20_000);
      await waitFor("nothing of it is kept", () => !existsSync(join(studio.data, "inbox", "launch", one.launch)), 10_000);
      expect(fake.turnTexts().some((text) => text.includes("GONE4"))).toBe(false);
    }, 60_000);

    test("an agent that never started", async () => {
      fake.set({ gone: true });
      const one = await begin("Gone, never started GONE5");
      await waitFor("the start failed", async () => (await getJson(studio, `/api/inbox/threads/${one.thread}`)).run?.state === "failed", 20_000);
      fake.set({ gone: false });
      const machine = machineOf(one.launch)!;
      expect(boat.machines.has(machine)).toBe(true);
      await remove(one.thread);
      await gone({ ...one, machine });
    }, 60_000);

    test("deleted while boat can't be reached: it goes once boat answers, also in the next Inbox", async () => {
      const [one, two] = [await atRest("Gone out of reach GONE6"), await atRest("Gone out of reach GONE7")];
      down = true;
      await remove(one.thread);
      await Bun.sleep(1_000);
      expect(boat.machines.has(one.machine)).toBe(true);
      down = false;
      await gone(one);
      down = true;
      await remove(two.thread);
      await Bun.sleep(1_000);
      await restart(() => (down = false));
      await gone(two);
    }, 120_000);

    test("deleted while boat is unlinked: it goes when the account is linked again", async () => {
      const one = await atRest("Gone unlinked GONE8");
      expect((await link(null)).status).toBe(200);
      await restart();
      await remove(one.thread);
      await Bun.sleep(500);
      expect(boat.machines.has(one.machine)).toBe(true);
      expect((await link(FAKE_BOAT_KEY)).status).toBe(200);
      await gone(one);
    }, 60_000);

    test("its folder is out of reach: the machine goes, a thread of its own says where the work is, and it goes in later", async () => {
      const folder = join(root, "drive");
      mkdirSync(folder);
      writeFileSync(join(folder, "a.txt"), "a\n");
      const drive = studio.server.store.ensureProject({ name: "drive", root: folder });
      const sent = await windowPost(studio, "/api/inbox/messages", send(drive.id, "On a drive GONE10", { start_in: "boat" }));
      const { thread_id } = (await sent.json()) as Json;
      await answered(thread_id, "On a drive GONE10");
      const one = { thread: thread_id as string, launch: launchOf(thread_id).id };
      const machine = machineOf(one.launch)!;
      fake.set({ turnMs: 3_000 });
      await windowPost(studio, `/api/inbox/messages/${thread_id}/reply`, { words: "Work on GONE11", idempotency_key: "gone-11" });
      await waitFor("it works", async () => (await getJson(studio, `/api/inbox/threads/${thread_id}`)).run?.state === "working", 20_000);
      writeFileSync(join(boat.machines.get(machine)!.home, "drive", "work.txt"), "work\n");
      renameSync(folder, `${folder}-unplugged`);
      await remove(one.thread);
      await waitFor("its machine is gone", () => !boat.machines.has(machine), 25_000);
      const told = () => studio.server.store.listRows({ projectId: drive.id }).map((row) => studio.server.store.message(row.thread_id)!).find((m) => m.body.includes("is on this computer"));
      await waitFor("the person is told", () => !!told(), 10_000);
      expect(told()!.subject).toBe("Work of a deleted agent on boat");
      renameSync(`${folder}-unplugged`, folder);
      await restart();
      await waitFor("its work is in the folder", () => existsSync(join(folder, "work.txt")), 25_000);
      fake.set({ turnMs: 200 });
    }, 120_000);

    test("an Inbox that went off before it could let the machine go", async () => {
      const one = await atRest("Gone while off GONE9");
      await restart(() => {
        InboxStore.open(studio.data).deleteThread(one.thread);
      });
      await gone(one);
    }, 60_000);
  });
});

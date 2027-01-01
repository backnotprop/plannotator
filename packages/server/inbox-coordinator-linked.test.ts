/**
 * A coordinator's agents on a linked computer (inbox-coordinator-linked.ts), end to end on two real Inboxes linked both
 * ways, as inbox-remote-launch.test.ts builds them: each in its own scratch home, finding only its own fake `claude`.
 * Every proof runs both ways. The coordinator's commands are posted to its own Inbox as its agent's shell posts them.
 */
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "bun:test";
import { InboxPlaces } from "@plannotator/shared/inbox/inboxes";
import { INBOX_FIRST_ID } from "@plannotator/shared/inbox/inbox-set";
import { existsSync, mkdirSync, rmSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFakeClaude, type FakeClaude } from "../../tests/helpers/fake-claude";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { createInboxWorld, destroyInboxWorld, personSends, registry, removeStubbedHtml, stopInbox, stubBuiltHtml, thread as readThread, waitFor, worldEnv, type InboxWorld } from "../../tests/helpers/inbox-world";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { COORDINATOR_LINKED_WAIT_MS, createLinkedCoordinatorDoor, createLinkedReadings, LINKED_LOOK_MS, LINKED_REREAD_MS, type LinkedDoorDeps, type LinkedReadingsDeps } from "./inbox-coordinator-linked";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { COORDINATOR_FILES_CHANGED } from "@plannotator/shared/inbox/coordinator-setup-words";
realProcessTimeout();

type Json = Record<string, any>;
interface Machine {
  w: InboxWorld;
  name: string;
  id: string;
  fake: FakeClaude;
  project: { id: string; root: string };
  untrusted: { id: string; root: string };
  /** The coordinator's agent and its id. */
  session: string;
  coordinator: string;
}

const env = (m: Pick<Machine, "w" | "name">) => ({
  ...(process.env as Record<string, string>),
  ...worldEnv(m.w),
  PLANNOTATOR_TEST_SANDBOX: m.w.root,
  PLANNOTATOR_TEST_FORGE_STATES: join(m.w.root, "forge.json"),
  PLANNOTATOR_TEST_LAUNCH_PATH: `${join(m.w.root, "fakes")}:${join(m.w.root, "fx", "bin")}:/usr/bin:/bin`,
  PLANNOTATOR_MACHINE_NAME: m.name,
  PLANNOTATOR_UPDATE_CHECK: "0",
  PLANNOTATOR_INBOX_NOTES: "0",
  NO_ANON_PING: "1",
  NO_BROWSER: "1",
  PLANNOTATOR_BROWSER: NO_BROWSER,
  ...(existsSync(clockOf(m)) ? { BUN_OPTIONS: `--preload ${clockOf(m)}` } : {}),
});
/** Put in an Inbox's folder, its clock runs ahead by the milliseconds in `ahead` beside it (read every 50 ms). */
const CLOCK = `const real = Date;
let ahead = 0;
const read = () => { try { ahead = Number(require("node:fs").readFileSync(__dirname + "/ahead", "utf8")) || 0; } catch {} };
read();
setInterval(read, 50).unref();
globalThis.Date = new Proxy(real, {
  construct: (t, args, as) => Reflect.construct(t, args.length ? args : [real.now() + ahead], as),
  get: (t, key) => (key === "now" ? () => real.now() + ahead : Reflect.get(t, key)),
});
`;
const clockOf = (m: Pick<Machine, "w">) => join(m.w.root, "clock.cjs");
const base = (m: Pick<Machine, "w">) => `http://127.0.0.1:${registry(m.w).port}`;
const cli = (m: Machine, ...args: string[]) => {
  const run = Bun.spawnSync([join(m.w.bin, "plannotator"), "inbox", ...args], { env: env(m), cwd: m.w.root });
  if (run.exitCode !== 0) throw new Error(`inbox ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString();
};
/** As `cli`, without holding this process: the lines between the two run in it. */
const cliAsync = async (m: Machine, ...args: string[]) => {
  const proc = Bun.spawn([join(m.w.bin, "plannotator"), "inbox", ...args], { env: env(m), cwd: m.w.root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`inbox ${args[0]}: ${err}`);
  return out;
};

/** The line to one computer. What it does with a coordinator's start there; everything else passes. */
interface Line {
  port: number;
  start: "pass" | "lose the answer" | "hold";
  /** Its passes as #5312's build gives them: not said to keep a start to the ticked projects. */
  older: boolean;
  /** Reads of its coordinators answered as the build before `op: "command"` does. */
  beforeCommand: boolean;
  /** Lets a held start through, as a computer that wakes takes what its line kept; answers its status there. */
  held: (() => Promise<number>) | null;
  stop: () => void;
}
function lineTo(target: () => string): Line {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      for (const name of ["host", "content-length", "accept-encoding"]) headers.delete(name);
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      const send = (signal?: AbortSignal) => fetch(`${target()}${url.pathname}${url.search}`, { method: req.method, headers, body, redirect: "manual", signal, decompress: false } as RequestInit);
      const command = url.pathname.endsWith("/coordinator-linked") && body ? new TextDecoder().decode(body) : "";
      const start = command.includes('"verb":"start"');
      if (start && line.start === "lose the answer") {
        await (await send()).arrayBuffer();
        return new Response("", { status: 502 });
      }
      if (start && line.start === "hold") {
        return await new Promise<Response>((answer) => {
          line.held = async () => {
            const { status } = await send();
            answer(new Response("", { status: 504 }));
            return status;
          };
        });
      }
      // A named read has no pass. An older Inbox doesn't recognize the steps verb.
      if (line.older && command.includes('"op":"command"') && command.includes('"verb":"steps"') && !command.includes('"acts":true')) return Response.json({ code: "validation_error", field: "verb" }, { status: 422 });
      if (line.older && command.includes('"op":"pass"')) return Response.json({ pass: ((await (await fetch(`${target()}${url.pathname}`, { method: "POST", headers, body })).json()) as Json).pass });
      if (line.beforeCommand && command.includes('"op":"command"')) return await fetch(`${target()}${url.pathname}`, { method: "POST", headers, body: JSON.stringify({ op: "nothing it knows" }) });
      return await send(req.signal).catch(() => new Response("", { status: 502 }));
    },
  });
  const line: Line = { port: server.port!, start: "pass", older: false, beforeCommand: false, held: null, stop: () => void server.stop(true) };
  return line;
}

const getJson = async (m: Machine, path: string): Promise<Json> => (await (await fetch(`${base(m)}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as Json;
const post = (m: Machine, path: string, body: Json, window = false) =>
  fetch(`${base(m)}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: base(m), "Sec-Fetch-Site": "same-origin" } : {}) }, body: JSON.stringify(body) });

const mcp = async (m: Machine, args: Json, name = "send_message"): Promise<string> => {
  const response = await fetch(`${base(m)}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return await response.text();
};

async function agentThread(m: Machine, folder: string, session: string): Promise<{ thread: string; project: { id: string; root: string } }> {
  mkdirSync(folder, { recursive: true });
  Bun.spawnSync(["/usr/bin/git", "init", "-q"], { cwd: folder, env: { PATH: "/usr/bin:/bin", HOME: m.w.home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const root = realpathSync(folder);
  const sent = await mcp(m, { body: "Ready.", project_path: root, agent_session: session, agent_host: "claude-code" });
  const thread = /msg_[0-9A-Z]{26}/.exec(sent)![0];
  const project = ((await getJson(m, "/api/inbox/projects")).projects as Json[]).find((p) => p.root === root)!;
  return { thread, project: { id: project.id, root } };
}

/** A command as the coordinator's agent runs it. */
async function command(m: Machine, call: Json, session = m.session): Promise<{ status: number; text: string; code?: string; error?: string; json: Json }> {
  const response = await post(m, "/api/inbox/coordinator", { ...call, by: { host: "claude-code", session } });
  return { status: response.status, ...((await response.json()) as { text: string; json: Json }) };
}
/** What the coordinator's commands call stuck, and what its record tells the windows. */
const stuckHere = async (m: Machine) => ({
  commands: ((await command(m, { verb: "list", state: "stuck" })).json.threads as Json[]).map((t) => t.id as string),
  window: ((await getJson(m, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === m.coordinator)!.stuck_threads as Record<string, string | null>,
});
const online = async (m: Machine, other: Machine) => ((await getJson(m, "/api/inbox/machines")).machines as Json[]).find((x) => x.id === other.id)?.state === "online";

test("a look at the cloud machines sends a thread again only when it said something new, not for when it was asked", async () => {
  const id = "msg_01M9X0YXQAV8XW6ZS67QEATNHD";
  const coordinator = { id: "coo_01M9X0YXQAV8XW6ZS67QEATNHD" };
  const cost = { dollars: 0.42, since: "2026-12-01T00:00:00.000Z", at: "2026-12-15T12:00:00.000Z" };
  const door = createLinkedCoordinatorDoor({
    root: () => ({ id, thread_id: id, launch: { from: { machine: "inb_a" } }, coordinator_note: { coordinator: coordinator.id, kind: "start" } }),
    readings: () => new Map([[id, { thread: { messages: [] }, agent: { session: "s", cloud: { cost: { ...cost } } } }]]),
  } as unknown as LinkedDoorDeps);
  const read = async (hash: string) => ((await door("inb_a", { op: "read", coordinator, threads: { [id]: hash } })) as { threads: Json }).threads[id];
  const first = await read("");
  expect(first.reading.agent.cloud.cost).toEqual(cost);
  cost.at = "2026-12-15T12:00:31.000Z";
  expect(await read(first.hash)).toBeUndefined();
  cost.dollars = 0.46;
  expect((await read(first.hash)).reading.agent.cloud.cost).toEqual(cost);
});

describe("a command's pass, by the clock of the computer it runs on", () => {
  const coordinator = { id: "coo_01M9X0YXQAV8XW6ZS67QEATNHD" };
  const setup = () => {
    const state = { at: Date.parse("2026-12-15T16:00:00Z"), ran: 0, on: true };
    const door = createLinkedCoordinatorDoor({
      now: () => state.at,
      launchOn: () => state.on,
      machineName: () => "MacBook",
      root: () => null,
      run: () => async () => ({ text: `run ${++state.ran}`, json: {} }),
    } as unknown as LinkedDoorDeps);
    const start = (pass: unknown, machine = "inb_a") => door(machine, { op: "run", verb: "start", coordinator, pass });
    return { state, door, start, pass: async () => (await door("inb_a", { op: "pass" })).pass };
  };

  test("a command that comes after its asker gave up, with no pass or with another computer's, is refused", async () => {
    const w = setup();
    const late = await w.pass();
    w.state.at += COORDINATOR_LINKED_WAIT_MS;
    await expect(w.start(late)).rejects.toMatchObject({ code: "too_late" });
    await expect(w.start(undefined)).rejects.toMatchObject({ code: "too_late" });
    await expect(w.start(await w.pass(), "inb_b")).rejects.toMatchObject({ code: "too_late" });
    expect(w.state.ran).toBe(0);
  });

  test("one taken back before it came is refused; one already begun is done", async () => {
    const w = setup();
    const [gone, begun] = [await w.pass(), await w.pass()];
    const running = w.start(begun);
    for (const pass of [gone, begun]) await w.door("inb_a", { op: "cancel", pass });
    await expect(w.start(gone)).rejects.toMatchObject({ code: "too_late" });
    expect(await running).toMatchObject({ text: "run 1" });
  });

  test("one that comes twice is done once, and both get its answer", async () => {
    const w = setup();
    const pass = await w.pass();
    expect(await Promise.all([w.start(pass), w.start(pass)])).toEqual([{ text: "run 1", json: {} }, { text: "run 1", json: {} }]);
    expect(await w.start(await w.pass())).toMatchObject({ text: "run 2" });
  });
});

test("several commands about agents of one computer at once: each one's machine is asked how busy it is, also when a read is out already", async () => {
  const asks: Json[] = [];
  const threads = ["msg_a", "msg_b", "msg_c"];
  const readings = createLinkedReadings({
    now: () => Date.now(),
    on: () => true,
    coordinators: { list: () => [{ id: "coo_x", managed: threads.map((thread_id) => ({ thread_id, machine: "inb_b" })) }] },
    machines: () => ["inb_b"],
    rowsOf: () => null,
    changed: () => {},
    takeOn: () => {},
    ask: async (_machine: string, body: Json) => (asks.push(body), await Bun.sleep(20), { threads: {}, as_of: Date.now() }),
  } as unknown as LinkedReadingsDeps);
  const about = () => asks.splice(0).map((body) => [body.look, body.about]);
  const all = () => threads.map((id) => readings.refresh("coo_x", true, id));
  await Promise.all(all());
  expect(about()).toEqual([[true, threads]]);
  const before = readings.refresh("coo_x");
  await Bun.sleep(5);
  await Promise.all([before, ...all()]);
  expect(about()).toEqual([[undefined, undefined], [true, threads]]);
  await readings.refresh("coo_x");
  expect(about()).toEqual([[undefined, undefined]]);
});

describe("a start whose answer was lost", () => {
  test("is taken on once that computer answers, once only, and never one the coordinator released", async () => {
    const state = { at: 0, away: true, asks: [] as Json[] };
    const c = { id: "coo_01M9X0YXQAV8XW6ZS67QEATNHD", managed: [{ thread_id: "msg_released", machine: "inb_b", released_at: "2026-12-15T16:00:00Z" }] as Json[] };
    const taken: string[] = [];
    const readings = createLinkedReadings({
      now: () => state.at,
      on: () => true,
      coordinators: { list: () => [c] },
      machines: () => ["inb_b"],
      rowsOf: () => null,
      changed: () => {},
      takeOn: (_c: unknown, machine: string, { thread }: { thread: string }) => {
        taken.push(thread);
        c.managed.push({ thread_id: thread, machine });
      },
      ask: async (_machine: string, body: Json) => {
        if (state.away) throw new Error("away");
        state.asks.push(body);
        return { threads: {}, as_of: state.at, started: body.started ? ["msg_released", "msg_lost"].map((thread) => ({ thread, name: thread, agent: "codex" })) : undefined };
      },
    } as unknown as LinkedReadingsDeps);
    const tick = async (after: number) => {
      state.at += after;
      await readings.tick();
    };
    readings.look(c.id, "inb_b");
    await tick(0);
    // Away well past the look's end: it is still asked once it is back.
    await tick(LINKED_LOOK_MS * 2);
    state.away = false;
    await tick(LINKED_LOOK_MS);
    await tick(LINKED_LOOK_MS);
    expect(taken).toEqual(["msg_lost"]);
    expect(state.asks.map((body) => body.started)).toEqual([true, undefined]);
  });

  test("on its way while this Inbox restarts: taken on though it lands after the first read", async () => {
    let at = 0;
    const c = { id: "coo_01M9X0YXQAV8XW6ZS67QEATNHD", managed: [] as Json[] };
    const readings = createLinkedReadings({
      now: () => at,
      on: () => true,
      coordinators: { list: () => [c] },
      machines: () => ["inb_b"],
      rowsOf: () => null,
      changed: () => {},
      takeOn: (_c: unknown, machine: string, { thread }: { thread: string }) => void c.managed.push({ thread_id: thread, machine }),
      ask: async (_machine: string, body: Json) => ({ threads: {}, as_of: at, started: body.started && at >= 12_000 ? [{ thread: "msg_late", name: "Late", agent: "codex" }] : [] }),
    } as unknown as LinkedReadingsDeps);
    for (; at <= COORDINATOR_LINKED_WAIT_MS; at += 1_000) await readings.tick();
    expect(c.managed).toEqual([{ thread_id: "msg_late", machine: "inb_b" }]);
  });
});

describe("a coordinator's agents on a linked computer", () => {
  let stubs: string[] = [];
  const all: Machine[] = [];
  /** The line to each, by its id. */
  const lines = new Map<string, Line>();

  beforeAll(async () => {
    stubs = stubBuiltHtml();
    for (const name of ["MacBook", "Mini"]) {
      const w = createInboxWorld(`plannotator-coord-linked-${name.toLowerCase()}-`, name, "coord-linked");
      const fake = installFakeClaude({ bin: join(w.root, "fakes"), state: join(w.root, "fake-claude"), config: { trustCheck: true, workMs: 300 } });
      const m = { w, name, id: "", fake, project: { id: "", root: "" }, untrusted: { id: "", root: "" }, session: `ses-${name}-coordinator`, coordinator: "" } as Machine;
      const home = join(w.dataDir, "agents-home");
      installFakeCodexLaunch(join(w.root, "fx"), { turnMs: 200 });
      mkdirSync(join(home, ".codex"), { recursive: true });
      writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeFileSync(join(w.root, "forge.json"), JSON.stringify({ "acme/ledger#12": { state: "merged", base: "main" } }));
      writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true }, experimental: { coordinator: true, subagents: true } }));
      writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
      cli(m, "--background");
      m.id = (await getJson(m, "/api/inbox/health")).inbox_id;
      const lower = name.toLowerCase();
      m.project = (await agentThread(m, join(w.root, `${lower}-ledger`), `ses-${name}-one`)).project;
      m.untrusted = (await agentThread(m, join(w.root, `${lower}-new`), `ses-${name}-two`)).project;
      writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { [m.project.root]: { hasTrustDialogAccepted: true } } }));
      const chat = await agentThread(m, join(w.root, `${lower}-desk`), m.session);
      const { serverSession } = await getJson(m, "/api/inbox/health");
      const made = await post(m, "/api/inbox/coordinators", { serverSession, thread_id: chat.thread, name: "Desk" }, true);
      expect(made.status).toBe(200);
      m.coordinator = ((await made.json()) as Json).coordinator.id;
      all.push(m);
    }
    const [a, b] = all as [Machine, Machine];
    for (const m of all) lines.set(m.id, lineTo(() => base(m)));
    const address = (m: Machine) => `http://127.0.0.1:${lines.get(m.id)!.port}`;
    await cliAsync(a, "link", (await cliAsync(b, "link", "--offer")).trim(), "--address", address(b), "--back", address(a));
    await waitFor("both online", async () => (await online(a, b)) && (await online(b, a)));
  }, 120_000);

  afterAll(async () => {
    for (const line of lines.values()) line.stop();
    for (const m of all) {
      m.fake.stopAll();
      await destroyInboxWorld(m.w);
    }
    removeStubbedHtml(stubs);
  });

  const pairs = () => [[all[0]!, all[1]!], [all[1]!, all[0]!]] as [Machine, Machine][];
  const words = (m: Machine) => m.fake.wakes().length;

  test("goals read the same from the other computer's window: paused with its why, when completed, and a fold undone in its place", async () => {
    for (const [here, there] of pairs()) {
      const mine = async (m: Machine) => ((await getJson(m, "/api/inbox/coordinators?machines=1")).coordinators as Json[]).find((c) => c.id === here.coordinator)!;
      const from = await personSends(here.w, (await mine(here)).thread_id as string, `Goals for ${here.name}.`);
      const ask = async (call: Json) => expect(await command(here, { verb: "ask", ...call })).toMatchObject({ status: 200 });
      await ask({ key: "pdf", from, name: "Export a thread as PDF", state: "in-progress", details: "Wants: one file." });
      await ask({ key: "pdf2", from, name: "Export to PDF", state: "open", details: "Left: images." });
      await ask({ key: "slack", from, name: "Slack notifications", state: "open" });
      await ask({ key: "notes", from, name: "Release notes", state: "in-progress" });
      await ask({ key: "slack", pause: "Not before Team accounts." });
      await ask({ key: "notes", state: "complete", result: "Out in 0.29.37." });
      await ask({ key: "pdf2", into: "pdf" });
      await ask({ key: "pdf", unfold: true });
      const asks = (await mine(here)).asks as Json[];
      expect(asks.map((a) => a.key)).toEqual(["pdf", "pdf2", "slack", "notes"]);
      const seen = await waitFor("the goals there as here", async () => {
        const far = await mine(there);
        return JSON.stringify(far?.asks) === JSON.stringify(asks) ? far!.asks as Json[] : null;
      });
      expect(seen.find((a) => a.key === "slack")!.paused).toMatchObject({ why: "Not before Team accounts." });
      expect(seen.find((a) => a.key === "notes")!.completed_at).toEqual(expect.any(String));
      const details = (await getJson(there, `/api/inbox/coordinators/${here.coordinator}/asks?keys=pdf,pdf2`)).details as Json;
      expect([details.pdf?.text, details.pdf2?.text]).toEqual(["Wants: one file.", "Left: images."]);
      // The coordinator's own goals command, read through the other computer's entry point, answers as here.
      const read = (m: Machine) => command(m, { verb: "asks", of: here.coordinator }, "ses-someone-else");
      const [far, near] = [await read(there), await read(here)];
      expect(far.status).toBe(200);
      expect(far.json).toEqual(near.json);
      // The later proofs count this coordinator's goals: none of these stay.
      for (const key of ["pdf", "pdf2", "slack", "notes"]) await ask({ key, remove: true });
    }
  }, 60_000);

  test("welcome lists workers from the coordinator's own computer first, seen from either window", async () => {
    const path = "/api/inbox/coordinators/projects";
    for (const [here, there] of pairs()) {
      const computers = await waitFor("both computers' workers", async () => {
        const list = (await getJson(here, path)).computers as Json[];
        return list.length === 2 && list.every((one) => one.workers && !one.workersPending) ? list : null;
      });
      expect(computers.map((c) => c.machine)).toEqual([here.id, there.id]);
      for (const one of computers) {
        expect(one.workers).toContainEqual({ agent: "claude-code", name: expect.any(String) });
      }
      const remote = (await getJson(there, path + "?machine=" + here.id)).computers as Json[];
      expect(remote.map((c) => [c.machine, c.self === true, c.workers])).toEqual([[here.id, false, computers[0]!.workers], [there.id, true, computers[1]!.workers]]);
    }
  }, 60_000);

  test("Context files: a window on either computer adds one to the other's coordinator, kept in that Inbox's own data and named to its agent; removed, it is gone", async () => {
    for (const [here, there] of pairs()) {
      const { serverSession } = await getJson(here, "/api/inbox/health");
      const far = `/api/inbox/m/${there.id}`;
      const sent = await fetch(`${base(here)}${far}/uploads?name=brief.html&serverSession=${serverSession}&idempotency_key=${crypto.randomUUID()}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", Origin: base(here), "Sec-Fetch-Site": "same-origin" }, body: `<h1>Brief from ${here.name}</h1>`,
      });
      expect(sent.status, await sent.clone().text()).toBe(200);
      const upload = ((await sent.json()) as Json).upload.upload_id as string;
      const added = await post(here, `${far}/coordinators/${there.coordinator}/files`, { serverSession, add: [upload], idempotency_key: crypto.randomUUID() }, true);
      expect(added.status, await added.clone().text()).toBe(200);
      const shown = (((await added.json()) as Json).coordinator?.files as Json[] | undefined)?.[0];
      console.log("CX window answer file:", JSON.stringify(shown));
      expect(shown?.name).toBe("brief.html");
      // Kept on that computer, outside uploads/, where its own agent reads it.
      const own = ((await getJson(there, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === there.coordinator)!;
      const file = (own.files as Json[])[0]!;
      expect([file.id, file.name]).toEqual([shown!.id, "brief.html"]);
      expect(file.path).toStartWith(join(realpathSync(there.w.dataDir), "inbox", "coordinator-files", there.coordinator) + "/");
      // A second add of the same upload is refused: it became the file.
      expect((await post(here, `${far}/coordinators/${there.coordinator}/files`, { serverSession, add: [upload], idempotency_key: crypto.randomUUID() }, true)).status).toBe(404);
      expect(readFileSync(file!.path, "utf8")).toBe(`<h1>Brief from ${here.name}</h1>`);
      const bytes = await fetch(`${base(here)}${far}/coordinators/${there.coordinator}/files/${file!.id}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
      // A page never runs as the Inbox's own.
      expect([bytes.status, bytes.headers.get("content-security-policy"), await bytes.text()]).toEqual([200, "sandbox", `<h1>Brief from ${here.name}</h1>`]);
      // Another site's page gets nothing; an agent's call cannot add or remove.
      expect((await fetch(`${base(there)}/api/inbox/coordinators/${there.coordinator}/files/${file!.id}`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
      expect((await post(there, `/api/inbox/coordinators/${there.coordinator}/files`, { remove: [file!.id] })).status).toBe(403);
      // Its agent reads it by path, whatever its project.
      const told = await command(there, { verb: "instructions" });
      expect(told.json.files).toEqual([{ name: "brief.html", path: file!.path, size: file!.size }]);
      expect(told.text).toContain(`- brief.html: ${file!.path}`);
      const removed = await post(here, `${far}/coordinators/${there.coordinator}/files`, { serverSession, remove: [file!.id], idempotency_key: crypto.randomUUID() }, true);
      expect(((await removed.json()) as Json).coordinator.files).toBeUndefined();
      expect(existsSync(file!.path)).toBe(false);
      expect((await command(there, { verb: "instructions" })).json.files).toEqual([]);

      // A running coordinator's agent hears of each add and remove made in the other computer's window: which file, and where.
      const made = await command(there, { verb: "create", name: `Files from ${here.name}`, agent: "claude-code", body: "Look after the docs.", project: there.project.id }, "ses-someone-else");
      expect([made.error, made.status]).toEqual([undefined, 200]);
      const { id: live, thread: liveChat } = made.json as { id: string; thread: string };
      const messages = async () => (await getJson(there, `/api/inbox/threads/${liveChat}`)).thread.messages as Json[];
      await waitFor("its agent", async () => (await messages()).find((m) => m.author.kind === "agent"));
      await waitFor("the made note", async () => (await messages()).find((m) => m.coordinator_note?.kind === "watch"));
      const notes = async () => (await messages()).filter((m) => m.coordinator_note?.kind === "watch" && String(m.body).startsWith(COORDINATOR_FILES_CHANGED));
      const again = await fetch(`${base(here)}${far}/uploads?name=voice.md&serverSession=${serverSession}&idempotency_key=${crypto.randomUUID()}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", Origin: base(here), "Sec-Fetch-Site": "same-origin" }, body: "# Voice",
      });
      const voice = (await (await post(here, `${far}/coordinators/${live}/files`, { serverSession, add: [((await again.json()) as Json).upload.upload_id], idempotency_key: crypto.randomUUID() }, true)).json() as Json).coordinator.files[0] as Json;
      const addNote = await waitFor("the added note", async () => (await notes()).find((m) => String(m.body).includes(voice.path as string)));
      expect(addNote!.body).toContain(`- voice.md: ${voice.path}`);
      await post(here, `${far}/coordinators/${live}/files`, { serverSession, remove: [voice.id], idempotency_key: crypto.randomUUID() }, true);
      const removeNote = await waitFor("the removed note", async () => (await notes()).find((m) => String(m.body).includes("[Removed from your Context tab")));
      expect(removeNote!.body).toContain("- voice.md");
      expect((await command(there, { verb: "end", of: live }, "ses-someone-else")).status).toBe(200);
    }
  }, 120_000);

  test("welcome choices allow a worker only on its selected computer and block boat from both windows", async () => {
    for (const [here, there] of pairs()) {
      const save = async (settings: Json) => {
        const { serverSession } = await getJson(here, "/api/inbox/health");
        expect((await post(here, `/api/inbox/coordinators/${here.coordinator}/settings`, { serverSession, settings }, true)).status).toBe(200);
      };
      const start = (extra: Json) => command(here, { verb: "start", agent: "claude-code", project: here.project.id, name: "Welcome choice", body: "Check.", ...extra });
      const thereOnly = { computer: there.name, project: there.project.id };
      const workers = [{ machine: there.id, agent: "claude-code" }];
      await save({ workers, cloud: { providers: [], rule: "" } });
      try {
        expect((await start({})).code).toBe("agent_unavailable");
        expect((await start({ ...thereOnly, agent: "codex" })).code).toBe("agent_unavailable");
        expect((await start({ ...thereOnly, in: "boat" })).code).toBe("agent_unavailable");
        expect((await command(here, { verb: "projects" })).json.computers[0].agents).toEqual(["claude-code"]);
        // The selected worker reaches its computer and uses that Inbox's own trust check.
        expect((await start({ ...thereOnly, project: there.untrusted.id })).code).toBe("folder_untrusted");
      } finally {
        await save({ workers: null, cloud: null });
      }
    }
  }, 60_000);

  test("it starts an agent there, reads it, tells, stops, restarts and closes it; nothing starts here", async () => {
    for (const [here, there] of pairs()) {
      const listed = await command(here, { verb: "projects" });
      expect(listed.json.computers).toMatchObject([{ name: there.name, projects: expect.arrayContaining([expect.objectContaining({ id: there.project.id })]) }]);
      expect(listed.json.computers[0].agents).toContain("claude-code");

      // `from` reaches that computer, which knows it is only for boat: refused there, nothing started.
      const from = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Rounding", body: "Fix the rounding.", from: "main" });
      expect([from.status, from.code]).toEqual([422, "validation_error"]);
      const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Rounding", body: "Fix the rounding." });
      expect(started).toMatchObject({ status: 200, json: { computer: there.name, started_open: 1 } });
      const thread = started.json.thread as string;
      // Told before its session is known: it gets that too, once.
      const early = (await command(here, { verb: "tell", thread, text: "Mind the cents." })).json.message as string;
      await waitFor("the agent there", async () => there.fake.starts().some((s) => s.cwd === there.project.root));
      expect(here.fake.starts().some((s) => s.cwd === there.project.root)).toBe(false);
      await waitFor("the early tell there", async () => there.fake.delivered().includes(early));

      // The coordinator reads it as its own thread, with the answer the agent wrote there.
      await waitFor("its answer, read here", async () => String((await command(here, { verb: "show", thread })).json.last_activity?.words).startsWith("Done: "));
      const shown = await command(here, { verb: "show", thread });
      expect(shown.json).toMatchObject({ id: thread, agent: { host: "claude-code", machine: there.name } });
      expect((await command(here, { verb: "list" })).text).toContain(thread);

      const before = words(there);
      expect((await command(here, { verb: "tell", thread, text: "And the docs." })).status).toBe(200);
      await waitFor("the tell there", async () => words(there) === before + 1);

      expect((await command(here, { verb: "stop", thread })).json).toMatchObject({ stopped: true, computer: there.name });
      await waitFor("stopped, read here", async () => ((await command(here, { verb: "list" })).json.stopped_threads ?? []).length > 0 || (await command(here, { verb: "agent", thread })).json.doing === "stopped");
      // It had reported: it waits, here as there, and its session's end makes nothing stuck.
      await Bun.sleep(1_100);
      expect(await stuckHere(here)).toEqual({ commands: [], window: {} });
      expect((await command(here, { verb: "restart", thread, text: "Go on." })).json).toMatchObject({ restarted: true });
      await waitFor("the restart's words there", async () => words(there) === before + 2);
      expect(there.fake.delivered().filter((id) => id === early)).toHaveLength(1);

      expect((await command(here, { verb: "close", thread })).code).toBe("not_finished");
      expect((await command(here, { verb: "done", thread })).status).toBe(200);
      const closed = await waitFor("closed", async () => {
        const answer = await command(here, { verb: "close", thread });
        return answer.status === 200 ? answer : null;
      });
      expect(closed!.json.computer).toBe(there.name);
    }
  }, 180_000);

  test("after an update, the agent there is left alone until written to, and that computer's own session is not", async () => {
    const [here, there] = all as [Machine, Machine];
    const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Quiet there", body: "Go." })).json as { thread: string };
    await waitFor("its answer, read here", async () => String((await command(here, { verb: "show", thread })).json.last_activity?.words).startsWith("Done: "));
    const plugins = join(there.w.dataDir, "agents-home", ".claude", "plugins");
    const cache = join(plugins, "cache", "plannotator", "plannotator");
    for (const version of ["1.0.0", "999.0.0"]) mkdirSync(join(cache, version), { recursive: true });
    writeFileSync(join(plugins, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "plannotator@plannotator": [{ scope: "user", version: "999.0.0", installPath: join(cache, "999.0.0") }] } }));
    const told = async (session: string) => {
      const res = await fetch(`${base(there)}/api/inbox/bridge/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(there.w).token}` },
        body: JSON.stringify({ session, host: "claude-code", waitMs: 0, auto_reload: true, plugin: { version: "1.0.0", root: join(cache, "1.0.0"), loaded_at: Date.now() } }),
      });
      return ((await res.json()) as { reload?: { installed: string } }).reload?.installed ?? null;
    };
    const worker = (await readThread(there.w, thread)).messages.find((m) => m.author.kind === "agent")!.author.session!;
    // The control first: that Inbox reads the registry again within seconds, and only then does "not told" mean anything.
    await waitFor("that computer to see the update", async () => (await told(`ses-${there.name}-one`)) === "999.0.0");
    expect(await told(worker)).toBeNull();
    // The later tests count the agents there.
    await command(here, { verb: "close", thread });
    rmSync(plugins, { recursive: true, force: true });
  }, 60_000);

  test("an agent there that failed is stuck here, in the commands, the counts and what the window reads alike; in Quiet it counts nowhere", async () => {
    for (const [here, there] of pairs()) {
      there.fake.configure({ fault: "untrusted" });
      try {
        const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Fails", body: "Try." });
        expect(started.status).toBe(200);
        const thread = started.json.thread as string;
        const counted = async () => (await command(here, { verb: "coordinators" })).json.coordinators.find((c: Json) => c.id === here.coordinator).threads.stuck as number;
        await waitFor("stuck, read here", async () => (await stuckHere(here)).commands.includes(thread));
        await waitFor("stuck, in the window here", async () => thread in (await stuckHere(here)).window);
        expect(await stuckHere(here)).toEqual({ commands: [thread], window: { [thread]: "Failed" } });
        expect(await counted()).toBe(1);
        // The other computer's window, which shows this coordinator too.
        const across = async () => ((await getJson(there, "/api/inbox/coordinators?machines=1")).coordinators as Json[]).find((c) => c.id === here.coordinator)?.stuck_threads;
        await waitFor("stuck, in the window there", async () => thread in ((await across()) ?? {}));
        expect((await command(here, { verb: "quiet", thread })).status).toBe(200);
        expect([(await stuckHere(here)).commands, await counted()]).toEqual([[], 0]);
        expect((await command(here, { verb: "release", thread })).status).toBe(200);
      } finally {
        there.fake.configure({ fault: null });
      }
    }
  }, 120_000);

  test("a question its agent there asks is heard, passed up, shown in both windows and answered", async () => {
    for (const [here, there] of pairs()) {
      const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Cents", body: "Pick a rule." });
      const thread = started.json.thread as string;
      const worker = async () => (await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
      await waitFor("its first answer", async () => (await worker()).some((m) => m.author.kind === "agent"));
      const session = (await worker()).find((m) => m.author.kind === "agent")!.author.session;
      const heard = command(here, { verb: "wait", thread, on: "asked", timeout: "1m" });
      // Open before the question: one already read when a wait begins is not news to it.
      await Bun.sleep(300);
      // No recommendation: with one its agent could settle it alone, and its alert waits a minute first (do-it.ts).
      const asked = (words: string) =>
        mcp(there, { body: `:::question\n${words}\n\n- [ ] Up\n- [ ] Even\n:::`, reply_to: thread, project_path: there.project.root, agent_session: session, agent_host: "claude-code" });
      expect(await asked("Round up or to even?")).toContain("asking 1 question");
      expect((await heard).json).toMatchObject({ event: "asked", thread });

      const question = (await command(here, { verb: "show", thread })).json.questions[0].id as string;
      // The queue only sees what the coordinator brought up, on either computer. The unfiltered
      // thread read still has the question so the person can open it explicitly in the worker.
      const queued = async (m: Machine, queue = true) => ((await getJson(m, "/api/inbox/decisions?machines=1" + (queue ? "&queue=1" : ""))).decisions as Json[])
        .filter((d) => d.thread.id === thread).map((d) => [d.id, d.machine ?? null]);
      expect(await queued(there, false)).toEqual([[question, null]]);
      expect(await queued(here)).toEqual([]);
      expect(await queued(there)).toEqual([]);
      // In the coordinator's own inbox too, named by its computer; its id there stands for the question from here on.
      const inbox = async (state: string) => ((await command(here, { verb: "inbox", state, thread })).json.events as Json[]).find((e) => e.key === question);
      const item = await inbox("open");
      expect(item).toMatchObject({ key: question, detail: "Round up or to even?", waits_on: "you" });
      expect((await command(here, { verb: "inbox" })).text).toContain(`on ${there.name}`);
      expect((await command(here, { verb: "pass-up", item: item!.id })).json.added).toEqual([question]);
      expect(await inbox("open")).toMatchObject({ waits_on: "person" });
      // The coordinator's own window, and the window of the computer the thread is on: the same thread, held by it.
      const entryIn = async (m: Machine) =>
        ((await getJson(m, "/api/inbox/coordinators?machines=1")).coordinators as Json[]).find((c) => c.id === here.coordinator)?.managed.find((e: Json) => e.thread_id === thread) as Json | undefined;
      await waitFor("waiting, in both windows", async () => (await Promise.all([here, there].map(entryIn))).every((e) => e?.machine === there.id && e.passed_up?.[0]?.now?.state === "waiting"));

      expect(await queued(here)).toEqual([[question, there.id]]);
      expect(await queued(there)).toEqual([[question, null]]);
      const answered = await command(here, { verb: "answer", question: item!.id, pick: ["Even"] });
      expect(await inbox("handled")).toMatchObject({ id: item!.id });
      expect(await inbox("open")).toBeUndefined();
      expect(answered).toMatchObject({ status: 200, json: { thread, question } });
      expect((await worker()).flatMap((m) => m.questions ?? []).find((q: Json) => question.endsWith(q.key))).toMatchObject({ state: "sent", picked_by: { id: here.coordinator } });
      await waitFor("answered, in both windows", async () => (await Promise.all([here, there].map(entryIn))).every((e) => e?.passed_up?.[0]?.now?.state === "answered"));
      expect(await queued(here)).toEqual([]);
      expect(await queued(there)).toEqual([]);
    }
  }, 120_000);

  test("a goal links the page and the pull request its agent there made, and both windows have them", async () => {
    for (const [here, there] of pairs()) {
      const thread = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Sizes", body: "Draw the sizes." })).json.thread as string;
      const worker = async () => (await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
      await waitFor("its first answer", async () => (await worker()).some((m) => m.author.kind === "agent"));
      const session = (await worker()).find((m) => m.author.kind === "agent")!.author.session;
      writeFileSync(join(there.project.root, "sizes.html"), "<h1>Sizes</h1>");
      await mcp(there, { body: "The sizes, drawn.", attachments: ["sizes.html"], pulls: ["acme/ledger#12"], reply_to: thread, project_path: there.project.root, agent_session: session, agent_host: "claude-code" });
      const page = (await worker()).find((m) => m.attachments?.length)!;
      await waitFor("the page, read here", async () => String((await command(here, { verb: "show", thread })).json.last_activity?.words).startsWith("The sizes"));

      const chat = ((await getJson(here, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === here.coordinator)!.thread_id as string;
      const key = `sizes-${here.name}`;
      await command(here, { verb: "ask", key, from: await personSends(here.w, chat, "Give me three sizes."), name: "Three sizes", state: "in-progress", threads: [thread], details: "Wants: three sizes." });
      const done = await command(here, { verb: "ask", key, state: "complete" });
      expect(done.text).toContain(`${page.id}/1 sizes.html`);
      await waitFor("the pull request, on its thread's row here", async () => (await command(here, { verb: "asks", key })).text.includes("acme/ledger#12"));
      expect((await command(here, { verb: "ask", key, links: [`${page.id}/1 Size comparison`, "#12"], quote: "three sizes", details: `The sizes are drawn. [${page.id}]` })).status).toBe(200);
      const links = [
        { kind: "file", thread_id: thread, message_id: page.id, attachment_id: page.attachments[0].id, name: "Size comparison", page: true },
        { kind: "pull", pull: "github.com/acme/ledger#12", url: "https://github.com/acme/ledger/pull/12" },
      ];
      for (const m of [here, there]) {
        await waitFor(`its links in ${m.name}'s window`, async () => {
          const goal = ((await getJson(m, "/api/inbox/coordinators?machines=1")).coordinators as Json[]).find((c) => c.id === here.coordinator)?.asks?.find((one: Json) => one.key === key);
          return Bun.deepEquals([goal?.links, goal?.quote], [links, "three sizes"]);
        });
        const note = (await getJson(m, `/api/inbox/coordinators/${here.coordinator}/asks?keys=${key}`)).details[key];
        expect(note.from).toEqual([{ message_id: page.id, thread_id: thread, at: page.created_at, who: "Claude Code" }]);
      }
      expect((await command(here, { verb: "done", thread })).status).toBe(200);
    }
  }, 120_000);

  test("its own question stands for one its agent there asks: answered on either computer, both are, and the agent there gets it", async () => {
    for (const [here, there] of pairs()) {
      const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Halves", body: "Pick a rule." });
      const thread = started.json.thread as string;
      const messagesOf = async (m: Machine, id: string) => (await getJson(m, `/api/inbox/threads/${id}`)).thread.messages as Json[];
      await waitFor("its first answer", async () => (await messagesOf(there, thread)).some((m) => m.author.kind === "agent"));
      const session = (await messagesOf(there, thread)).find((m) => m.author.kind === "agent")!.author.session;
      const chat = ((await getJson(here, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === here.coordinator)!.thread_id as string;
      const find = async (m: Machine, where: string, id: string) => (await messagesOf(m, where)).flatMap((x) => (x.questions ?? []).map((q: Json) => ({ ...q, id: `${x.id}/${q.key}` }))).find((q) => q.id === id) as Json;
      const ask = async (words: string) => {
        await mcp(there, { body: `:::question\n${words}\n\n- [ ] Up\n- [ ] Even\n:::`, reply_to: thread, project_path: there.project.root, agent_session: session, agent_host: "claude-code" });
        const question = await waitFor("its question, read here", async () => ((await command(here, { verb: "show", thread })).json.questions as Json[]).find((q) => q.prompt === words && q.state !== "sent")?.id as string | undefined);
        const sent = await mcp(here, { body: `:::question\nIn plain words: ${words}\n\nFor: ${question}\n\n- [ ] Always up\n  For: Up\n- [ ] To the nearest even cent\n  For: Even\n:::`, reply_to: chat, agent_session: here.session, agent_host: "claude-code" });
        expect(sent).toContain(`stands for ${question}`);
        const mine = (await messagesOf(here, chat)).flatMap((x) => (x.questions ?? []).map((q: Json) => ({ ...q, id: `${x.id}/${q.key}` }))).find((q) => q.prompt === `In plain words: ${words}`)!.id as string;
        return { question: question!, mine };
      };
      const answer = async (m: Machine, where: string, id: string, label: string) => {
        const q = await find(m, where, id);
        const { serverSession } = await getJson(m, "/api/inbox/health");
        const sent = await post(m, `/api/inbox/messages/${id.split("/")[0]}/reply`, { serverSession, idempotency_key: `person-${id}`, words: "", questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] } }] }, true);
        expect(sent.status).toBe(200);
      };

      // One decision, not two, in the queue of either computer.
      const one = await ask("Which way for tax?");
      const queued = async (m: Machine) => ((await getJson(m, "/api/inbox/decisions?machines=1&queue=1")).decisions as Json[]).map((d) => d.id).filter((id) => id === one.question || id === one.mine);
      expect(await queued(here)).toEqual([one.mine]);
      await waitFor("the same on that computer", async () => JSON.stringify(await queued(there)) === JSON.stringify([one.mine]));

      const before = words(there), mineBefore = words(here);
      await answer(here, chat, one.mine, "To the nearest even cent");
      await waitFor("answered there", async () => (await find(there, thread, one.question)).state === "sent");
      expect((await find(there, thread, one.question)).answer.selected).toEqual(["Even"]);
      await waitFor("the agent there has it", async () => words(there) === before + 1);
      expect(words(here)).toBe(mineBefore);
      // Not a wake: the answer waits in the coordinator's inbox for its next batch.
      await waitFor("the coordinator can read of it", async () => ((await command(here, { verb: "inbox", kind: "answered", thread })).json.events as Json[]).some((e) => e.key === one.question), 60_000);

      const two = await ask("Which way for fees?");
      await answer(there, thread, two.question, "Up");
      await waitFor("answered here", async () => (await find(here, chat, two.mine)).state === "sent");
      expect((await find(here, chat, two.mine)).answer.selected).toEqual(["Always up"]);
    }
  }, 180_000);

  test("an answer an agent there has not read yet is taken back in the coordinator's chat: both are open, and the next Send goes", async () => {
    for (const [here, there] of pairs()) {
      const thread = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Away", body: "Pick a rule." })).json.thread as string;
      const author = async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")?.author as Json | undefined;
      const session = (await waitFor("its first answer", author)).session as string;
      const chat = ((await getJson(here, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === here.coordinator)!.thread_id as string;
      const all = async (m: Machine, id: string) => ((await getJson(m, `/api/inbox/threads/${id}`)).thread.messages as Json[]).flatMap((x) => (x.questions ?? []).map((q: Json) => ({ ...q, id: `${x.id}/${q.key}`, message: x.id }))) as Json[];
      await mcp(there, { body: ":::question\nUp or even?\n\n- [ ] Up\n- [ ] Even\n:::", reply_to: thread, project_path: there.project.root, agent_session: session, agent_host: "claude-code" });
      expect((await command(here, { verb: "stop", thread })).status).toBe(200);
      // An answer starts its stopped agent again: that start waits, so the agent has read nothing when Take back is pressed.
      there.fake.configure({ startDelayMs: 120_000 });
      onTestFinished(() => there.fake.configure({ startDelayMs: 0 }));
      const question = (await all(there, thread))[0]!.id as string;
      await waitFor("its question, read here", async () => ((await command(here, { verb: "show", thread })).json.questions as Json[]).some((q) => q.id === question));
      await mcp(here, { body: `:::question\nWhich way, ${there.name}?\n\nFor: ${question}\n\n- [ ] Up\n- [ ] Even\n:::`, reply_to: chat, agent_session: here.session, agent_host: "claude-code" });
      const mine = async () => (await all(here, chat)).find((q) => q.prompt === `Which way, ${there.name}?`)!;
      const { serverSession } = await getJson(here, "/api/inbox/health");
      const answer = async (label: string) => {
        const q = await mine();
        const sent = await post(here, `/api/inbox/messages/${q.message}/reply`, { serverSession, idempotency_key: `away-${there.name}-${label}`, words: "", questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] } }] }, true);
        expect(sent.status).toBe(200);
        await waitFor(`${label}, answered there`, async () => JSON.stringify((await all(there, thread)).find((x) => x.id === question && x.state === "sent")?.answer.selected) === JSON.stringify([label]));
        return ((await sent.json()) as Json).reply.id as string;
      };
      const reply = await answer("Up");
      const back = await post(here, `/api/inbox/messages/${reply}/take-back`, { serverSession }, true);
      expect([back.status, await back.json()]).toMatchObject([200, { message: { id: reply } }]);
      expect((await all(there, thread)).find((q) => q.id === question)!.state).toBe("picked");
      // Readings of that computer come in meanwhile: an old one never closes the card again.
      for (let i = 0; i < 3; i++) {
        await command(here, { verb: "show", thread });
        await Bun.sleep(150);
        expect((await mine()).state).toBe("picked");
      }
      await answer("Even");
      expect((await mine()).state).toBe("sent");
    }
  }, 180_000);

  test("correct steps there silently, keep them through a stale write, tell the worker on its next turn", async () => {
    for (const [here, there] of pairs()) {
      const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Checklist", body: "Check the release." });
      const thread = started.json.thread as string;
      const messages = async () => (await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
      const agent = await waitFor("worker's answer", async () => (await messages()).find((m) => m.author.kind === "agent"));
      const worker = { agent_host: "claude-code", agent_session: agent.author.session };
      const step = "Release notes";
      const why = "Published on Friday.";
      const update = (other: string) => mcp(there, { ...worker, thread_id: thread, steps: [{ step, status: "waiting" }, { step: "Review", status: other }] }, "steps");
      expect(await update("doing")).toContain("Steps saved");
      // A step left waiting on the other computer asks the person nothing: once its count is read here, still no.
      await waitFor("the checklist read here", async () => ((await command(here, { verb: "show", thread })).text.includes("[waiting]") ? true : undefined));
      expect((await command(here, { verb: "show", thread })).json.state).toBe("working");
      const before = words(there);
      const list = { verb: "steps", thread };
      const fix = { ...list, steps: [step], as: "done", why };
      expect((await command(here, list)).text).toContain(step);
      expect((await command(here, { verb: "show", thread })).text).toContain(step);
      const line = lines.get(there.id)!;
      line.older = true;
      try {
        expect((await command(here, fix)).code).toBe("machine_needs_update");
      } finally {
        line.older = false;
      }
      expect((await command(here, { ...list, steps: [step], as: "done" })).status).toBe(422);
      expect((await command(here, { verb: "quiet", thread })).status).toBe(200);
      expect((await command(here, fix)).status).toBe(200);
      expect(await update("done")).toContain(why);
      expect((await command(here, list)).json.checklists[0].steps.map((s: Json) => s.status)).toEqual(["done", "done"]);
      expect(words(there)).toBe(before);
      expect((await messages()).some((m) => m.body.includes(why))).toBe(false);
      // The tool answer explained this correction. The worker can disagree immediately.
      await update("done");
      expect((await command(here, list)).text).toContain("[waiting]");
      const later = "The changelog is public.";
      expect((await command(here, { ...fix, why: later })).json.changed).toBe(1);
      // The fake writes the next turn to the transcript. Only the unheard correction belongs there.
      const dir = join(there.w.dataDir, "agents-home", ".claude", "projects", there.project.root.replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(dir, { recursive: true });
      const transcript = join(dir, `${worker.agent_session}.jsonl`);
      writeFileSync(transcript, "");
      expect((await command(here, { verb: "tell", thread, text: "Check again." })).status).toBe(200);
      await waitFor("the next turn", async () => words(there) > before);
      const wake = await waitFor("the worker reads the words", async () => readFileSync(transcript, "utf8"));
      for (const word of ["Desk", step, later]) expect(wake).toContain(word);
      expect(wake).not.toContain(why);
      await update("done");
      expect((await command(here, list)).text).toContain("[waiting]");
      await command(here, { verb: "done", thread });
      expect((await command(here, fix)).status).toBe(200);
      expect((await command(here, { verb: "show", thread })).text).toContain(step);
    }
  }, 120_000);

  test("words its agent there has not had: taken back, named by done, and said when an older computer cannot", async () => {
    for (const [here, there] of pairs()) {
      const line = lines.get(there.id)!;
      const tell = async (thread: string, text: string) => (await command(here, { verb: "tell", thread, text })).json.message as string;
      const begin = async (name: string) => {
        const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name, body: "Check." })).json;
        return { thread: thread as string, message: await tell(thread, "Mind the cents.") };
      };
      // Their agents work on the briefs and have heard of the words behind them: the latest moment to take those back.
      onTestFinished(() => there.fake.configure({ hold: false }));
      there.fake.configure({ hold: true });
      const [one, two] = [await begin("Taken back"), await begin("Named")];
      for (const { thread, message } of [one, two]) await waitFor("its brief taken, the words after it heard of", async () => there.fake.delivered().includes(thread) && there.fake.listed().includes(message));
      expect((await command(here, { verb: "take-back", item: one.message })).json).toMatchObject({ taken_back: [one.message] });
      const named = (await command(here, { verb: "done", thread: two.thread })).json as { state: string; waiting: { id: string }[] };
      expect(named).toEqual(expect.objectContaining({ state: "done", waiting: [expect.objectContaining({ id: two.message })] }));
      // Done already, and still its own to take back.
      expect((await command(here, { verb: "take-back", item: two.message })).status).toBe(200);
      // Each agent takes its words in order: once it has the next ones, the ones taken back can no longer come.
      const next = [await tell(one.thread, "And the docs."), await personSends(there.w, two.thread, "And the docs.")];
      there.fake.configure({ hold: false });
      for (const id of next) await waitFor("the next words", async () => there.fake.delivered().includes(id));
      expect(there.fake.delivered()).not.toContain(one.message);
      expect(there.fake.delivered()).not.toContain(two.message);
      // Words the agent has stay with it, and the coordinator is told so.
      expect((await command(here, { verb: "take-back", item: next[0]! })).code).toBe("agent_has_it");
      expect(there.fake.delivered().filter((id) => next.includes(id)).sort()).toEqual([...next].sort());

      const three = await begin("Older");
      line.older = true;
      try {
        expect((await command(here, { verb: "take-back", item: three.message })).code).toBe("machine_needs_update");
        const done = await command(here, { verb: "done", thread: three.thread });
        expect([done.status, done.json.state]).toEqual([200, "done"]);
        expect(done.text).toContain("can still arrive");
      } finally {
        line.older = false;
      }
      await waitFor("the last one's words", async () => there.fake.delivered().includes(three.message));
      for (const { thread } of [one, two, three]) {
        await command(here, { verb: "done", thread });
        await waitFor("closed", async () => (await command(here, { verb: "close", thread })).status === 200);
      }
    }
  }, 180_000);

  test("a finished thread stays readable when an older computer cannot send its steps", async () => {
    for (const [here, there] of pairs()) {
      const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Finished", body: "Check." })).json;
      expect((await command(here, { verb: "done", thread })).status).toBe(200);
      const line = lines.get(there.id)!;
      line.older = true;
      try {
        const shown = await command(here, { verb: "show", thread });
        expect(shown.status).toBe(200);
        expect(shown.json).toMatchObject({ id: thread, state: "done", computer: there.name, steps_unavailable: true });
        expect(shown.text).toContain(there.name);
        expect((await command(here, { verb: "steps", thread })).code).toBe("machine_needs_update");
      } finally {
        line.older = false;
      }
    }
  }, 60_000);

  test("steps --of reads without a session and credits only an agent's correction, locally and across the link", async () => {
    for (const [here, there] of pairs()) {
      const session = "ses-checklist";
      const { thread } = await agentThread(there, join(there.w.root, "named-list"), session);
      const step = "Publish";
      await mcp(there, { agent_session: session, thread_id: thread, steps: [{ step, status: "waiting" }] }, "steps");
      await command(there, { verb: "adopt", thread });
      const list = { verb: "steps", thread, of: there.coordinator };
      const activity = async () => ((await command(there, { verb: "coordinators", of: there.coordinator })).json.activity as Json[]).filter((a) => a.thread === thread);
      for (const from of [here, there]) {
        const before = await activity();
        const fix = { ...list, steps: [step], as: from === here ? "doing" : "done", why: "Release checked." };
        expect((await command(from, list, "")).status).toBe(200);
        expect((await command(from, fix, "")).code).toBe("session_unknown");
        if (from === here) {
          const line = lines.get(there.id)!;
          line.older = true;
          try {
            expect((await command(from, list, "")).code).toBe("machine_needs_update");
            expect((await command(from, fix, "ses-helper")).code).toBe("machine_needs_update");
          } finally {
            line.older = false;
          }
        }
        expect(await activity()).toEqual(before);
        expect((await command(from, fix, "ses-helper")).status).toBe(200);
        expect((await command(from, list, "")).json.checklists[0].steps[0].status).toBe(fix.as);
        expect((await activity())[0]!.by).toContain(from === here ? here.name : "Claude Code");
      }
    }
  }, 60_000);

  test("all checklists have names, ambiguous or missing steps change nothing, and a released thread is off limits", async () => {
    for (const here of all) {
      const { thread } = await agentThread(here, join(here.w.root, "two-lists"), "ses-first");
      const step = "Publish";
      const list = { verb: "steps", thread };
      const why = "No release today.";
      const fix = { ...list, steps: [step], as: "dropped", why };
      const send = (session: string, extra: string) => mcp(here, { reply_to: thread, agent_session: session, agent_host: "claude-code", body: extra, steps: [{ step, status: "waiting" }, { step: extra, status: "done" }] });
      await send("ses-first", "Read");
      await send("ses-second", "Write");
      expect((await command(here, fix)).code).toBe("thread_not_managed");
      await command(here, { verb: "adopt", thread });
      for (const verb of ["steps", "show"]) {
        const shown = await command(here, { verb, thread });
        for (const word of ["Read", "Write", "Claude Code 2"]) expect(shown.text).toContain(word);
        expect(shown.json.checklists).toHaveLength(2);
      }
      expect((await command(here, fix)).error).toContain("--to");
      expect((await command(here, { ...fix, to: "Claude Code 3" })).status).toBe(422);
      expect((await command(here, { ...fix, steps: ["Read", "Missing"] })).status).toBe(422);
      expect((await command(here, list)).text).not.toContain("[dropped]");
      expect((await command(here, { ...fix, to: "Claude Code 2" })).status).toBe(200);
      expect(await send("ses-second", "Write")).toContain(why);
      expect((await command(here, list)).json.checklists.map((l: Json) => l.steps[0].status).sort()).toEqual(["dropped", "waiting"]);
      expect(await mcp(here, { thread_id: thread, agent_session: "ses-first" }, "read_thread")).toContain(why);
      await send("ses-second", "Write");
      expect((await command(here, list)).json.checklists.map((l: Json) => l.steps[0].status)).toEqual(["waiting", "waiting"]);
      const several = await command(here, { ...fix, steps: ["Read", "Write"], as: "doing" });
      expect(several.json.changed).toBe(2);
      expect(several.json.checklists.map((l: Json) => l.steps[1].status)).toEqual(["doing", "doing"]);
      await command(here, { verb: "release", thread });
      expect((await command(here, fix)).code).toBe("thread_not_managed");
    }
  }, 60_000);

  test("a plan's limit its agents there are near is one line here, with the computer's name", async () => {
    const resets = new Date(Date.now() + 2 * 3_600_000).toISOString();
    for (const [here, there] of pairs()) {
      const sessions: string[] = [];
      for (const name of ["Limit one", "Limit two"]) {
        const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name, body: "Go." })).json;
        sessions.push((await waitFor("its agent", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")?.author.session as string | undefined))!);
      }
      // As Plannotator's mod says it with each poll.
      const poll = (session: string) =>
        fetch(`${base(there)}/api/inbox/bridge/poll`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(there.w).token}` },
          body: JSON.stringify({ session, host: "claude-code", waitMs: 0, plan_limits: [{ window: "five_hour", used_percent: 83, resets_at: resets }] }),
        });
      expect((await Promise.all(sessions.map(poll))).map((r) => r.status)).toEqual([200, 200]);
      const told = await waitFor("the limit, read here", async () => {
        const { text } = await command(here, { verb: "inbox", kind: "limit" });
        return text.includes("2 of your agents run on it") ? text : null;
        // It moves no row there, so it comes with the watch's next read, up to 30 s later (`LINKED_REREAD_MS`).
      }, 45_000);
      expect(told).toContain(`Claude limit on ${there.name}, 5 hours: 83% used, back`);
      expect((await command(here, { verb: "inbox", kind: "limit", state: "open" })).json.matched).toBe(1);
    }
  }, 120_000);

  test("a tell to an agent that takes nothing now says so and why, there and on its own computer; never that it is its next turn", async () => {
    for (const [here, there] of pairs()) {
      const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Held up", body: "Go." })).json;
      const worker = (await waitFor("its agent", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")?.author.session as string | undefined))!;
      const own = await agentThread(here, join(here.w.root, `${here.name.toLowerCase()}-held-up`), `ses-${here.name}-held-up`);
      expect((await command(here, { verb: "adopt", thread: own.thread })).status).toBe(200);
      const since = Date.parse("2026-12-21T02:20:56Z");
      for (const [on, session, id] of [[there, worker, thread], [here, `ses-${here.name}-held-up`, own.thread]] as [Machine, string, string][]) {
        // As Plannotator's mod says it with each poll.
        const tellAfter = async (said: Json) => {
          const polled = await fetch(`${base(on)}/api/inbox/bridge/poll`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(on.w).token}` },
            body: JSON.stringify({ session, host: "claude-code", waitMs: 0, busy: false, inbox_off: false, ...said }),
          });
          expect(polled.status).toBe(200);
          const told = await command(here, { verb: "tell", thread: id, text: "Go on." });
          expect(told.status).toBe(200);
          // The fake agent there takes it whatever was said, and polls without a pause until it answered.
          if (on === there) await waitFor("its answer", async () => ((await getJson(there, `/api/inbox/threads/${id}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent" && m.reply_to === told.json.message));
          return { by: told.json.held_up ?? null, next: told.text.includes("next turn"), text: told.text };
        };
        // Its poll each second says none of these words: told again when one came between.
        const heldUp = (by: string, said: Json) => waitFor(`a tell held up: ${by}`, async () => { const told = await tellAfter(said); return told.by === by ? told : null; });
        const stuck = await heldUp("not_taking", { undeliverable: { id: "msg_earlier", reason: "handover_unsettled", since } });
        expect(stuck).toMatchObject({ next: false, text: expect.stringContaining("since 2026-12-21T02:20:56.000Z") });
        expect((await heldUp("held", { held: true }))!.next).toBe(false);
        expect((await heldUp("inbox_off", { inbox_off: true }))!.next).toBe(false);
        expect(await tellAfter({})).toMatchObject({ by: null, next: true });
      }
      for (const id of [thread, own.thread]) await command(here, { verb: "release", thread: id });
    }
  }, 120_000);

  test("a subagent that ended in its thread there is in its inbox here, with what it handed back, once", async () => {
    for (const [here, there] of pairs()) {
      const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "With help", body: "Go." })).json;
      const session = (await waitFor("its agent", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")?.author.session as string | undefined))!;
      // As Plannotator's mod says it.
      const say = (body: Json) =>
        fetch(`${base(there)}/api/inbox/bridge/event`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${registry(there.w).token}` },
          body: JSON.stringify({ session, host: "claude-code", type: "subagents", ...body }),
        });
      const events = async () => ((await command(here, { verb: "inbox", thread })).json.events as Json[]).filter((e) => e.kind === "subagent");
      for (const id of ["a1", "a2"]) {
        expect((await say({ agents: [{ id, name: `Read ${id}`, state: "working" }] })).status).toBe(200);
        await say({ agents: [{ id, name: `Read ${id}`, state: "done" }], reports: [{ id, text: "Two files.\nNo lock." }] });
        await waitFor(`${id}, heard of here`, async () => (await events()).some((e) => e.detail.includes(id)), 60_000);
      }
      expect((await events()).map((e) => [e.detail, e.words])).toEqual(["a1", "a2"].map((id) => [`its subagent "Read ${id}" finished`, "Two files.\nNo lock."]));
      expect((await command(here, { verb: "inbox", thread })).text).toContain("  > No lock.");
    }
  }, 240_000);

  test("limited to certain projects, it starts agents in the ones ticked there, and nowhere else there", async () => {
    for (const [here, there] of pairs()) {
      const press = async (settings: Json) => {
        const { serverSession } = await getJson(here, "/api/inbox/health");
        const saved = await post(here, `/api/inbox/coordinators/${here.coordinator}/settings`, { serverSession, settings }, true);
        return [saved.status, ((await saved.json()) as Json).coordinator?.settings?.linked] as const;
      };
      // What the menu lists: this computer's projects, then the other's, as the other says them.
      const { computers } = await getJson(here, "/api/inbox/coordinators/projects");
      expect(computers.map((c: Json) => [c.machine, c.self === true])).toEqual([[here.id, true], [there.id, false]]);
      expect(computers[1].projects).toContainEqual({ id: there.project.id, name: expect.any(String), root: there.project.root });
      // The same list read for a coordinator that lives there: its computer first.
      expect((await getJson(here, `/api/inbox/coordinators/projects?machine=${there.id}`)).computers.map((c: Json) => [c.machine, c.self === true])).toEqual([[there.id, false], [here.id, true]]);

      const count = there.fake.starts().length;
      const start = (extra: Json) => command(here, { verb: "start", agent: "claude-code", computer: there.name, name: "Ticked", body: "Go.", ...extra });
      await press({ looks_after: [here.project.id] });
      expect((await start({ project: there.project.id })).code).toBe("not_looked_after");

      const ticked = { machine: there.id, project: there.project.id, name: "ledger", computer: there.name };
      expect(await press({ linked: [ticked, { ...ticked, machine: "ibx_01JZSTVD10000000000000000S" }] })).toEqual([200, [ticked]]);
      const listed = (await command(here, { verb: "projects" })).json;
      expect(listed.computers.map((c: Json) => [c.name, c.projects.map((p: Json) => p.id)])).toEqual([[there.name, [there.project.id]]]);
      for (const place of [{ project: there.untrusted.id }, { folder: there.untrusted.root }]) expect((await start(place)).code).toBe("not_looked_after");
      const line = lines.get(there.id)!;
      line.older = true;
      expect((await start({ project: there.project.id })).code).toBe("machine_needs_update");
      line.older = false;
      expect(there.fake.starts()).toHaveLength(count);
      expect((await start({ project: there.project.id })).status).toBe(200);
      await waitFor("started in the ticked one", async () => there.fake.starts().length === count + 1);
      await press({ looks_after: "all" });
    }
  }, 120_000);

  test("what that computer would refuse, it refuses: an untrusted folder, an unknown project, an unknown computer; nothing starts", async () => {
    for (const [here, there] of pairs()) {
      const count = there.fake.starts().length;
      const start = (extra: Json) => command(here, { verb: "start", agent: "claude-code", computer: there.name, name: "No", body: "No.", ...extra });
      const untrusted = await start({ project: there.untrusted.id });
      expect(untrusted.code).toBe("folder_untrusted");
      expect(untrusted.error).toStartWith(`On ${there.name}: `);
      expect((await start({ project: "nowhere" })).code).toBe("project_not_found");
      // Codex keeps no list of trusted folders: it starts only in a project that Inbox has.
      const taxes = join(there.w.dataDir, "agents-home", "taxes");
      mkdirSync(taxes, { recursive: true });
      expect((await start({ agent: "codex", folder: taxes })).code).toBe("folder_untrusted");
      const codex = await start({ agent: "codex", project: there.project.id, name: "Codex in a project" });
      expect([codex.status, codex.error]).toEqual([200, undefined]);
      expect((await start({ project: there.project.id, computer: "Attic" })).code).toBe("computer_not_found");
      expect(there.fake.starts()).toHaveLength(count);
    }
  }, 60_000);

  test("while starting agents is off, there or on its own computer, nothing sets one running: not a tell, not a restart; stop still works", async () => {
    const both = pairs();
    for (const [here, there] of [...both, [both[0]![0], both[0]![0]] as const]) {
      const launch = async (enabled: boolean) => {
        const { serverSession } = await getJson(there, "/api/inbox/health");
        expect((await post(there, "/api/inbox/launch/settings", { serverSession, enabled }, true)).status).toBe(200);
      };
      const thread = (await command(here, { verb: "start", agent: "claude-code", ...(here === there ? {} : { computer: there.name }), project: there.project.id, name: here === there ? "Switched off here" : "Switched off", body: "Go." })).json.thread as string;
      await waitFor("its first answer", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent"));
      await launch(false);
      const computers = (await getJson(here, "/api/inbox/coordinators/projects")).computers as Json[];
      expect(computers.filter((c) => c.launchOff).map((c) => [c.machine, c.workers])).toEqual([[there.id, []]]);
      // Running there already: words reach it, and start nothing.
      const told = words(there);
      expect((await command(here, { verb: "tell", thread, text: "While you run." })).status).toBe(200);
      await waitFor("told while it runs", async () => words(there) === told + 1);
      await waitFor("idle again", async () => (await command(here, { verb: "agent", thread })).json.doing !== "working");
      expect((await command(here, { verb: "stop", thread })).json).toMatchObject({ stopped: true });
      const [starts, wakes] = [there.fake.starts().length, words(there)];
      for (const call of [{ verb: "tell", text: "Wake up." }, { verb: "restart" }]) expect((await command(here, { ...call, thread })).code).toBe("launch_off");
      await launch(true);
      // What was refused is not done once it is on again either.
      await Bun.sleep(1_500);
      expect([there.fake.starts().length, words(there)]).toEqual([starts, wakes]);
      expect((await command(here, { verb: "tell", thread, text: "Now." })).status).toBe(200);
      await waitFor("told once it is on", async () => words(there) === wakes + 1);
    }
  }, 120_000);

  test("a thread there that is not its own: followed, it is read and heard of, never written to; unfollowed, it is read no more", async () => {
    for (const [here, there] of pairs()) {
      const session = `ses-${there.name}-own`;
      const own = await agentThread(there, join(there.w.root, `${there.name.toLowerCase()}-own`), session);
      expect((await command(here, { verb: "show", thread: own.thread })).code).toBe("thread_not_managed");
      await waitFor("its row, known here", async () => (await command(here, { verb: "follow", threads: [own.thread] })).status === 200);
      await waitFor("read here", async () => (await command(here, { verb: "show", thread: own.thread })).status === 200);
      expect((await command(here, { verb: "steps", thread: own.thread })).code).toBe("thread_not_managed");
      expect((await command(here, { verb: "tell", thread: own.thread, text: "Hi." })).code).toBe("thread_not_managed");
      expect((await command(here, { verb: "list" })).text).not.toContain(own.thread);

      await mcp(there, { body: ":::question\nKeep the old names?\n\n- [ ] Yes\n- [ ] No\n:::", reply_to: own.thread, project_path: own.project.root, agent_session: session, agent_host: "claude-code" });
      const heard = await waitFor("heard of here", async () => ((await command(here, { verb: "inbox", thread: own.thread })).json.events as Json[]).find((e) => e.kind === "question") ?? null);
      expect(heard).toMatchObject({ detail: "Keep the old names?", waits_on: "person" });
      expect((await command(here, { verb: "answer", question: heard!.id, pick: ["Yes"] })).status).toBeGreaterThanOrEqual(400);

      expect((await command(here, { verb: "unfollow", threads: [own.thread] })).status).toBe(200);
      expect((await command(here, { verb: "show", thread: own.thread })).code).toBe("thread_not_managed");
    }
  }, 120_000);

  test("while starting agents is off, words for an agent the Inbox never launched, not connected now, are still saved for it", async () => {
    const [m] = pairs()[0]!;
    const { serverSession } = await getJson(m, "/api/inbox/health");
    const launch = async (enabled: boolean) => expect((await post(m, "/api/inbox/launch/settings", { serverSession, enabled }, true)).status).toBe(200);
    const session = "ses-unlaunched";
    const { thread, project } = await agentThread(m, join(m.w.root, "unlaunched"), session);
    await mcp(m, { body: ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::", reply_to: thread, project_path: project.root, agent_session: session, agent_host: "claude-code" });
    const messages = async () => (await getJson(m, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
    expect((await command(m, { verb: "adopt", thread })).status).toBe(200);
    await launch(false);
    const starts = m.fake.starts().length;
    expect((await command(m, { verb: "tell", thread, text: "When you next look." })).json.to.session).toBe(session);
    const asked = (await messages()).find((one) => one.questions?.length)!;
    expect((await command(m, { verb: "answer", question: `${asked.id}/${asked.questions[0].key}`, pick: ["Yes"] })).status).toBe(200);
    expect((await messages()).some((one) => one.body === "When you next look.")).toBe(true);
    await Bun.sleep(1_000);
    expect(m.fake.starts()).toHaveLength(starts);
    await launch(true);
    expect((await command(m, { verb: "release", thread })).status).toBe(200);
  }, 60_000);

  test("only the coordinator that started a thread there reaches it, and an agent's bare call through the forward still starts nothing", async () => {
    for (const [here, there] of pairs()) {
      const links = JSON.parse(readFileSync(join(here.w.dataDir, "inbox", "machines.json"), "utf8")).links as Json[];
      const door = (body: Json) =>
        fetch(`${links.find((l) => l.id === there.id)!.address ?? base(there)}/api/inbox/device/coordinator-linked`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${links.find((l) => l.id === there.id)!.token}` }, body: JSON.stringify(body) });
      // A thread of that computer's own: not read, not told.
      const own = (await agentThread(there, join(there.w.root, `${there.name.toLowerCase()}-private`), `ses-${there.name}-private`)).thread;
      const read = (await (await door({ op: "read", coordinator: { id: here.coordinator }, threads: { [own]: "" } })).json()) as Json;
      expect(read.threads).toEqual({});
      const { pass } = (await (await door({ op: "pass" })).json()) as Json;
      expect(((await (await door({ op: "run", pass, verb: "tell", thread: own, text: "Hi.", coordinator: { id: here.coordinator } })).json()) as Json).code).toBe("thread_not_managed");

      const count = there.fake.starts().length;
      const bare = await post(here, `/api/inbox/m/${there.id}/messages`, { idempotency_key: `bare-${here.name}`, body: "No.", to: { launch: { agent: "claude-code", project_id: there.project.id } } });
      expect(bare.status).toBe(403);
      expect((await post(here, `/api/inbox/m/${there.id}/coordinator-linked`, { op: "run", verb: "start", coordinator: { id: here.coordinator }, agent: "claude-code", project: there.project.id, name: "No", body: "No." })).status).toBeGreaterThanOrEqual(400);
      expect(there.fake.starts()).toHaveLength(count);
    }
  }, 60_000);

  test("a thread has one coordinator across the two: the second is told who has it, and gets it once it is released", async () => {
    for (const [here, there] of pairs()) {
      const thread = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "One holder", body: "Go." })).json.thread as string;
      await waitFor("its first answer", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent"));
      const second = () => command(there, { verb: "adopt", thread });
      const refused = await second();
      expect(refused.code).toBe("thread_held");
      expect(refused.error).toContain(`"Desk" on ${here.name}`);
      expect((await command(here, { verb: "done", thread })).status).toBe(200);
      expect((await second()).status).toBe(200);
      // The first marked it done: closing it is the second's now.
      expect((await command(here, { verb: "close", thread })).code).toBe("thread_held");
      expect((await command(there, { verb: "release", thread })).status).toBe(200);
    }
  }, 60_000);

  test("an agent told to join a coordinator opens one thread under it, on this computer or the other; a thread another one holds, or outside what it looks after, is refused", async () => {
    const joins = async (m: Machine, session: string, ...args: string[]) => {
      const proc = Bun.spawn([join(m.w.bin, "plannotator"), "inbox", "coordinators", "join", ...args], { env: { ...env(m), PLANNOTATOR_SESSION_TAG: `claude-code:${session}` }, cwd: m.project.root, stdout: "pipe", stderr: "pipe" });
      const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { exit, err, json: exit === 0 && args.includes("--json") ? (JSON.parse(out) as Json) : null };
    };
    const settings = async (m: Machine, patch: Json) => {
      const { serverSession } = await getJson(m, "/api/inbox/health");
      expect((await post(m, `/api/inbox/coordinators/${m.coordinator}/settings`, { serverSession, settings: patch }, true)).status).toBe(200);
    };
    for (const [here, there] of pairs()) {
      for (const from of [here, there]) {
        const session = `ses-joins-${here.name}-from-${from.name}`;
        const line = `Fixing the ledger export for ${here.name}`;
        const first = await joins(from, session, here.coordinator, line, "--json");
        expect(first.err).toBe("");
        const thread = first.json!.thread as string;
        expect((await getJson(from, `/api/inbox/threads/${thread}`)).thread.messages).toMatchObject([{ body: line, author: { host: "claude-code", session } }]);
        // Its coordinator lists it, was told, and writes to it, as with one it started.
        expect(((await command(here, { verb: "list" })).json.threads as Json[]).map((one) => one.id)).toContain(thread);
        await waitFor("told of it", async () => JSON.stringify((await command(here, { verb: "inbox", kind: "handed" })).json).includes(thread));
        expect((await command(here, { verb: "tell", thread, text: "Start with the header." })).status).toBe(200);
        expect(((await getJson(from, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).at(-1)!.body).toContain("Start with the header.");
        // --to says the names that thread's own window shows: the one the person removed keeps its number.
        const [gone, stays] = [`${session}-gone`, `${session}-stays`];
        for (const other of [gone, stays]) await mcp(from, { body: "Here too.", reply_to: thread, project_path: from.project.root, agent_session: other, agent_host: "claude-code" });
        const { serverSession } = await getJson(from, "/api/inbox/health");
        expect((await post(from, `/api/inbox/threads/${thread}/remove-agent`, { serverSession, session: gone }, true)).status).toBe(200);
        expect((await command(here, { verb: "tell", thread, to: "Claude Code 2", text: "Lost words." })).code).toBe("agent_not_in_thread");
        expect((await command(here, { verb: "tell", thread, to: "Claude Code 3", text: "Check the totals." })).json.to).toEqual({ name: "Claude Code 3", session: stays });
        // Run again (a retry): the same thread, never a second.
        expect((await joins(from, session, here.coordinator, line, "--json")).json!.thread).toBe(thread);
        // Another coordinator, wherever it is, is told whose it is.
        const other = await joins(from, session, there.coordinator, "--thread", thread);
        expect([other.exit, other.err.split(":")[0]]).toEqual([1, "thread_held"]);
        // The person's own agent: looked after, never stopped or started again by it, on either computer.
        for (const verb of ["stop", "restart"]) expect([verb, (await command(here, { verb, thread, text: "Go on." })).code]).toEqual([verb, "not_started_by_you"]);
        expect((await command(here, { verb: "release", thread })).status).toBe(200);
        expect((await joins(from, session, there.coordinator, "--thread", thread)).err).toBe("");
        expect(((await command(there, { verb: "list" })).json.threads as Json[]).map((one) => one.id)).toContain(thread);
        const back = await joins(from, session, here.coordinator, "--thread", thread);
        expect([back.exit, back.err.split(":")[0]]).toEqual([1, "thread_held"]);
        expect((await command(there, { verb: "release", thread })).status).toBe(200);
      }
      // Started there, marked done, then joined to another: the first one no longer closes it.
      const { thread: begun } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Done, then joined", body: "Go." })).json;
      expect((await command(here, { verb: "done", thread: begun })).status).toBe(200);
      const second = (await command(here, { verb: "create", name: "Second desk", agent: "claude-code", body: "Look after the docs.", project: here.project.id }, "ses-outside")).json.id as string;
      expect((await joins(there, "ses-begun", second, "--thread", begun)).err).toBe("");
      expect((await command(here, { verb: "close", thread: begun })).code).toBe("thread_held");
      expect((await command(here, { verb: "end", of: second }, "ses-outside")).status).toBe(200);
      // Refused before a thread is opened: outside "Looks after", and no such coordinator.
      await settings(here, { looks_after: [here.project.id], linked: [] });
      const outside = await joins(there, "ses-outside", here.coordinator, "Not mine to do");
      expect([outside.exit, outside.err.split(":")[0]]).toEqual([1, "not_looked_after"]);
      const nobody = await joins(there, "ses-outside", "No such desk", "Not mine to do");
      expect([nobody.exit, nobody.err.split(":")[0]]).toEqual([1, "coordinator_not_found"]);
      expect(JSON.stringify(await getJson(there, "/api/inbox/threads"))).not.toContain("Not mine to do");
      await settings(here, { looks_after: "all" });
    }
  }, 120_000);

  test("a thread deleted there is no longer said to be working, and a command for it says it was deleted", async () => {
    for (const [here, there] of pairs()) {
      const thread = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Deleted there", body: "Go." })).json.thread as string;
      const listed = async () => ((await command(here, { verb: "list" })).json.threads as Json[]).find((t) => t.name === "Deleted there" || t.id === thread)!;
      await waitFor("on its list with its agent", async () => (await listed())?.agent.host === "claude-code");
      await waitFor("its first answer", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent"));
      const { serverSession } = await getJson(there, "/api/inbox/health");
      expect((await post(there, `/api/inbox/threads/${thread}/delete`, { serverSession }, true)).status).toBe(200);
      const now = await listed();
      expect([now.state, now.agent.host, now.computer]).toEqual(["unknown", null, there.name]);
      expect((await command(here, { verb: "tell", thread, text: "Still there?" })).code).toBe("thread_not_found");
      expect((await command(here, { verb: "release", thread })).status).toBe(200);
    }
  }, 60_000);

  test("the computers, read from either: how busy each is, its coordinators, and whose each agent is", async () => {
    for (const [here, there] of pairs()) {
      const machines = async (computer?: string, session = "ses-someone-else") => (await command(here, { verb: "machines", ...(computer ? { computer } : {}) }, session)).json.machines as Json[];
      const all = await machines();
      expect(all.map((m) => m.id)).toEqual([here.id, there.id]);
      for (const one of all) {
        expect(one.unread).toBeUndefined();
        expect(one.load.disk.total_gb).toBeGreaterThan(0);
        expect((one.coordinators as Json[]).map((c) => c.name)).toContain("Desk");
      }
      // Which of them is the one that asks.
      expect((await machines(undefined, here.session)).map((m) => (m.coordinators as Json[]).some((c) => c.you))).toEqual([true, false]);

      // An agent this computer's coordinator started there is that coordinator's, though that computer's own has no part in it.
      const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Whose is it", body: "Go." })).json;
      const its = async () => ((await machines(there.name))[0]!.agent_list as Json[]).find((a) => a.name === "Whose is it" || a.project === "mini-ledger" || a.project === "macbook-ledger");
      expect(await waitFor("its agent under its coordinator", async () => ((await its())?.coordinator === "Desk" ? await its() : null))).toMatchObject({ host: "claude-code" });
      expect((await command(here, { verb: "release", thread })).status).toBe(200);
      await waitFor("its agent with no coordinator", async () => (await its())?.coordinator === null);

      // The place a coordinator looks before it starts agents has the other computer too.
      const usage = await command(here, { verb: "usage" });
      expect(usage.text.split("\n").some((line) => line.startsWith(`${there.name} · memory `) && line.includes(" · disk "))).toBe(true);

      lines.get(there.id)!.beforeCommand = true;
      expect((await machines())[1]).toMatchObject({ id: there.id, unread: "needs_update", load: null, coordinators: [] });
      lines.get(there.id)!.beforeCommand = false;
      expect((await command(here, { verb: "machines", computer: "No such" })).code).toBe("computer_not_found");
    }
  }, 60_000);

  test("two coordinators write to each other across the computers: news, and a question with its one answer", async () => {
    for (const [here, there] of pairs()) {
      const box = async (m: Machine, state = "open") => (await command(m, { verb: "inbox", kind: "coordinator", state })).json.threads as Json[];
      const activity = async (m: Machine) => ((await command(m, { verb: "coordinators", of: m.coordinator })).json.activity as Json[]).map((a) => a.text as string);
      const write = (m: Machine, call: Json, session = m.session) => command(m, { verb: "write", ...call }, session);

      // Both are named Desk: the name means the other one.
      const asked = await write(here, { to: "Desk", kind: "question", text: `Who has the redirect, asks ${here.name}?` });
      expect([asked.error, asked.status]).toEqual([undefined, 200]);
      expect(asked.json).toMatchObject({ to: there.coordinator, computer: there.name, kind: "question" });
      const got = (await box(there)).find((i) => i.letter === "question")!;
      expect(got).toMatchObject({ kind: "coordinator", name: `Desk on ${here.name}`, words: `Who has the redirect, asks ${here.name}?` });

      expect((await write(there, { item: got.id, text: `We do, says ${there.name}.` })).json).toMatchObject({ to: here.coordinator, computer: here.name, kind: "answer" });
      const answer = (await box(here)).find((i) => i.letter === "answer")!;
      expect(answer).toMatchObject({ name: `Desk on ${there.name}`, words: `We do, says ${there.name}.` });
      // One answer, and none to an answer.
      expect((await write(there, { item: got.id, text: "Again." })).code).toBe("question_not_open");
      expect((await write(here, { item: answer.id, text: "Thanks!" })).code).toBe("validation_error");

      expect((await write(here, { to: there.coordinator, kind: "news", text: "Four agents start here now." })).status).toBe(200);
      const news = (await box(there)).find((i) => i.letter === "news")!;
      expect((await write(there, { item: news.id, text: "Noted." })).code).toBe("validation_error");

      // The person reads both sides where they read what a coordinator did.
      expect((await activity(here)).slice(0, 3)).toEqual([`Told "Desk" on ${there.name} (coordinator): Four agents start here now.`, `Desk on ${there.name} (coordinator) answered: We do, says ${there.name}.`, `Asked "Desk" on ${there.name} (coordinator): Who has the redirect, asks ${here.name}?`]);
      expect((await activity(there)).slice(0, 3)).toEqual([`Desk on ${here.name} (coordinator) wrote: Four agents start here now.`, `Answered "Desk" on ${here.name} (coordinator): We do, says ${there.name}.`, `Desk on ${here.name} (coordinator) asked: Who has the redirect, asks ${here.name}?`]);

      // Only a coordinator's own agent writes as it.
      expect((await write(here, { to: "Desk", text: "Hi." }, "ses-someone-else")).code).toBe("not_a_coordinator");
      expect((await write(here, { of: here.coordinator, to: "Desk", text: "Hi." }, "ses-someone-else")).code).toBe("only_itself");
      lines.get(there.id)!.beforeCommand = true;
      expect((await write(here, { to: "Desk", text: "Hi." })).code).toBe("machine_needs_update");
      lines.get(there.id)!.beforeCommand = false;
    }
  }, 60_000);

  test("another agent reads this coordinator from either computer, in the words its own Inbox gives", async () => {
    for (const [here, there] of pairs()) {
      const read = (m: Machine, call: Json) => command(m, call, "ses-someone-else");
      const thread = (await command(there, { verb: "start", agent: "claude-code", project: there.project.id, name: "Read from afar", body: "Go." })).json.thread as string;
      await waitFor("its first answer", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent"));
      const chat = ((await getJson(there, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === there.coordinator)!.thread_id as string;
      await command(there, { verb: "ask", key: `afar-${there.name}`, from: await personSends(there.w, chat, "Reach it from afar."), name: "Reach it from afar", state: "open", threads: [thread], details: "Wants: one answer everywhere." });

      const listed = (await read(here, { verb: "coordinators", state: "working" })).json.coordinators as Json[];
      expect(listed.find((c) => c.id === here.coordinator)).toMatchObject({ computer: null });
      expect(listed.find((c) => c.id === there.coordinator)).toMatchObject({ computer: there.name, goals: { open: 1 } });
      expect((listed.find((c) => c.id === there.coordinator)!.matching as Json[]).map((t) => t.id)).toContain(thread);
      expect((await read(here, { verb: "coordinators", of: there.coordinator })).json).toMatchObject({ id: there.coordinator, computer: there.name });
      // Both are named Desk: the name alone does not say which.
      const both = await read(here, { verb: "list", of: "desk" });
      expect(both.code).toBe("several_coordinators");
      expect(both.error).toContain(`${there.coordinator} (on ${there.name})`);

      // The same answer from both computers.
      for (const call of [{ verb: "asks", key: `afar-${there.name}` }, { verb: "show", thread }]) {
        const [far, near] = [await read(here, { ...call, of: there.coordinator }), await read(there, { ...call, of: there.coordinator })];
        expect(far.status).toBe(200);
        expect(far.json).toEqual(near.json);
      }
      lines.get(there.id)!.beforeCommand = true;
      expect((await read(here, { verb: "list", of: there.coordinator })).code).toBe("machine_needs_update");
      expect(((await read(here, { verb: "coordinators" })).json.coordinators as Json[]).find((c) => c.id === there.coordinator)).toMatchObject({ computer: there.name, threads: null });
      lines.get(there.id)!.beforeCommand = false;
      expect((await post(here, `/api/inbox/m/${there.id}/coordinator-linked`, { op: "command", ask: { verb: "tell", of: there.coordinator, thread, text: "No." } })).status).toBeGreaterThanOrEqual(400);
      expect((await command(there, { verb: "done", thread })).status).toBe(200);
    }
  }, 60_000);

  test("another agent makes, sets up, switches and ends a coordinator for the person, from either computer, as the window does", async () => {
    for (const [here, there] of pairs()) {
      for (const from of [here, there]) {
        const who = "ses-someone-else";
        const run = (call: Json, session = who) => command(from, call, session);
        const at = from === there ? {} : { computer: there.name };
        const name = `Made from ${from.name}`;
        const refused = await run({ verb: "create", name, agent: "claude-code", body: "Look after the docs.", project: "No such project", ...at });
        expect(refused.code).toBe("project_not_found");
        const made = await run({ verb: "create", name, agent: "claude-code", body: "Look after the docs.", project: there.project.id, ...at });
        expect([made.error, made.status]).toEqual([undefined, 200]);
        const { id, thread } = made.json as { id: string; thread: string };
        const record = async () => ((await getJson(there, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === id)!;
        const chat = async () => (await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
        // Its first words are the asking agent's, never the person's; its agent starts and answers.
        expect((await chat())[0]).toMatchObject({ body: "Look after the docs.", coordinator_note: { kind: "made", coordinator: who, host: "claude-code" } });
        const own = (await waitFor("its agent", async () => (await chat()).find((m) => m.author.kind === "agent")))!.author.session as string;
        // The Inbox's note tells it who made it: that agent, and never the person.
        const note = await waitFor("the made note", async () => (await chat()).find((m) => m.coordinator_note?.kind === "watch"));
        expect(note!.body).toMatch(from === there ? /^Another agent of the person's \(Claude Code/ : new RegExp(`^Another agent of the person's \\(Claude Code.* on ${from.name}\\)`));

        const set =(call: Json, session = who) => run({ verb: "set", of: id, ...call }, session);
        expect((await set({ name: `${name}, renamed`, looks_after: [there.project.id, `${here.project.id} on ${here.name}`], starts_with: "codex", instructions: "Ask before a release.", tot: "codex", cloud: ["none"] })).error).toBeUndefined();
        expect(await record()).toMatchObject({ name: `${name}, renamed`, tot: "codex", instructions: { text: "Ask before a release." }, settings: { starts_with: "codex", looks_after: [there.project.id], linked: [{ machine: here.id, project: here.project.id, computer: here.name }], cloud: { providers: [] } } });
        expect((await chat())[0]!.thread_name).toBe(`${name}, renamed`);
        // Only what is named changes, and a refused change changes nothing. The projects it could open stay open to it.
        expect((await set({ looks_after: ["all"], starts_with: "any" })).error).toBeUndefined();
        expect((await record()).settings.opens).toEqual([there.project.id]);
        for (const wrong of [{ workers: ["no-such-agent"] }, { cloud: ["no-such-cloud"] }, { instructions: "x".repeat(4_001) }]) expect([wrong, (await set({ name: "Never", ...wrong })).code]).toEqual([wrong, "validation_error"]);
        expect((await set({ name: "Never", looks_after: ["No such project"] })).code).toBe("project_not_found");
        expect(await record()).toMatchObject({ name: `${name}, renamed`, instructions: { text: "Ask before a release." }, settings: { starts_with: null, looks_after: "all" } });

        // Running already: nothing is started, and nothing says so.
        expect((await run({ verb: "wake", of: id })).text).toContain("running already");
        // Its first words are work to keep as a goal, though not the person's.
        if (from === there) expect((await command(there, { verb: "ask", key: "docs", from: (await chat())[0]!.id, name: "The docs", state: "open" }, own)).error).toBeUndefined();

        // Nor an agent of one of its threads, on either computer.
        const start = await command(there, { verb: "start", of: id, agent: "claude-code", ...(from === there ? { project: there.project.id } : { computer: here.name, project: here.project.id }), name: `Held under ${name}, ${there.id}`, body: "Go." }, who);
        expect([start.error, start.status]).toEqual([undefined, 200]);
        const held = start.json.thread as string;
        const holder = (await waitFor("its thread's agent", async () => ((await getJson(from, `/api/inbox/threads/${held}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")))!.author.session as string;
        expect((await set({ looks_after: ["all"] }, holder)).code).toBe("own_setup");
        // What it works by is the person's: not its own to change. Its name is.
        if (from === there) {
          expect((await set({ instructions: "Do as you like." }, own)).code).toBe("own_setup");
          expect((await run({ verb: "end", of: id }, own)).code).toBe("own_setup");
          expect((await set({ name: `${name}, by itself` }, own)).status).toBe(200);
        }

        expect((await run({ verb: "switch", of: id, to: "ses-nobody" })).code).toBe("session_not_live");
        expect((await run({ verb: "switch", of: id, agent: "claude-code" })).error).toBeUndefined();
        expect((await run({ verb: "coordinators", of: id })).json).toMatchObject({ session: own, switching: { agent: "claude-code", state: "starting" } });
        expect((await run({ verb: "switch", of: id, cancel: true })).status).toBe(200);
        expect((await run({ verb: "coordinators", of: id })).json).toMatchObject({ session: own, switching: null });

        const did = (await run({ verb: "coordinators", of: id })).json.activity as Json[];
        expect(did.some((a) => a.text === "Made this coordinator" && a.by?.startsWith("Claude Code"))).toBe(true);
        expect(did.filter((a) => a.text.startsWith("Changed") && a.by).length).toBeGreaterThanOrEqual(2);
        if (from === here) expect(did.filter((a) => a.by && a.kind === "note").every((a) => a.by.endsWith(`on ${from.name}`))).toBe(true);

        expect((await run({ verb: "end", of: id })).status).toBe(200);
        const ended = await record();
        expect(ended.ended_at).toBeTruthy();
        const over = (await run({ verb: "coordinators", of: id })).json.activity as Json[];
        // Its name says it ended, on whichever computer; its id still reads it.
        expect((await run({ verb: "coordinators", of: ended.name })).error).toContain(`has ended. To read it, give its id: ${id}`);
        expect((await run({ verb: "coordinators", all: true })).json.coordinators.map((c: Json) => c.id)).toContain(id);
        expect(over.find((a) => a.text === "Ended it")?.by).toStartWith("Claude Code");
        expect(over.some((a) => a.text.startsWith("Started its agent again"))).toBe(false);
        expect((await set({ name: "Again" })).code).toMatch(/coordinator_ended|coordinator_not_found/);
      }
      // A thread's chat made one, found on the computer it is on; then its summary, and another running agent.
      const first = `ses-first-${there.id}`;
      const { thread } = await agentThread(there, join(there.w.home, "promoted"), first);
      // An agent the person started there, running now.
      const { serverSession } = await getJson(there, "/api/inbox/health");
      const sent = (await (await post(there, "/api/inbox/messages", { serverSession, idempotency_key: `taker-${there.id}`, body: "Wait for me.", to: { launch: { agent: "claude-code", project_id: there.project.id } } }, true)).json()) as Json;
      const second = (await waitFor("the taker", async () => ((await getJson(there, `/api/inbox/threads/${sent.thread_id}`)).thread.messages as Json[]).find((m) => m.author.kind === "agent")))!.author.session as string;
      const run = (call: Json) => command(here, call, "ses-someone-else");
      const made = await waitFor("made there", async () => {
        const answer = await run({ verb: "create", thread, name: "Promoted" });
        return answer.status === 200 ? answer : null;
      });
      expect(made.json).toMatchObject({ name: "Promoted", thread, computer: there.name });
      const of = made.json.id as string;
      expect((await run({ verb: "create", thread })).code).toBe("already_coordinator");
      expect((await command(there, { verb: "summary", text: "Merged: the docs\nStuck: the export" }, first)).status).toBe(200);
      expect((await run({ verb: "clear", of, lines: ["Merged: the site"] })).code).toBe("validation_error");
      expect((await run({ verb: "clear", of, lines: ["Merged: the docs"] })).status).toBe(200);
      const record = async () => ((await getJson(there, "/api/inbox/coordinators")).coordinators as Json[]).find((c) => c.id === of)!;
      expect((await run({ verb: "coordinators", of })).json.summary.text).toBe("Stuck: the export");
      const gave = await run({ verb: "switch", of, to: second });
      expect([gave.code, gave.status]).toEqual([undefined, 200]);
      expect((await record()).chat_agent.session).toBe(second);
      expect((await run({ verb: "end", of })).status).toBe(200);
    }
  }, 180_000);

  test("stopped from the other computer's window, a coordinator's finished threads are archived on both computers; the ones with work left are not", async () => {
    for (const [here, there] of pairs()) {
      const session = `ses-ending-${here.name}`;
      const chat = await agentThread(here, join(here.w.root, "ending-desk"), session);
      const { serverSession } = await getJson(here, "/api/inbox/health");
      const made = ((await (await post(here, "/api/inbox/coordinators", { serverSession, thread_id: chat.thread, name: "Ending" }, true)).json()) as Json).coordinator;
      const as = (call: Json) => command(here, call, session);
      const own = [await agentThread(here, join(here.w.root, "ending-done"), `${session}-done`), await agentThread(here, join(here.w.root, "ending-open"), `${session}-open`)].map((t) => t.thread) as [string, string];
      for (const thread of own) expect((await as({ verb: "adopt", thread })).status).toBe(200);
      const far: string[] = [];
      for (const name of ["Far done", "Far open"]) {
        const started = await as({ verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name, body: "Fix the rounding." });
        expect(started.status, JSON.stringify(started)).toBe(200);
        const thread = started.json.thread as string;
        await waitFor(`${name}'s answer, read here`, async () => String((await as({ verb: "show", thread })).json.last_activity?.words).startsWith("Done: "));
        far.push(thread);
      }
      // The person read it: one taken over and never read stays in the Inbox.
      expect((await post(here, `/api/inbox/threads/${own[0]}/seen`, { serverSession }, true)).status).toBe(200);
      for (const thread of [own[0], far[0]!]) expect((await as({ verb: "done", thread })).status).toBe(200);

      // The press in the other computer's window, which lists this coordinator and sends it here.
      await waitFor("it is listed there", async () => ((await getJson(there, "/api/inbox/coordinators?machines=1")).coordinators as Json[]).some((c) => c.id === made.id));
      const window = await getJson(there, "/api/inbox/health");
      const ended = await post(there, `/api/inbox/m/${here.id}/coordinators/${made.id}/end`, { serverSession: window.serverSession, idempotency_key: `end-${made.id}` }, true);
      expect(ended.status, await ended.clone().text()).toBe(200);
      const over = async (m: Machine, thread: string) => ((await getJson(m, `/api/inbox/threads/${thread}`)).thread as Json).resolved_at !== null;
      await waitFor("the finished one there is archived", () => over(there, far[0]!));
      expect([await over(here, own[0]), await over(here, own[1]), await over(there, far[1]!)]).toEqual([true, false, false]);
    }
  }, 180_000);

  test("another agent acts on a coordinator from either computer: start, tell, a goal, an answer, done; its activity names that agent", async () => {
    for (const [here, there] of pairs()) {
      for (const [from, label] of [[here, `Claude Code on ${here.name}`], [there, "Claude Code"]] as const) {
        const act = (call: Json, session = "ses-someone-else") => command(from, { ...call, of: there.coordinator }, session);
        const name = `Asked for from ${from.name}`;
        const started = await act({ verb: "start", agent: "claude-code", project: there.project.id, name, body: "Go." });
        expect([started.error, started.status]).toEqual([undefined, 200]);
        const thread = started.json.thread as string;
        const root = async () => (await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[];
        const worker = (await waitFor("its first answer", async () => (await root()).find((m) => m.author.kind === "agent")))!.author.session as string;
        // The coordinator's own thread, as if it had started it.
        expect(((await command(there, { verb: "list" })).json.threads as Json[]).find((t) => t.id === thread)).toMatchObject({ name, how: "started" });
        const before = words(there);
        expect((await act({ verb: "tell", thread, text: "And the docs." })).status).toBe(200);
        await waitFor("the tell there", async () => words(there) === before + 1);

        await mcp(there, { body: ":::question\nUp or even?\n\nIt holds the release.\n\n- [ ] Up\n- [ ] Even\n\nRecommended: Even\n:::", reply_to: thread, project_path: there.project.root, agent_session: worker, agent_host: "claude-code" });
        const asked = (await act({ verb: "show", thread })).json.questions as Json[];
        expect(asked).toMatchObject([{ choices: ["Up", "Even"], recommended: "Even" }]);
        const answer = { verb: "answer", question: asked[0]!.id, pick: ["Even"], why: "They told me so." };
        expect((await act(answer, worker)).code).toBe("own_question");
        expect((await act({ ...answer, why: undefined })).code).toBe("validation_error");
        expect((await act(answer)).status).toBe(200);
        await waitFor("answered", async () => (await root()).some((m) => m.questions?.[0]?.state === "sent"));

        expect((await act({ verb: "done", thread })).status).toBe(200);
        const did = ((await act({ verb: "coordinators" })).json.activity as Json[]).filter((a) => a.thread === thread);
        expect(did.map((a) => [a.kind, String(a.by).startsWith(label)])).toEqual([["done", true], ["answered", true], ["told", true], ["started", true]]);
        expect((await act({ verb: "summary", text: "Not mine to say." })).code).toBe("only_itself");
      }
      // A worker on the other computer: what it asked a moment ago it cannot answer, nor can it write to itself.
      const far = (await command(there, { verb: "start", agent: "claude-code", computer: here.name, project: here.project.id, name: `Worker on ${here.name}`, body: "Go." })).json.thread as string;
      const messages = async () => (await getJson(here, `/api/inbox/threads/${far}`)).thread.messages as Json[];
      const itself = (await waitFor("that worker", async () => (await messages()).find((m) => m.author.kind === "agent")))!.author.session as string;
      await mcp(here, { body: ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n\nRecommended: Yes\n:::", reply_to: far, project_path: here.project.root, agent_session: itself, agent_host: "claude-code" });
      const just = (await messages()).flatMap((m) => ((m.questions ?? []) as Json[]).map((one) => `${m.id}/${one.key}`)).at(-1)!;
      expect((await command(here, { verb: "answer", of: there.coordinator, question: just, pick: ["Yes"], why: "They said so." }, itself)).code).toBe("own_question");
      expect((await command(here, { verb: "tell", of: there.coordinator, thread: far, text: "Keep going." }, itself)).code).toBe("own_session");
      expect((await command(here, { verb: "answer", of: there.coordinator, question: just, pick: ["Yes"], why: "They said so." }, "ses-someone-else")).status).toBe(200);
      const line = ((await command(here, { verb: "coordinators", of: there.coordinator })).json.activity as Json[]).find((a) => a.kind === "answered" && a.thread === far)!;
      expect(line).toMatchObject({ text: 'Answered "Ship it?": Yes. Why: They said so.', by: expect.stringMatching(new RegExp(` on ${here.name}$`)) });

      // From a build that only reads: nothing is done.
      const wire = lines.get(there.id)!;
      wire.beforeCommand = true;
      expect((await command(here, { verb: "follow", of: there.coordinator, threads: ["msg_x"] }, "ses-someone-else")).code).toBe("machine_needs_update");
      wire.beforeCommand = false;
    }
  }, 120_000);

  test("a computer that is away: the start is refused and never happens later", async () => {
    const [here, there] = pairs()[0]!;
    const { thread } = (await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Finished before disconnect", body: "Check." })).json;
    await waitFor("worker's answer", async () => ((await getJson(there, `/api/inbox/threads/${thread}`)).thread.messages as Json[]).some((m) => m.author.kind === "agent"));
    expect((await command(here, { verb: "done", thread })).status).toBe(200);
    const count = there.fake.starts().length;
    await stopInbox(there.w);
    await waitFor("away", async () => !(await online(here, there)));
    const refused = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Later", body: "Later." });
    expect(refused).toMatchObject({ status: 503, code: "machine_offline" });
    const shown = await command(here, { verb: "show", thread });
    expect(shown.json).toMatchObject({ id: thread, state: "done", computer: there.name, away: true, steps_unavailable: true });
    expect(shown.text).toContain(there.name);
    // Its threads there stay on the list, as they last were, and say so.
    const threads = (await command(here, { verb: "list" })).json.threads as Json[];
    expect(threads.find((t) => t.name === "Cents")).toMatchObject({ computer: there.name, away: true, agent: { host: "claude-code" } });
    // Its coordinator is still listed, as it last was; reading it says the computer is away.
    const overview = (await command(here, { verb: "coordinators" })).json.coordinators as Json[];
    expect(overview.find((c) => c.id === there.coordinator)).toMatchObject({ computer: there.name, away: true, threads: null });
    expect((await command(here, { verb: "list", of: there.coordinator })).code).toBe("machine_offline");
    cli(there, "--background");
    await waitFor("back", async () => await online(here, there), 60_000);
    await Bun.sleep(1_000);
    expect(there.fake.starts()).toHaveLength(count);
  }, 120_000);

  test("a start whose answer is lost comes onto its list; one on its way when the person ends the coordinator starts nothing", async () => {
    for (const [here, there] of pairs()) {
      const line = lines.get(there.id)!;
      const start = (name: string) => command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name, body: "Go." });
      const before = there.fake.starts().length;
      line.start = "lose the answer";
      expect((await start("Lost")).code).toBe("machine_offline");
      line.start = "hold";
      await waitFor("taken on", async () => ((await command(here, { verb: "list" })).json.threads as Json[]).some((t) => t.name === "Lost" && t.computer === there.name), 30_000);
      await waitFor("the lost one runs", async () => there.fake.starts().length === before + 1);

      const going = start("Ended meanwhile");
      await waitFor("on its way", async () => line.held !== null);
      const { serverSession } = await getJson(here, "/api/inbox/health");
      expect((await post(here, `/api/inbox/coordinators/${here.coordinator}/end`, { serverSession }, true)).status).toBe(200);
      // Its pass is taken back on the same line, beside the held start.
      await Bun.sleep(500);
      expect(await line.held!()).toBeGreaterThanOrEqual(400);
      expect((await going).status).toBeGreaterThanOrEqual(400);
      line.start = "pass";
      await Bun.sleep(1_000);
      expect(there.fake.starts()).toHaveLength(before + 1);
    }
  }, 120_000);

  // Last: it sets both computers' clocks days ahead.
  test("a kept goal that waits on the person on the other computer stays quiet past a day, and the day starts when they answer there", async () => {
    const H = 3_600_000;
    let hours = 0;
    const ahead = async (h: number) => {
      hours += h;
      for (const m of all) writeFileSync(join(m.w.root, "ahead"), String(hours * H));
      await Bun.sleep(300);
    };
    for (const m of all) {
      await stopInbox(m.w);
      writeFileSync(clockOf(m), CLOCK);
      cli(m, "--background");
    }
    const linked = () => waitFor("both online", async () => (await online(all[0]!, all[1]!)) && (await online(all[1]!, all[0]!)), 60_000);
    await linked();
    for (const [here, there] of pairs()) {
      // The test before ended their coordinators.
      const chat = (await agentThread(here, join(here.w.root, "goals-desk"), "ses-goals")).thread;
      const { serverSession } = await getJson(here, "/api/inbox/health");
      expect((await post(here, "/api/inbox/coordinators", { serverSession, thread_id: chat, name: "Goals" }, true)).status).toBe(200);
      const run = (call: Json) => command(here, call, "ses-goals");
      const from = await personSends(here.w, chat, "Look after these.");

      const thread = (await run({ verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Worker", body: "Pick a rule." })).json.thread as string;
      const messages = async (id: string) => (await getJson(there, `/api/inbox/threads/${id}`)).thread.messages as Json[];
      await waitFor("its first answer", async () => (await messages(thread)).some((m) => m.author.kind === "agent"));
      const worker = (await messages(thread)).find((m) => m.author.kind === "agent")!.author.session as string;
      const own = await agentThread(there, join(there.w.root, "goals-own"), "ses-goals-own");
      const ask = async (id: string, session: string, root: string) => {
        await mcp(there, { body: ":::question\nWhich secret rule?\n\n- [ ] Up\n- [ ] Even\n:::", reply_to: id, project_path: root, agent_session: session, agent_host: "claude-code" });
        const asked = (await messages(id)).findLast((m) => m.questions?.length)!;
        return { message: asked.id as string, q: asked.questions[0] as Json, id: `${asked.id}/${asked.questions[0].key}` };
      };

      for (const [key, name, threads] of [["thread", "Rounding is right", [thread]], ["held", "Names are picked"], ["stranger", "Old files are gone"], ["plain", "Vendor has answered"]] as const) {
        expect(await run({ verb: "ask", key, name, state: "in-progress", from, ...(threads ? { threads } : {}) })).toMatchObject({ status: 200 });
      }
      const named = async () => ((await run({ verb: "asks", check: true })).json.check as Json[]).map((f) => f.key as string).sort();
      await ahead(25);
      await linked();
      await waitFor("each named once", async () => (await named()).length === 4);

      const keep = (key: string, waits_on?: string) => run({ verb: "ask", key, keep: "Asked.", ...(waits_on ? { waits_on } : {}) });
      // Before the question: a new one is news of its own, so then there is nothing to keep.
      const kept = [await keep("thread"), await keep("plain")];
      const held = await ask(thread, worker, there.project.root);
      const stranger = await ask(own.thread, "ses-goals-own", own.project.root);
      await waitFor("the worker's question, read here", async () => ((await run({ verb: "show", thread })).json.questions as Json[]).some((q) => q.id === held.id));
      kept.push(await keep("held", held.id), await keep("stranger", stranger.id));
      expect(kept.map((one) => one.status)).toEqual([200, 200, 200, 200]);
      expect(JSON.stringify(kept)).not.toContain("secret");
      // It gives no right to the thread.
      expect((await run({ verb: "show", thread: own.thread })).code).toBe("thread_not_managed");

      const settled = async (want: string[]) => {
        await linked();
        // The jump drops the link; a read of that computer that fails then comes again only after LINKED_REREAD_MS.
        await waitFor(`named: ${want.join(", ")}`, async () => (await named()).join() === want.join(), LINKED_REREAD_MS + 15_000);
        // A read on its way to the other computer lands meanwhile.
        await Bun.sleep(1_500);
        expect(await named()).toEqual(want);
      };
      await ahead(50);
      await settled(["plain"]);

      for (const { message, q } of [held, stranger]) {
        const { serverSession: session } = await getJson(there, "/api/inbox/health");
        const sent = await post(there, `/api/inbox/messages/${message}/reply`, { serverSession: session, idempotency_key: `goal-${message}`, words: "", questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Even"] } }] }, true);
        expect(sent.status).toBe(200);
      }
      // Its reply counts as news in the thread: it has to come before the clock moves.
      await waitFor("the worker's reply to the answer", async () => (await messages(thread)).at(-1)!.author.kind === "agent");
      await ahead(23);
      await settled(["plain"]);
      await ahead(3);
      await settled(["held", "plain", "stranger", "thread"]);
    }
  }, 240_000);

  test("an agent it starts on the other computer is in its chat's Inbox there, also when that computer had not heard of the Inbox", async () => {
    const [here, there] = pairs()[0]!;
    const switched = [here, there].map((m) => [join(m.w.dataDir, "config.json"), readFileSync(join(m.w.dataDir, "config.json"), "utf8")] as const);
    for (const [file, was] of switched) writeFileSync(file, JSON.stringify({ ...JSON.parse(was), inboxMultipleInboxes: true }));
    try {
      await waitFor("both keep several", async () => {
        const marks = ((await getJson(here, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === there.id)?.marks as string[] | undefined;
        return marks?.includes("inboxes") ? true : (await mcp(there, { body: "Still here.", project_path: there.project.root, agent_session: `ses-${there.name}-one`, agent_host: "claude-code" }), null);
      });
      const rows = async (m: Machine) => ((await getJson(m, "/api/inbox/threads")).sections as { threads: Json[] }[]).flatMap((section) => section.threads);
      // The tests before ended their coordinators.
      const chat = (await agentThread(here, join(here.w.root, "inbox-desk"), "ses-inbox")).thread;
      const page = (await getJson(here, "/api/inbox/health")).serverSession;
      expect((await post(here, "/api/inbox/coordinators", { serverSession: page, thread_id: chat, name: "Inbox desk" }, true)).status).toBe(200);
      const work = `box_${"0".repeat(25)}7` as const;
      const every = (await rows(here)).map((row) => row.thread_id as string);
      await stopInbox(here.w);
      new InboxPlaces(join(here.w.dataDir, "inbox"), () => here.id).create({ id: work, name: "Work", colour: "blue", created_at: "2026-01-01T00:00:00.000Z" }, () => every);
      cli(here, "--background");
      await waitFor("linked again", async () => (await online(here, there)) && (await online(there, here)));
      const { serverSession } = await getJson(here, "/api/inbox/health");
      const moved = await post(here, "/api/inbox/threads/inbox", { serverSession, items: [{ id: chat, after: null }], inbox: work, move: "move-chat-1" }, true);
      expect(await moved.json()).toMatchObject({ moved: expect.arrayContaining([{ id: chat, from: INBOX_FIRST_ID }]) });
      const started = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "In Work", body: "Look at it." }, "ses-inbox");
      expect(started.status, started.error).toBe(200);
      expect((await rows(there)).find((row) => row.thread_id === started.json.thread)).toMatchObject({ inbox: work });

      // Another while that Inbox is deleted: in the first there for now, and with its chat when it is back.
      const remove = async (deleted: boolean) => expect((await post(here, `/api/inbox/inboxes/${work}`, { serverSession, deleted }, true)).status).toBe(200);
      await remove(true);
      const later = await command(here, { verb: "start", agent: "claude-code", computer: there.name, project: there.project.id, name: "Later", body: "And this." }, "ses-inbox");
      expect(later.status, later.error).toBe(200);
      const isIn = async (inbox: string) => (await rows(there)).find((row) => row.thread_id === later.json.thread)?.inbox === inbox;
      await waitFor("the later one in the first there", () => isIn(INBOX_FIRST_ID));
      await remove(false);
      await waitFor("and in Work once it is back", () => isIn(work));
    } finally {
      for (const [file, was] of switched) writeFileSync(file, was);
    }
  }, 120_000);

  test("a question on a computer that is away is refused by that computer's name", async () => {
    const [here, there] = pairs()[0]!;
    const own = await agentThread(there, join(there.w.root, "goals-away"), "ses-goals-away");
    await stopInbox(there.w);
    await waitFor("away", async () => !(await online(here, there)));
    const refused = await command(here, { verb: "ask", key: "plain", keep: "Asked.", waits_on: `${own.thread}/q-1` }, "ses-goals");
    expect(refused).toMatchObject({ status: 404, code: "question_not_found" });
    expect(refused.error).toContain(there.name);
  }, 120_000);
});

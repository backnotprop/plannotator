/**
 * A launched agent's Inbox tools on its boat machine (inbox-launch-boat-tools.ts), over the fake boat
 * (tests/helpers/fake-boat.ts: commands really run, in a folder per machine). The bar: what the agent does with its
 * tools there makes the thread it makes here, and it can only be itself.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAttachedLines, inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { boatFleet } from "./inbox-boat-fleet";
import type { BoatFetch } from "./inbox-boat-machine";
import { attachBoatProcess, boatChannels, startBoatProcess } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createInboxLaunch } from "./inbox-launch";
import { createLaunchBoat } from "./inbox-launch-boat";
import { boatFiles } from "./inbox-launch-boat-files";
import { createLaunchBoatTools, noAnswer, SCRIPT } from "./inbox-launch-boat-tools";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { agentMessage } from "./inbox-mcp-read";
import { createInboxSearchRoutes } from "./inbox-search";

// Real git and real processes, many of them, on a busy runner.
setDefaultTimeout(30_000);

const REPO = resolve(import.meta.dir, "../..");
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const CONFIG = '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n';

/** The Inbox's MCP context for a local agent, as the Inbox gives its own (the parts a send uses). */
const mcpOf = (store: InboxStore, sessionWakes?: InboxMcpContext["sessionWakes"]): InboxMcpContext => ({
  store,
  sessionWakes,
  stepsOn: () => true,
  searchIndex: createInboxSearchRoutes({ store, serverSession: "srv" }).index,
  findProjects: async (path) => ({ projects: store.projectByRoot(path) ? [store.projectByRoot(path)!] : [], unresolved: false }),
  baseUrl: () => "http://localhost:19432/",
  resolveProject: async (path) => store.projectByRoot(path) ?? store.ensureProject({ name: basename(path), root: path }),
  recordAttachments: (paths, _project, base) => recordInboxAttachments(store.dir, paths, { base, at: new Date().toISOString() }),
});

/**
 * One Inbox with a launched Codex (the fake), here or on the fake boat. Here its tools are the Inbox's own MCP server
 * behind the real shim's filling (apps/hook/server/inbox-mcp-shim.ts `fillInboxToolArguments`), as `plannotator inbox
 * mcp` does for a local Codex; there they are the boat tools.
 */
async function setup(onBoat: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".codex"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), CONFIG);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const fake = installFakeCodexLaunch(join(root, "fake"));
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    fake.endAll();
  });
  const store = InboxStore.open(dataDir);
  // A Codex thread's replies wake it, as the Inbox's own context says (`wake` is made below; read only when a call comes).
  const mcp = mcpOf(store, (host, session, meta) => wake.wakes(host, session, meta));

  // Here: `plannotator inbox mcp` is a stand-in that fills each call as the real shim does and posts it to the Inbox's /mcp.
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => createMcpHandler(() => createInboxMcpServer(mcp), { legacy: "stateless" }).fetch(req) });
  cleanup.push(() => void server.stop(true));
  writeFileSync(
    join(root, "shim.ts"),
    `import { fillInboxToolArguments } from ${JSON.stringify(join(REPO, "apps/hook/server/inbox-mcp-shim.ts"))};
let client = null, buf = "";
process.stdin.on("data", (c) => { buf += c; for (let at; (at = buf.indexOf("\\n")) >= 0; ) { const line = buf.slice(0, at); buf = buf.slice(at + 1); if (line.trim()) void one(JSON.parse(line)); } });
async function one(m) {
  if (m.method === "initialize") client = m.params?.clientInfo?.name ?? null;
  const res = await fetch(${JSON.stringify(`http://127.0.0.1:${server.port}/mcp`)}, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(fillInboxToolArguments(m, process.cwd(), "ses_local", null, client)) });
  for (const line of (await res.text()).split(/\\r?\\n/)) if (line.startsWith("data:")) process.stdout.write(line.slice(5).trim() + "\\n");
}
`,
  );
  writeFileSync(join(fake.bin, "plannotator"), `#!/bin/sh\nexec "${process.execPath}" "${join(root, "shim.ts")}"\n`);
  chmodSync(join(fake.bin, "plannotator"), 0o755);

  const boat = await fakeBoat({ path });
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const wait = () => Bun.sleep(5);
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait });
  cleanup.push(boat.stop, streams.close, fleet.close);
  const homeOf = (id: string) => boat.machines.get(id)!.home;
  const files = boatFiles({ key: FAKE_BOAT_KEY, fetch: boat.fetch, dir: store.dir, home: homeOf });
  const tools = createLaunchBoatTools({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, wait }, mcp, home: homeOf, files });
  const project = store.ensureProject({ name: "project", root: folder });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: join(home, ".codex") }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["plannotator"],
    boat: (launchDir) => createLaunchBoat({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait }, fleet, launchDir, tools, files, home: homeOf }),
  });
  cleanup.push(() => launch.stop());
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: [item.body, inboxAttachedLines(item)].filter(Boolean).join("\n\n"), url: "" }),
    deliver: (session, text, item) => launch.deliver("codex", session, text, item),
    launched: (session) => launch.launched("codex", session),
    extraClis: [],
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const look = () => (launch.sweep(true), void wake.sweep());

  const target = launch.target({ launch: { agent: "codex", project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Colours", body: "Hello.", resolveProject: async () => project });
  const first = store.startPersonThread({ project_id: project.id, body: "Hello.", to: prepared.to, idempotency_key: "first", thread_name: "Colours", launch: { ...prepared.launch, ...(onBoat ? { boat: true as const } : {}) } }).message;
  launch.begin(first);
  const said = (text: string) => until(`the turn "${text}"`, () => (look(), fake.turnTexts().some((t) => t.includes(text))));
  const idle = () => until("idle", async () => (look(), (await launch.runOf(first.id)) === null));
  const machine = () => [...boat.machines.values()][0]!;
  /** The agent's folder: the person's here, its own on the machine there. */
  const agentFolder = () => (onBoat ? join(machine().home, "project") : folder);
  const thread = () =>
    store.threadMessageIds(first.id).map((id) => {
      const m = store.message(id)!;
      return {
        by: m.author.kind,
        host: m.author.kind === "agent" ? m.author.host : null,
        name: m.author.kind === "agent" ? m.author.name : null,
        body: m.body,
        pictures: (m.inline_images ?? []).map((image) => ({ src: image.ref, name: image.name, kind: image.kind, same: readFileSync(inboxBlobPath(store.dir, image.sent_sha256)).equals(PNG) })),
        attachments: (m.attachments ?? []).map((a) => ({ name: a.name, kind: a.kind, size: a.size })),
        questions: store.questionsOf(id).map((q) => ({ prompt: q.prompt, choices: q.choices.map((c) => c.label), state: q.state })),
      };
    });
  const tool = async (call: { name: string; arguments: Record<string, unknown> }) => {
    const before = fake.calls().filter((c) => c.event === "tool").length;
    store.sendReply(first.id, { idempotency_key: `tool-${before}`, words: `TOOL:${JSON.stringify(call)}` });
    look();
    return until(`the tool ${call.name}`, () => (look(), fake.calls().filter((c) => c.event === "tool")[before] as { result: any } | undefined)).then((c) => c.result);
  };
  return { store, fake, boat, launch, tools, first, folder, dataDir, said, idle, thread, tool, look, agentFolder, machine };
}

const QUESTION = ["The button, as it is now:", "", "![screen](shot.png)", "", ":::question", "Which colour should it be?", "", "- [ ] Red", "- [ ] Blue", ":::"].join("\n");

async function ask(t: Awaited<ReturnType<typeof setup>>) {
  await t.said("Hello.");
  await t.idle();
  writeFileSync(join(t.agentFolder(), "shot.png"), PNG);
  const result = await t.tool({ name: "send_message", arguments: { reply_to: t.first.id, body: QUESTION } });
  const card = await until("the question", () => t.store.threadMessageIds(t.first.id).find((id) => t.store.questionsOf(id).length > 0));
  const q = t.store.questionsOf(card)[0]!;
  const saved = t.store.savePicks(card, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: q.prompt, selected: ["Blue"] } }], { unsentOnly: true, confirmFull: false });
  t.store.sendReply(card, { idempotency_key: "answer", questions: [{ key: q.key, revision: saved[0]!.revision }] });
  const turn = await until("the answer reaches the agent", () => (t.look(), t.fake.turnTexts().find((text) => text.includes("Blue") && !text.includes("TOOL:"))));
  await t.idle();
  // The rest of what it has, each answered as here: a read, a search, steps, a file, the files it may not send.
  writeFileSync(join(t.agentFolder(), "notes.md"), "# Notes\n\nBlue it is.\n");
  writeFileSync(join(t.agentFolder(), ".env"), "TOKEN=made-up\n");
  mkdirSync(join(t.agentFolder(), "sub"), { recursive: true });
  const more = [];
  for (const call of [
    { name: "read_thread", arguments: { thread_id: t.first.id } },
    { name: "search", arguments: { query: "colour" } },
    { name: "steps", arguments: { thread_id: t.first.id, steps: [{ step: "Pick a colour", status: "done" }] } },
    { name: "send_message", arguments: { reply_to: t.first.id, body: "My notes.", attachments: ["notes.md"] } },
    { name: "send_message", arguments: { reply_to: t.first.id, body: "The keys.", attachments: [".env"] } },
    { name: "send_message", arguments: { reply_to: t.first.id, body: "The folder.", attachments: ["sub"] } },
    { name: "send_message", arguments: { reply_to: t.first.id, body: "Nothing here.", attachments: ["gone.md"] } },
  ]) {
    more.push({ call: call.name, result: await t.tool(call) });
    await t.idle();
  }
  return { result, turn, more, thread: t.thread() };
}

test("a question with a picture from its machine, and the person's answer back: the thread is the one made here", async () => {
  // Each world talks at once after it starts, as a person's first message does (a launch idles on its sweeps).
  const here = await setup(false);
  const a = await ask(here);
  const there = await setup(true);
  const b = await ask(there);
  const plain = (value: unknown, t: typeof here) =>
    JSON.stringify(value, null, 1)
      .replaceAll(t.first.launch!.id, "LAUNCH")
      .replaceAll(t.agentFolder(), "FOLDER")
      .replaceAll(t.folder, "FOLDER")
      // A message's own file, where this agent can open it.
      .replaceAll(`${t.boat.machines.size > 0 ? t.machine().home : "-"}/.plannotator/files/`, "FILES/")
      .replaceAll(/[^"(\s]*\/inbox\/(uploads|blobs)\//g, "FILES/")
      .replaceAll(/(msg|prj|att)_\w+/g, "ID")
      .replaceAll(/[0-9a-f]{4}[0-9a-f-]{20,}/g, "ID")
      .replaceAll(/(\d{4}-\d\d-\d\d[T ])?\d\d:\d\d(:[\d.]+)?Z/g, "TIME")
      // Where its picture is on this computer: in the folder it worked in, or the Inbox's copy of the one on its machine.
      .replaceAll(/(70 B\): |"path": ")(FOLDER\/shot\.png|FILES\/ID)/g, "$1PICTURE");
  expect(plain(b, there)).toBe(plain(a, here));

  // It is the agent's own message, with its picture shown from the machine: the person's folder never had it.
  const asked = b.thread.find((m) => m.questions.length > 0)!;
  expect(asked).toMatchObject({ by: "agent", host: "codex", name: "Codex", pictures: [{ src: "shot.png", same: true }] });
  expect(existsSync(join(there.folder, "shot.png"))).toBe(false);
  expect(b.result.result.isError).toBeFalsy();
  expect(b.result.result.structuredContent.questions).toHaveLength(1);
  // The file it sent came from its machine and is kept: it opens with the machine gone.
  const notes = there.store.threadMessageIds(there.first.id).map((id) => there.store.message(id)!).find((m) => m.attachments?.length)!.attachments![0]!;
  await there.boat.stop();
  expect(readFileSync(notes.path, "utf8")).toBe("# Notes\n\nBlue it is.\n");
  // So does the picture its words show by a name that is only there: read_thread says where it is here.
  const shown = there.store.threadMessageIds(there.first.id).map((id) => there.store.message(id)!).find((m) => m.inline_images?.length)!;
  const [picture] = agentMessage(shown).pictures!;
  expect(picture!.ref).toBe("shot.png");
  expect(readFileSync(picture!.path).equals(Buffer.from(PNG))).toBe(true);
  expect(b.more[0]!.result.result.content[0].text).toContain("Pictures in the text: shot.png (image, ");
  // Refused as here, in its own terms: the path it named on its machine.
  const machineFolder = join(there.machine().home, "project");
  expect(b.more.filter((m) => m.result.result?.isError).map((m) => m.result.result.content[0].text)).toEqual([
    "validation_error: attachments[0]: .env: .env files are never attached (they hold secrets).",
    `validation_error: attachments[0]: ${machineFolder}/sub: a folder. Attach the files in it, or a zip of them.`,
    `validation_error: attachments[0]: ${machineFolder}/gone.md: no such file.`,
  ]);
  // One stream for the agent: its calls come with its output.
  expect(there.boat.openStreams()).toBe(1);
  // Nothing secret goes there: not in the script, its command, or any command sent.
  expect(SCRIPT).not.toContain(FAKE_BOAT_KEY);
  expect(JSON.stringify(there.boat.calls)).not.toContain(FAKE_BOAT_KEY);
  const config = there.fake.rpc("thread/start")[0]!.params.config["mcp_servers.plannotator-inbox"];
  expect(config).toEqual({ command: "sh", args: [`${there.machine().home}/.plannotator/inbox-mcp.sh`, there.machine().home], env: {} });
}, 60_000);


/**
 * The script alone, as its agent's process on a machine (no Codex): what the agent writes to it goes in, what it
 * answers comes out. The launch is prepared but never started, so its session is known only once `settle` says so.
 */
async function direct(times?: { commandMs?: number; workingMs?: number; fileMs?: number }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-direct-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [dataDir, folder] = ["data", "project"].map((name) => join(root, name)) as [string, string];
  for (const dir of [dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  // A Codex to prepare the launch with; it is never started.
  const path = `${installFakeCodexLaunch(join(root, "fake")).bin}:/usr/bin:/bin`;
  mkdirSync(join(root, ".codex"), { recursive: true });
  writeFileSync(join(root, ".codex", "config.toml"), CONFIG);
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: root,
    platform: process.platform,
    loginEnv: async () => ({ HOME: root, PATH: path, CODEX_HOME: join(root, ".codex") }),
    ownEnv: () => ({ HOME: root, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["plannotator"],
  });
  cleanup.push(() => launch.stop());
  const prepared = await launch.prepare(launch.target({ launch: { agent: "codex", project_id: project.id } })!, { name: "Direct", body: "Hello.", resolveProject: async () => project });
  const first = store.startPersonThread({ project_id: project.id, body: "Hello.", to: prepared.to, idempotency_key: "first", thread_name: "Direct", launch: { ...prepared.launch, boat: true } }).message;
  const SESSION = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0000";
  const settle = () => store.settleLaunch(first.id, { to: { host: "codex", session: SESSION }, session_ref: SESSION });

  const boat = await fakeBoat({ path: "/usr/bin:/bin" });
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const wait = () => Bun.sleep(5);
  // While `answersFail`, every write of an answer to the machine fails as a lost connection; nothing else does.
  // While `looksHang`, a look at the machine's files (a picture the body names) is never answered, as on a connection
  // that went dead: only its time limit ends it.
  // While `downloadsHang`, a file's download from the machine starts and never comes.
  const net = { answersFail: false, looksHang: 0, downloadsHang: false, commands: [] as string[] };
  const fetch: BoatFetch = (url, init) => {
    const body = String(init.body);
    net.commands.push(body);
    if ((net.looksHang > 0 && body.includes("readlink -f")) || (net.downloadsHang && url.startsWith("https://files.boat.invalid") && init.method === "GET")) {
      if (!url.startsWith("https://files.boat.invalid")) net.looksHang--;
      return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    return net.answersFail && body.includes("/.a.") ? Promise.reject(new Error("connection lost")) : boat.fetch(url, init);
  };
  const fleet = boatFleet(FAKE_BOAT_KEY, fetch, { wait });
  cleanup.push(boat.stop, streams.close, fleet.close);
  const machine = await fleet.up(null, "project");
  const there = join(boat.machines.get(machine)!.home, "project");
  mkdirSync(there, { recursive: true });
  const logs: string[] = [];
  const toolsWith = () => createLaunchBoatTools({ calls: { key: FAKE_BOAT_KEY, fetch, wait }, mcp: mcpOf(store), home: () => boat.machines.get(machine)!.home, files: boatFiles({ key: FAKE_BOAT_KEY, fetch, dir: store.dir, home: () => boat.machines.get(machine)!.home }), log: (line) => void logs.push(line), ...(times ? { times } : {}) });
  const place = { launchId: first.launch!.id, machine, here: folder, there, dir: join(root, "launch") };
  let tools = toolsWith();
  const inbox = await tools.ready(place, { id: first.launch!.id, agent: "codex", folder });

  const answers = new Map<number, any>();
  let out = "";
  const agent = await startBoatProcess(
    { key: FAKE_BOAT_KEY, fetch, streams, wait },
    machine,
    // Sent again after a second without an answer, where Codex's own wait is twenty.
    { argv: [inbox.command, ...inbox.args], cwd: there, env: { PLANNOTATOR_BOAT_RESEND: "10" } },
    {
      stdout(text) {
        out += text;
        for (let at = out.indexOf("\n"); at >= 0; at = out.indexOf("\n")) {
          const m = JSON.parse(out.slice(0, at));
          out = out.slice(at + 1);
          answers.set(m.id, m);
        }
      },
      channel: (line) => boatChannels.heard(fetch, machine, line),
      exit: () => {},
    },
  );
  let next = 0;
  const raw = (text: string) => boatChannels.heard(fetch, machine, text);
  const call = async (name: string, args: Record<string, unknown>) => {
    const id = ++next;
    await agent.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
    return id;
  };
  const answer = (id: number) => until(`the answer to ${id}`, () => answers.get(id));
  const agentMessages = () => store.threadMessageIds(first.id).map((id) => store.message(id)!).filter((m) => m.author.kind === "agent");
  return {
    store, boat, net, first, raw, agent, reattach: (ref: typeof agent.ref, heard: string[]) => attachBoatProcess({ key: FAKE_BOAT_KEY, fetch, streams, wait }, ref, { stdout: () => {}, channel: (line) => (heard.push(line), boatChannels.heard(fetch, machine, line)), exit: () => {} }), machineHome: () => boat.machines.get(machine)!.home, there, folder, logs, settle, call, answer, answers, agentMessages, SESSION,
    restart: async () => {
      tools.ended(first.launch!.id);
      tools = toolsWith();
      await tools.ready(place, { id: first.launch!.id, agent: "codex", folder });
    },
  };
}

test("a call made before its session is known waits for it, then is that session's", async () => {
  const t = await direct();
  const id = await t.call("send_message", { reply_to: t.first.id, body: "Starting on it." });
  await Bun.sleep(1_500);
  expect(t.answers.has(id)).toBe(false);
  expect(t.agentMessages()).toHaveLength(0);
  t.settle();
  expect((await t.answer(id)).result.isError).toBeFalsy();
  expect(t.agentMessages().map((m) => m.author)).toEqual([{ kind: "agent", host: "codex", session: t.SESSION, name: "Codex" }]);
}, 20_000);

test("it can only be itself: another session or host, or a project the Inbox has not, is refused and nothing is written", async () => {
  const t = await direct();
  t.settle();
  const refused = [
    ["send_message", { reply_to: t.first.id, body: "As someone else.", agent_session: "0199aaaa-bbbb-7ccc-8ddd-000000000001" }, "agent_session"],
    ["send_message", { reply_to: t.first.id, body: "As Claude.", agent_host: "claude-code" }, "agent_host"],
    ["send_message", { body: "Elsewhere.", project_path: "/srv/another-project" }, "project_path"],
  ] as const;
  for (const [name, args, field] of refused) {
    const answer = await t.answer(await t.call(name, args));
    expect(answer.result.isError).toBe(true);
    expect(answer.result.content[0].text).toStartWith(`${field}: `);
  }
  expect(t.agentMessages()).toHaveLength(0);
  // Its own folder on its machine is its project here.
  const own = await t.answer(await t.call("send_message", { body: "A new thread from my folder.", subject: "Mine", project_path: t.there, agent_session: t.SESSION }));
  expect(own.result.isError).toBeFalsy();
  expect(own.result.structuredContent.project.root).toBe(t.there);
  expect(t.store.message(own.result.structuredContent.message_id)!.project_id).toBe(t.first.project_id);
}, 20_000);

test("answers lost on the way, a dropped stream and an Inbox that restarts: every message posted once", async () => {
  const t = await direct();
  t.settle();
  // The answer's write reaches the machine but its own answer is lost: written again, the same.
  t.boat.loseAnswers(2);
  expect((await t.answer(await t.call("send_message", { reply_to: t.first.id, body: "One." }))).result.isError).toBeFalsy();
  // The stream drops as the call goes out: it goes on at the same byte.
  const dropped = await t.call("send_message", { reply_to: t.first.id, body: "Two." });
  t.boat.drop();
  expect((await t.answer(dropped)).result.isError).toBeFalsy();
  // The Inbox posts, then every try to answer is lost, then it restarts: the call comes again and is the same message.
  const before = t.logs.length;
  t.net.answersFail = true;
  const lost = await t.call("send_message", { reply_to: t.first.id, body: "Three." });
  await until("the answer given up on", () => t.logs.length > before);
  expect(t.agentMessages()).toHaveLength(3);
  t.net.answersFail = false;
  await t.restart();
  const three = await t.answer(lost);
  expect(three.result.structuredContent.replayed).toBe(true);
  expect(t.agentMessages().map((m) => m.body)).toEqual(["One.", "Two.", "Three."]);
  // It heard no answer and sends the same words again as a new call, with the key the error named: still one message.
  const key = t.agentMessages().at(-1)!.idempotency_key!;
  expect(key).toMatch(/^boat-[0-9a-f]{16}$/);
  const again = await t.answer(await t.call("send_message", { reply_to: t.first.id, body: "Three.", idempotency_key: key }));
  expect(again.result.structuredContent.replayed).toBe(true);
  expect(t.agentMessages()).toHaveLength(3);
  // One stream, the agent's own; nothing else open.
  expect(t.boat.openStreams()).toBe(1);
}, 30_000);

test("a Codex that speaks the newer protocol, where each message names its version, gets its tools and uses them", async () => {
  const t = await direct();
  t.settle();
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "codex-mcp-client", version: "0.177.4" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const ask = async (id: number, method: string, params: object) => {
    await t.agent.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta } })}\n`);
    return t.answer(id);
  };
  // What Codex 0.177 asks first: an error here and it goes on without the server.
  expect((await ask(900, "server/discover", {})).error).toBeUndefined();
  expect((await ask(901, "tools/list", {})).result.tools.map((tool: { name: string }) => tool.name)).toContain("send_message");
  // Claude Code holds its first message for an answer to this one, which only a connection that stays open could give:
  // none is offered, and one who asks anyway is answered at once.
  expect((await t.answer(900)).result.capabilities.tools.listChanged).toBe(false);
  expect(await ask(903, "subscriptions/listen", { notifications: { toolsListChanged: true } })).toBeDefined();
  expect((await ask(902, "tools/call", { name: "send_message", arguments: { body: "Hello from there.", reply_to: t.first.id } })).result.isError).toBeFalsy();
  expect(t.store.threadMessageIds(t.first.id).map((id) => t.store.message(id)!.body)).toContain("Hello from there.");
}, 20_000);

test("an idle agent costs nothing: no request while nothing is asked", async () => {
  const t = await direct();
  t.settle();
  await t.answer(await t.call("read_thread", { thread_id: t.first.id }));
  await Bun.sleep(200);
  const calls = t.boat.calls.length;
  await Bun.sleep(2_500);
  expect(t.boat.calls.length).toBe(calls);
  expect(t.boat.openStreams()).toBe(1);
}, 20_000);

test("a file it names is its machine's: one that is only on this computer is never read, shown or attached", async () => {
  const t = await setup(true);
  await t.said("Hello.");
  await t.idle();
  const elsewhere = join(t.dataDir, "..", "private.png");
  for (const path of [join(t.folder, "only-here.png"), elsewhere]) writeFileSync(path, PNG);
  const sent = await t.tool({ name: "send_message", arguments: { reply_to: t.first.id, body: "Look:\n\n![a](only-here.png)" } });
  expect(sent.result.isError ?? false).toBe(false);
  await t.idle();
  for (const path of ["only-here.png", join(t.folder, "only-here.png")]) {
    const refused = await t.tool({ name: "send_message", arguments: { reply_to: t.first.id, body: "This one.", attachments: [path] } });
    expect(refused.result.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("no such file");
    await t.idle();
  }
  const all = t.store.threadMessageIds(t.first.id).map((id) => t.store.message(id)!);
  expect(all.some((m) => m.body.includes("only-here.png"))).toBe(true);
  expect(all.flatMap((m) => [...(m.inline_images ?? []), ...(m.attachments ?? [])])).toEqual([]);
  // Outside its folder too it is the machine that reads it (the fake's disk is this one, so here it finds it).
  await t.tool({ name: "send_message", arguments: { reply_to: t.first.id, body: "Another.", attachments: [elsewhere] } });
  expect(t.boat.calls.some((c) => c.path.endsWith("/commands") && String(c.body?.command).includes("base64 < ") && String(c.body.command).includes(elsewhere))).toBe(true);
}, 40_000);

test("a file the person sends is on its machine, small or large, where the words it gets say it is; nothing else of the Inbox's goes", async () => {
  const t = await setup(true);
  await t.said("Hello.");
  await t.idle();
  const big = Buffer.alloc(1_500_000, "log line\n");
  const at = new Date().toISOString();
  const take = async (name: string, bytes: Uint8Array) => (await receiveInboxUpload(t.store.dir, name, new Blob([bytes as BlobPart]).stream(), { at })).upload_id;
  const attachments = await inboxUploadAttachments(t.store.dir, [await take("the screen (2).png", PNG), await take("app.log", big)], at);
  const secret = join(t.store.dir, "secrets", "key");
  mkdirSync(join(t.store.dir, "secrets"), { recursive: true });
  writeFileSync(secret, "made-up-secret");
  t.store.sendReply(t.first.id, { idempotency_key: "files", words: `Here they are, not ${secret}.`, attachments });
  const turn = await until("the files reach it", () => (t.look(), t.fake.turnTexts().find((text) => text.includes("Here they are"))));
  for (const [name, bytes] of [["the screen (2).png", PNG], ["app.log", big]] as const) {
    const path = turn.match(new RegExp(`\\((${t.machine().home}/[^\\n]*?${name.replace(/[()]/g, "\\$&")})\\)`))?.[1];
    expect(path).toBeDefined();
    expect(readFileSync(path!).equals(bytes)).toBe(true);
  }
  expect(turn).not.toContain(`${t.store.dir}/uploads`);
  await t.idle();
  // A thread it reads names them there too, and they are not sent a second time.
  const puts = t.boat.calls.filter((c) => c.path.includes("upload-url")).length;
  const read = JSON.stringify(await t.tool({ name: "read_thread", arguments: { thread_id: t.first.id } }));
  expect(read).toContain(`${t.machine().home}/.plannotator/files/`);
  expect(t.boat.calls.filter((c) => c.path.includes("upload-url")).length).toBe(puts);
  expect(t.boat.calls.some((c) => JSON.stringify(c.body ?? "").includes(Buffer.from("made-up-secret").toString("base64")))).toBe(false);
}, 40_000);

// A turn that outlives its Inbox is heard again from where it began (inbox-launch-boat.ts `attach`).
test("an Inbox that restarts in the middle of a turn: what was answered is not done again, and a reply not yet read stays unread", async () => {
  const t = await direct();
  t.settle();
  const atTurnStart = { ...t.agent.ref };
  await t.answer(await t.call("read_thread", { thread_id: t.first.id }));
  expect((await t.answer(await t.call("rename_thread", { thread_id: t.first.id, name: "The agent's name" }))).result.isError).toBeFalsy();
  // Then the person writes, and gives the thread a name of their own.
  t.store.sendReply(t.first.id, { idempotency_key: "late", words: "Stop, use the other branch." });
  t.store.renameThread(t.first.id, "My own name", "person");
  const now = () => ({ waiting: [...t.store.pendingRepliesFor(new Set([t.SESSION])).values()].flat().map((m) => m.body), name: t.store.message(t.first.id)!.thread_name });
  const before = now();
  expect(before).toEqual({ waiting: ["Stop, use the other branch."], name: "My own name" });
  t.agent.detach();
  await t.restart();
  const heard: string[] = [];
  const again = await t.reattach(atTurnStart, heard);
  cleanup.push(() => again.detach());
  await until("its calls are heard again", () => heard.length >= 4);
  await Bun.sleep(300);
  expect(now()).toEqual(before);
}, 30_000);

test("one bad line from a machine does not hold the Inbox", async () => {
  const t = await direct();
  t.settle();
  const from = performance.now();
  for (const n of ["100000000", "999999999999", "-1", "1e9"]) {
    t.raw(`00000000000000aa ${n} QUJD`);
    t.raw(`00000000000000ab . ${n}`);
  }
  expect(performance.now() - from).toBeLessThan(200);
  expect((await t.answer(await t.call("read_thread", { thread_id: t.first.id }))).result.isError).toBeFalsy();
}, 30_000);

// The bar is an ordinary thread: what an agent here can reach, one on boat can, other projects too.
test("another project of the person's is open to it, as to an agent here", async () => {
  const t = await direct();
  t.settle();
  const root = join(t.folder, "..", "other");
  mkdirSync(root);
  const project = t.store.ensureProject({ name: "other", root });
  const { message } = t.store.startPersonThread({ project_id: project.id, body: "Another project, marmalade.", to: { host: "claude-code", session: "ses-other" }, idempotency_key: "other", thread_name: "Other" });
  const read = await t.answer(await t.call("read_thread", { thread_id: message.id }));
  expect(JSON.stringify(read.result)).toContain("marmalade");
  const found = await t.answer(await t.call("search", { query: "marmalade", all_projects: true }));
  expect(JSON.stringify(found.result)).toContain(message.id);
  const listed = await t.answer(await t.call("read_thread", { project_path: root, asked_by: "anyone" }));
  expect(listed.result.isError ?? false).toBe(false);
  expect(JSON.stringify(listed.result)).toContain(message.id);
}, 30_000);

test("the tools started before their agent's pid file is written still find their way to the Inbox", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-early-")));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const proc = join(home, ".plannotator", "proc", "agent");
  mkdirSync(proc, { recursive: true });
  expect(Bun.spawnSync(["mkfifo", join(proc, "chan")]).exitCode).toBe(0);
  writeFileSync(join(home, "mcp.sh"), SCRIPT);
  // Held open, as a machine's runner holds it, and read to the call's last line: with nobody reading, the script's
  // subshell waits for a reader forever, also after this test.
  const heard = Bun.spawn(["sh", "-c", 'exec 3<> "$1"; exec head -n 2 <&3', "_", join(proc, "chan")], { stdout: "pipe" });
  const script = Bun.spawn(["sh", join(home, "mcp.sh"), home], { stdin: "pipe", stderr: "ignore" });
  cleanup.push(() => (script.kill(), heard.kill()));
  script.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  script.stdin.flush();
  await Bun.sleep(700);
  // This test is its ancestor, as the runner on a machine is.
  writeFileSync(join(proc, "pid"), `${script.pid} ${process.pid}\n`);
  expect(await new Response(heard.stdout).text()).toMatch(/PLNB \w+ 0 .*\n.*PLNB \w+ \. 1\n/);
  script.stdin.end();
  expect(await script.exited).toBe(0);
}, 20_000);

// What Linux's /proc shows; the machines are Linux, a Mac only runs tests.
test.skipIf(process.platform !== "linux")("a machine that lost the files of the agent's process: tools started before and after both reach the Inbox", async () => {
  const boat = await fakeBoat();
  const streams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
  const fleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait: () => Bun.sleep(5) });
  cleanup.push(boat.stop, streams.close, fleet.close);
  const machine = await fleet.up(null, "agent");
  const { home } = boat.machines.get(machine)!;
  writeFileSync(join(home, "mcp.sh"), SCRIPT);
  // An agent in small: a line `new` starts its tools (again), any other goes to them.
  const agent = 'echo up; while IFS= read -r l; do case "$l" in new) exec 5> >(exec sh "$HOME/mcp.sh" "$HOME");; *) printf "%s\\n" "$l" >&5;; esac; done';
  let out = "";
  let wire = "";
  const p = await startBoatProcess({ key: FAKE_BOAT_KEY, fetch: boat.fetch, streams }, machine, { argv: ["bash", "-c", agent] }, { stdout: (t) => void (out += t), channel: (l) => void (wire += `${l}\n`), exit: () => {} });
  const heard = (n: number) => until(`${n} calls`, () => (wire.match(/ \. 1\n/g) ?? []).length === n, 5_000);
  const call = (id: number) => p.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call" })}\n`);
  await p.write("new\n");
  await call(1);
  await heard(1);
  const dir = join(home, ".plannotator/proc", p.ref.name);
  for (const file of ["pid", "chan"]) rmSync(join(dir, file));
  await call(2);
  await heard(2);
  await p.write("new\n");
  await call(3);
  await heard(3);
  expect(existsSync(join(dir, "chan"))).toBe(false);
  expect(out).toBe("up\n");
}, 30_000);

test("a call that can't leave the machine: the agent hears so at once, and nothing is written in the channel's place", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-gone-")));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const proc = join(home, ".plannotator", "proc", "agent");
  mkdirSync(proc, { recursive: true });
  const chan = join(proc, "chan");
  expect(Bun.spawnSync(["mkfifo", chan]).exitCode).toBe(0);
  writeFileSync(join(proc, "pid"), `0 ${process.pid}\n`);
  writeFileSync(join(home, "mcp.sh"), SCRIPT);
  const holds = Bun.spawn(["sh", "-c", 'exec 3<> "$1"; exec head -n 2 <&3', "_", chan], { stdout: "pipe" });
  const script = Bun.spawn(["sh", join(home, "mcp.sh"), home], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  cleanup.push(() => (script.kill(), holds.kill()));
  const send = (message: unknown) => (script.stdin.write(`${JSON.stringify(message)}\n`), script.stdin.flush());
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await new Response(holds.stdout).text();
  const said = script.stdout.getReader();
  for (const instead of [false, true]) {
    rmSync(chan, { force: true });
    if (instead) writeFileSync(chan, "");
    send({ jsonrpc: "2.0", id: "seven", method: "tools/call" });
    const { value } = await Promise.race([said.read(), Bun.sleep(5_000).then(() => ({ value: undefined }))]);
    expect(value && JSON.parse(new TextDecoder().decode(value))).toEqual({ jsonrpc: "2.0", id: "seven", error: { code: -32001, message: noAnswer("other") } });
    expect(existsSync(chan) && readFileSync(chan, "utf8")).toBe(instead ? "" : false);
  }
}, 30_000);

test("an Inbox that never answers: the call goes out again every 20 s, and after 90 s the agent hears so instead of hanging; a long answer the Inbox said it is making is waited for", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-late-")));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const proc = join(home, ".plannotator", "proc", "agent");
  mkdirSync(proc, { recursive: true });
  expect(Bun.spawnSync(["mkfifo", join(proc, "chan")]).exitCode).toBe(0);
  writeFileSync(join(proc, "pid"), `0 ${process.pid}\n`);
  writeFileSync(join(home, "mcp.sh"), SCRIPT);
  // Nobody answers: what goes out is only heard.
  const heard = Bun.spawn(["sh", "-c", 'exec 3<> "$1"; exec cat <&3', "_", join(proc, "chan")], { stdout: "pipe" });
  // In tenths of a second: sent again every 3 s, given up at 10 s, or at 60 s once the Inbox said it is working on it
  // (at 20 s a busy lane, late to the first give-up, reached it before the check that it is still waited for).
  const env = { ...process.env, PLANNOTATOR_BOAT_RESEND: "30", PLANNOTATOR_BOAT_GIVE_UP: "100", PLANNOTATOR_BOAT_WORKING: "600" };
  const script = Bun.spawn(["sh", join(home, "mcp.sh"), home], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env });
  cleanup.push(() => (script.kill(), heard.kill()));
  let wire = "";
  void (async () => {
    for await (const chunk of heard.stdout) wire += new TextDecoder().decode(chunk);
  })();
  let printed = "";
  void (async () => {
    for await (const chunk of script.stdout) printed += new TextDecoder().decode(chunk);
  })();
  /** Each call's id on the wire, by the JSON-RPC id inside it, and how often it went out whole. */
  const calls = () => {
    const ids = new Map<unknown, { call: string; sent: number }>();
    for (const [, call, data] of wire.matchAll(/\u001ePLNB (\w+) 0 (\S+)\n/g)) ids.set(JSON.parse(Buffer.from(data!, "base64").toString()).id, { call: call!, sent: 0 });
    for (const one of ids.values()) one.sent = wire.split(`PLNB ${one.call} . 1\n`).length - 1;
    return ids;
  };
  const answers = () =>
    new Map(
      printed
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .map((m) => [m.id, m] as const),
    );
  const started = Date.now();
  // An "id" in the arguments is not the call's; a string id with a quote in it comes back as written.
  for (const message of [
    { jsonrpc: "2.0", method: "tools/call", params: { name: "steps", arguments: { id: "not this one", steps: [] } }, id: 7 },
    { id: 'a"b', jsonrpc: "2.0", method: "tools/call", params: { name: "read_thread", arguments: {} } },
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send_message", arguments: { body: "With a large file." } } },
  ])
    script.stdin.write(`${JSON.stringify(message)}\n`);
  script.stdin.flush();
  await until("three calls on the wire", () => calls().size === 3 || undefined);
  // The Inbox has the third and says it is making its answer.
  writeFileSync(join(home, ".plannotator", "mcp", `.working.${calls().get(9)!.call}`), "");

  const late = await until("two calls given up", () => (answers().size === 2 ? answers() : undefined), 20_000);
  expect(Date.now() - started).toBeGreaterThan(9_000);
  expect(late.get(7)).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32001, message: noAnswer("other") } });
  expect(late.get('a"b')).toEqual({ jsonrpc: "2.0", id: 'a"b', error: { code: -32001, message: noAnswer("other") } });
  // Sent at 0, 3, 6 and 9 s: not once a minute.
  expect(calls().get(7)!.sent).toBeGreaterThanOrEqual(4);
  // Given up, it is not sent again (counted once what was on its way is heard), and its file on the machine is gone.
  await Bun.sleep(1_000);
  const sent = calls().get(7)!.sent;
  await Bun.sleep(3_500);
  expect(calls().get(7)!.sent).toBe(sent);
  expect(existsSync(join(home, ".plannotator", "mcp", `.${calls().get(7)!.call}.b64`))).toBe(false);

  // The one being made is still waited for, and its answer comes through.
  expect(answers().has(9)).toBe(false);
  const nine = calls().get(9)!.call;
  writeFileSync(join(home, ".plannotator", "mcp", nine), `${JSON.stringify({ jsonrpc: "2.0", id: 9, result: { content: [] } })}\n`);
  expect((await until("the long answer", () => answers().get(9))).result).toEqual({ content: [] });
  // The script prints the answer, then removes the mark.
  await until("the mark removed", () => !existsSync(join(home, ".plannotator", "mcp", `.working.${nine}`)));
  script.stdin.end();
  expect(await script.exited).toBe(0);
}, 40_000);

test("a channel nobody empties, and a lock an ended script left: the call still ends, with the error", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "boat-tools-full-")));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const proc = join(home, ".plannotator", "proc", "agent");
  mkdirSync(proc, { recursive: true });
  expect(Bun.spawnSync(["mkfifo", join(proc, "chan")]).exitCode).toBe(0);
  writeFileSync(join(proc, "pid"), `0 ${process.pid}\n`);
  writeFileSync(join(home, "mcp.sh"), SCRIPT);
  const holds = Bun.spawn(["sh", "-c", 'exec 3<> "$1"; echo open; exec sleep 60', "_", join(proc, "chan")], { stdout: "pipe" });
  await holds.stdout.getReader().read();
  const env = { ...process.env, PLANNOTATOR_BOAT_RESEND: "10", PLANNOTATOR_BOAT_GIVE_UP: "30" };
  const script = Bun.spawn(["sh", "-c", 'mkdir -p "$1/.plannotator/mcp/.out.$$"; exec sh "$1/mcp.sh" "$1"', "_", home], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env });
  cleanup.push(() => (script.kill(), holds.kill()));
  // More than a pipe holds.
  script.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "x".repeat(200_000) } } })}\n`);
  script.stdin.flush();
  const { value } = await Promise.race([script.stdout.getReader().read(), Bun.sleep(12_000).then(() => ({ value: undefined }))]);
  const said = value && JSON.parse(new TextDecoder().decode(value));
  expect(said).toMatchObject({ jsonrpc: "2.0", id: 1, error: { code: -32001 } });
  const [, callId] = /idempotency_key boat-([0-9a-f]{16})\./.exec(said.error.message)!;
  expect(said.error.message).toBe(noAnswer("send", callId));
  script.stdin.end();
  expect(await script.exited).toBe(0);
  expect(readdirSync(join(home, ".plannotator", "mcp"))).toEqual([]);
}, 20_000);

test("a command on the machine that boat never answers is given up and tried again, so the call is answered; a slow answer says it is under way", async () => {
  const t = await direct({ commandMs: 500, workingMs: 100 });
  t.settle();
  writeFileSync(join(t.there, "shot.png"), PNG);
  // Its picture is looked for on the machine, and that first look never comes back.
  t.net.looksHang = 1;
  const reply = await t.answer(await t.call("send_message", { reply_to: t.first.id, body: "Through a dead connection.\n\n![shot](shot.png)" }));
  expect(reply.result.isError).toBeFalsy();
  expect(t.agentMessages()).toHaveLength(1);
  expect(t.agentMessages()[0]!.inline_images ?? []).toHaveLength(1);
  // While the look hung, the machine was told that the answer is on its way.
  expect(t.net.commands.some((body) => body.includes(".working."))).toBe(true);
}, 30_000);

test("a large picture whose download from the machine never comes: the call is answered with an error in its time, not held", async () => {
  const t = await direct({ fileMs: 800 });
  t.settle();
  // Over a megabyte, so it comes through boat's file address, not in a command's output.
  writeFileSync(join(t.there, "big.png"), Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 10)]));
  t.net.downloadsHang = true;
  const reply = await t.answer(await t.call("send_message", { reply_to: t.first.id, body: "A large one.\n\n![big](big.png)" }));
  expect(reply.result.isError).toBe(true);
  expect(t.agentMessages()).toHaveLength(0);
  // The machine works again: the same words go through.
  t.net.downloadsHang = false;
  expect((await t.answer(await t.call("send_message", { reply_to: t.first.id, body: "A large one.\n\n![big](big.png)" }))).result.isError).toBeFalsy();
  expect(t.agentMessages()).toHaveLength(1);
}, 30_000);

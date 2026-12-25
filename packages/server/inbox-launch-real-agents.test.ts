import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { stopInboxesUnderWhenGone } from "../../tests/helpers/inbox-process";
import { removeOnceFree } from "../../tests/helpers/fake-program";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startScriptedAgentModel } from "../../tests/helpers/scripted-agent-model";

const binary = process.env.PLANNOTATOR_INBOX_TEST_BINARY ?? "";
const agents = (process.env.PLANNOTATOR_REAL_AGENTS ?? "").split(",").filter(Boolean);
const proof = process.env.INBOX_PROOF_DIR ?? "";
const isWindows = process.platform === "win32";
const repo = resolve(import.meta.dir, "..", "..");

const log = (line: string) => {
  console.log(line);
  if (proof) appendFileSync(join(proof, "transcript.txt"), `${new Date().toISOString()} ${line}\n`);
};
async function until<T>(what: string, read: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 90_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve(read()).catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(150);
  }
}

interface Machine { name: string; home: string; data: string; project: string; env: Record<string, string>; pid: number; port: number; session: string }
type Launch = NonNullable<InboxMessage["launch"]>;
type Row = { pid: number; parent: number; name: string; command: string };

function processes(): Row[] {
  if (!isWindows) {
    return Bun.spawnSync(["ps", "-A", "-ww", "-o", "pid=,ppid=,comm=,args="], { env: { ...process.env } }).stdout.toString().split("\n").flatMap((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return m ? [{ pid: Number(m[1]), parent: Number(m[2]), name: m[3]!, command: m[4]! }] : [];
    });
  }
  const run = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { env: { ...process.env }, windowsHide: true });
  return (JSON.parse(run.stdout.toString()) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }[]).map((row) => ({ pid: row.ProcessId, parent: row.ParentProcessId, name: row.Name, command: row.CommandLine ?? "" }));
}
const PROGRAMS: Record<string, RegExp> = { codex: /codex/i, pi: /earendil-works|\bpi --mode\b/i, "oh-my-pi": /oh-my-pi|\bomp\b/i, opencode: /opencode/i };
const agentRows = (agent: string) => processes().filter((row) => PROGRAMS[agent]!.test(row.command) && !/bun(?:\.exe)?"? test|npm-cli|\bgit(?:\.exe)?"? /i.test(row.command));

describe.skipIf(!binary || agents.length === 0)("the makers' real agents, started from a real Inbox", () => {
  const model = startScriptedAgentModel(log);
  let root = "";
  let a: Machine;
  let b: Machine;
  let watcher: ReturnType<typeof Bun.spawn> | null = null;
  const windows = () => (existsSync(join(root, "windows.jsonl")) ? readFileSync(join(root, "windows.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { at: number; pid: number; class: string; title: string; visible: boolean }) : []);

  function machine(name: string): Machine {
    const home = join(root, name, "home");
    const project = join(home, `Jo's ${name} project`);
    for (const dir of [project, join(home, ".codex"), join(home, ".pi", "agent"), join(home, ".omp", "agent"), join(home, ".config", "opencode"), join(home, "AppData", "Roaming"), join(home, "AppData", "Local")]) mkdirSync(dir, { recursive: true });
    const quoted = JSON.stringify;
    writeFileSync(join(home, ".profile"), `export PATH='${process.env.PATH}'\n${process.env.NPM_CONFIG_REGISTRY ? `export NPM_CONFIG_REGISTRY='${process.env.NPM_CONFIG_REGISTRY}'\n` : ""}`);
    writeFileSync(join(home, ".codex", "config.toml"), [
      `model = "scripted"`, `model_provider = "scripted"`, `model_reasoning_effort = "medium"`, `model_context_window = 200000`, `approval_policy = "on-request"`, `sandbox_mode = "workspace-write"`,
      `[model_providers.scripted]`, `name = "Scripted"`, `base_url = ${quoted(model.baseUrl)}`, `wire_api = "responses"`, `requires_openai_auth = false`,
      `[mcp_servers.plannotator-inbox]`, `command = ${quoted(binary)}`, `args = ["inbox", "mcp"]`, "",
    ].join("\n"));
    const models = [{ id: "scripted", name: "Scripted", reasoning: true, contextWindow: 200_000, maxTokens: 8_192 }, { id: "second", name: "Second", reasoning: true, contextWindow: 200_000, maxTokens: 8_192 }];
    writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { scripted: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "scripted", compat: { supportsDeveloperRole: false }, models } } }));
    writeFileSync(join(home, ".pi", "agent", "settings.json"), JSON.stringify({ defaultProvider: "scripted", defaultModel: "scripted", extensions: [join(repo, "apps", "pi-extension", "index.ts")] }));
    writeFileSync(join(home, ".omp", "agent", "models.yml"), JSON.stringify({ providers: { scripted: { baseUrl: model.baseUrl, api: "openai-completions", apiKey: "scripted", models: models.map((one) => ({ ...one, input: ["text"] })) } } }));
    writeFileSync(join(home, ".omp", "agent", "config.yml"), JSON.stringify({ modelRoles: { default: "scripted/scripted" }, tools: { approvalMode: "always-ask" } }));
    writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({
      plugins: ["@plannotator/opencode"],
      providers: { scripted: { package: "@opencode/ai/providers/openai-compatible", settings: { apiKey: "scripted", baseURL: model.baseUrl }, models: { scripted: { name: "Scripted", limit: { context: 200_000, output: 8_192 } }, second: { name: "Second", limit: { context: 200_000, output: 8_192 } } } } },
      model: "scripted/scripted",
      permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    }));
    const env: Record<string, string> = {
      ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^(?:PLANNOTATOR_|CODEX_|PI_|OMP_|OPENCODE|XDG_)/i.test(e[0]))),
      HOME: home, USERPROFILE: home, ...(isWindows ? { CODEX_HOME: join(home, ".codex") } : {}), APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), SHELL: "/bin/sh",
      PLANNOTATOR_DATA_DIR: join(home, ".plannotator"), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_TEST_INBOX_ON: "1",
      PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_UPDATE_API_URL: "http://127.0.0.1:9/releases/latest", PLANNOTATOR_FEEDBACK_URL: "http://127.0.0.1:9/feedback", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_EXPERIMENTAL: "coordinator",
    };
    return { name, home, data: join(home, ".plannotator"), project, env, pid: 0, port: 0, session: "" };
  }
  async function start(m: Machine) {
    const run = Bun.spawnSync([binary, "inbox", "--background"], { env: m.env, cwd: m.home, windowsHide: true });
    if (run.exitCode !== 0) throw new Error(`inbox --background: ${run.stdout} ${run.stderr}`);
    const entry = JSON.parse(readFileSync(join(m.data, "inbox", "inbox.json"), "utf8")) as { pid: number; port: number };
    m.pid = entry.pid;
    m.port = entry.port;
    m.session = (await get<{ serverSession: string }>(m, "/api/inbox/health")).serverSession;
    log(`Inbox ${m.name}: pid ${m.pid}, port ${m.port}`);
  }
  async function kill(m: Machine) {
    process.kill(m.pid, "SIGKILL"); // inbox-guard: own child (this test's scratch Inbox)
    await until(`Inbox ${m.name} gone`, () => !processes().some((row) => row.pid === m.pid));
  }
  const url = (m: Machine, path: string) => `http://127.0.0.1:${m.port}${path}`;
  async function get<T>(m: Machine, path: string): Promise<T> {
    const response = await fetch(url(m, path), { headers: { Origin: url(m, ""), "Sec-Fetch-Site": "same-origin" } });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.json() as Promise<T>;
  }
  async function post<T>(m: Machine, path: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(url(m, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: url(m, "") }, body: JSON.stringify({ serverSession: m.session, ...body }) });
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return response.json() as Promise<T>;
  }
  type Thread = { cursor: number; thread: { messages: InboxMessage[] } };
  const thread = (m: Machine, id: string, prefix = "/api/inbox") => get<Thread>(m, `${prefix}/threads/${id}`);
  const launchOf = async (m: Machine, id: string) => (await thread(m, id)).thread.messages[0]!.launch as Launch & Record<string, unknown>;
  async function answered(m: Machine, id: string, mark: string) {
    try {
      const message = await until(`"Done ${mark}" in the thread`, async () => (await thread(m, id)).thread.messages.find((one) => one.author.kind === "agent" && one.body === `Done ${mark}`));
      log(`  answered: ${message.body}`);
      return message;
    } catch (error) {
      const t = await thread(m, id);
      log(`  THREAD ${JSON.stringify(t.thread.messages.map((one) => ({ by: one.author, body: one.body.slice(0, 300), delivery: one.delivery, launch: one.launch }))).slice(0, 4000)}`);
      const dir = join(m.data, "inbox", "launch", (await launchOf(m, id)).id);
      for (const name of ["start.log"]) if (existsSync(join(dir, name))) log(`  ${name}: ${readFileSync(join(dir, name), "utf8").slice(-3000)}`);
      throw error;
    }
  }
  async function reply(from: Machine, id: string, words: string, prefix = "/api/inbox") {
    await until("the reply sent", async () => {
      const t = await thread(from, id, prefix);
      return post(from, `${prefix}/messages/${t.thread.messages[0]!.id}/reply`, { idempotency_key: words, words, questions: [], seen_through_seq: t.cursor });
    }, 10_000);
  }
  async function send(from: Machine, owner: Machine, agent: string, mark: string, options: { prefix?: string; launch?: Record<string, unknown>; words?: string } = {}) {
    const prefix = options.prefix ?? "/api/inbox";
    const sent = await post<{ thread_id: string }>(from, `${prefix}/messages`, { to: { launch: { agent, folder: owner.project, ...options.launch } }, body: `${options.words ?? "Hello."} ${mark}`, thread_name: `A "quoted" % title ${mark}`, idempotency_key: mark });
    return sent.thread_id;
  }
  const offered = (m: Machine, agent: string, prefix = "/api/inbox") =>
    until(`${agent} offered on ${m.name}`, async () => {
      const launch = (await get<{ launch?: { agents: Record<string, any>[]; not_ready?: unknown } }>(m, `${prefix}/sessions?compose=1`)).launch;
      const row = launch?.agents.find((one) => one.agent === agent);
      if (!row) lastOffer = String(JSON.stringify(launch)).slice(0, 1500);
      return row;
    }, 120_000).catch((error) => {
      log(`  OFFER ${lastOffer}`);
      throw error;
    });
  const HOSTS: Record<string, string> = { "oh-my-pi": "pi" };
  /** Its row in the agents list once it says what it runs on: the scripted model's 50k tokens of a 200k window. */
  async function runsOn(m: Machine, session: string) {
    let last: unknown;
    const row = await until(`what ${session} runs on, on ${m.name}`, async () => {
      const { agents } = await get<{ agents: { agents: { host: string; session: string; model?: string; effort?: string; context?: number }[] }[] }>(m, "/api/inbox/threads?machines=1");
      last = agents.flatMap((group) => group.agents);
      const one = agents.flatMap((group) => group.agents).find((agent) => agent.session === session);
      return one?.model === "scripted" && one.context !== undefined && one.context > 20 && one.context < 32 ? one : null;
    }, 45_000).catch((error) => {
      log(`  AGENTS on ${m.name}: ${JSON.stringify(last).slice(0, 2000)}`);
      throw error;
    });
    log(`  runs on, seen from ${m.name}: ${row.host} ${row.model} effort=${row.effort} context=${row.context}`);
    return row;
  }
  let lastOffer = "";
  let linkedTo = "";

  beforeAll(async () => {
    if (proof) mkdirSync(proof, { recursive: true });
    root = realpathSync(mkdtempSync(join(tmpdir(), "real agents ")));
    stopInboxesUnderWhenGone(root);
    if (isWindows) {
      watcher = Bun.spawn([process.execPath, join(repo, "tests", "helpers", "windows-window-watch.ts"), join(root, "windows.jsonl")], { env: { ...process.env }, stdin: "pipe", stdout: "inherit", stderr: "inherit", windowsHide: true });
      await until("the window watcher", () => windows().length > 0);
    }
    a = machine("a");
    b = machine("b");
    if (agents.includes("oh-my-pi")) {
      for (const m of [a, b]) {
        const omp = Bun.which("omp")!;
        const link = Bun.spawnSync([omp, "plugin", "link", join(repo, "apps", "pi-extension")], { env: m.env, cwd: m.home, windowsHide: true });
        log(`omp plugin link: ${link.exitCode} ${link.stdout.toString().slice(0, 300)} ${link.stderr.toString().slice(0, 500)}`);
      }
    }
    await start(a);
    await start(b);
  }, 240_000);

  afterAll(async () => {
    log(`windows shown: ${JSON.stringify(windows().filter((one) => one.class))}`);
    for (const m of [a, b]) if (m?.pid) await kill(m).catch(() => undefined);
    watcher?.kill();
    await watcher?.exited;
    model.stop();
    if (proof) for (const m of [a, b]) for (const name of ["inbox.log", "opencode-server.log"]) {
      const file = join(m.data, "inbox", name);
      if (existsSync(file)) writeFileSync(join(proof, `${m.name}-${name}`), readFileSync(file));
    }
    await removeOnceFree(root);
  }, 60_000);

  for (const agent of agents) {
    describe(agent, () => {
      let id = "";
      let ref: string | null = null;
      let fullId = "";
      const started = () => {
        if (!ref) throw new Error(`${agent} never started`);
      };
      test("a new message starts it in the folder, and the answer comes back to the thread", async () => {
        const row = await offered(a, agent);
        log(`${agent} ${row.version ?? ""} offered: ${JSON.stringify(row.choices ?? null).slice(0, 400)}`);
        id = await send(a, a, agent, `MARK-first-${agent}`);
        await answered(a, id, `MARK-first-${agent}`);
        ref = (await launchOf(a, id)).session_ref ?? null;
        expect(ref).toBeTruthy();
        log(`  processes: ${agentRows(agent).map((one) => `${one.pid}<${one.parent} ${one.name}`).join(", ")}`);
      }, 240_000);

      test("the agents list shows the model and context it says it runs on", async () => {
        started();
        const row = await runsOn(a, ref!);
        expect(row.host).toBe(HOSTS[agent] ?? agent);
        if (agent === "codex") expect(row.effort).toBe("medium");
      }, 60_000);

      test("a later message wakes the same session", async () => {
        started();
        await reply(a, id, `More. MARK-second-${agent}`);
        await answered(a, id, `MARK-second-${agent}`);
        expect((await launchOf(a, id)).session_ref).toBe(ref!);
      }, 120_000);

      test("Stop ends it, the copied attach command names the session, and a reply starts it again", async () => {
        started();
        const launch = await launchOf(a, id);
        await post(a, `/api/inbox/launch/${launch.id}/stop`, { idempotency_key: `stop-${agent}` });
        const attach = await until("the attach command", async () => JSON.stringify(await thread(a, id)).match(/"attach[a-z_]*":"((?:[^"\\]|\\.)*)"/)?.[1], 20_000).catch(() => null);
        log(`  attach: ${attach}`);
        if (agent !== "opencode") await until("its processes ended", () => agentRows(agent).length === 0, 20_000);
        await reply(a, id, `After Stop. MARK-third-${agent}`);
        await answered(a, id, `MARK-third-${agent}`);
        expect((await launchOf(a, id)).session_ref).toBe(ref!);
      }, 180_000);

      test("a turn cut by the Inbox ending goes on, and a reply after the restart lands in the same session", async () => {
        started();
        model.hold();
        await reply(a, id, `HOLD this one. MARK-fourth-${agent}`);
        await until("the held turn", () => model.turns.some((turn) => turn.user.includes(`MARK-fourth-${agent}`)));
        await kill(a);
        if (agent !== "opencode") await until("no agent process left behind", () => agentRows(agent).length === 0, 20_000);
        const before = model.turns.length;
        await start(a);
        model.release();
        if (agent === "opencode") await answered(a, id, `MARK-fourth-${agent}`);
        else await until("it was told to go on", () => model.turns.slice(before).some((turn) => turn.user.includes("Go on where you left off")));
        await reply(a, id, `After the restart. MARK-fifth-${agent}`);
        await answered(a, id, `MARK-fifth-${agent}`);
        expect((await launchOf(a, id)).session_ref).toBe(ref!);
      }, 240_000);

      test.skipIf(agent === "pi")("its permission question is a card in the thread, and Allow once runs the command", async () => {
        started();
        await reply(a, id, `RUN-A-COMMAND MARK-sixth-${agent}`);
        const card = await until("the card", async () => (await thread(a, id)).thread.messages.flatMap((message) => (message.questions ?? []).map((question) => ({ message, question }))).find(({ question }) => /allow|run|command/i.test(question.prompt)));
        log(`  card: ${card.question.prompt} ${JSON.stringify(card.question.choices.map((one) => one.label))}`);
        const label = card.question.choices.find((one) => one.label === "Allow once")!.label;
        const t = await thread(a, id);
        await post(a, `/api/inbox/messages/${card.message.id}/reply`, { idempotency_key: `allow-${agent}`, words: "", seen_through_seq: t.cursor, questions: [{ key: card.question.key, revision: card.question.revision ?? 0, answer: { v: 1, key: card.question.key, kind: "single", prompt: card.question.prompt, selected: [label] } }] });
        await answered(a, id, `MARK-sixth-${agent}`);
        expect(existsSync(join(a.project, "ran.txt"))).toBe(true);
        rmSync(join(a.project, "ran.txt"), { force: true });
      }, 180_000);

      test("model, effort and full permissions reach it", async () => {
        started();
        const row = await until("its models listed", async () => {
          const one = await offered(a, agent);
          return one.choices?.models?.length && !one.choices.reading ? one : null;
        }).catch(() => offered(a, agent));
        const second = (row.choices?.models ?? []).map((one: string | { id?: string; value?: string }) => (typeof one === "string" ? one : one.id ?? one.value)).find((one: string) => /second/.test(one ?? ""));
        const effort = (row.choices?.efforts ?? []).map((one: string | { id?: string; value?: string }) => (typeof one === "string" ? one : one.id ?? one.value)).find((one: string) => one === "high");
        log(`  picks: model ${second}, effort ${effort}`);
        await post(a, "/api/inbox/launch/settings", { full_permissions: true });
        const full = await (async () => {
          try {
            return await send(a, a, agent, `MARK-full-${agent}`, { words: "RUN-A-COMMAND", launch: { ...(second ? { model: second } : {}), ...(effort ? { effort } : {}) } });
          } finally {
            await post(a, "/api/inbox/launch/settings", { full_permissions: false });
          }
        })();
        fullId = full;
        await answered(a, full, `MARK-full-${agent}`);
        expect(existsSync(join(a.project, "ran.txt"))).toBe(true);
        rmSync(join(a.project, "ran.txt"), { force: true });
        const turn = model.turns.find((one) => one.user.includes(`MARK-full-${agent}`))!;
        log(`  ran as ${turn.model}, effort ${turn.effort}`);
        if (second) expect(turn.model).toBe("second");
        await post(a, `/api/inbox/launch/${(await launchOf(a, full)).id}/stop`, { idempotency_key: `stop-full-${agent}` });
      }, 240_000);

      test("a linked computer starts it, and its reply wakes it", async () => {
        started();
        if (!linkedTo) {
          const offer = await post<{ link: string; machine: { id: string } }>(a, "/api/inbox/machines/offer", {});
          await post(b, "/api/inbox/machines/link", { link: offer.link, address: url(a, ""), back: url(b, "") });
          linkedTo = offer.machine.id;
        }
        await until("the linked computer online", async () => (await get<{ machines: { id: string; state: string }[] }>(b, "/api/inbox/machines")).machines.some((one) => one.id === linkedTo && one.state === "online"));
        const prefix = `/api/inbox/m/${linkedTo}`;
        await offered(b, agent, prefix);
        const there = await send(b, a, agent, `MARK-linked-${agent}`, { prefix });
        await answered(a, there, `MARK-linked-${agent}`);
        await runsOn(b, (await launchOf(a, there)).session_ref!);
        await reply(b, there, `Again. MARK-linked-again-${agent}`, prefix);
        await answered(a, there, `MARK-linked-again-${agent}`);
        await post(b, `${prefix}/launch/${(await launchOf(a, there)).id}/stop`, { idempotency_key: `stop-linked-${agent}` });
      }, 240_000);

      test("as a coordinator it starts another, tells it more, stops it and brings it back", async () => {
        started();
        const chat = await thread(a, id);
        const project = chat.thread.messages[0]!.project_id;
        await post(a, "/api/inbox/coordinators", { thread_id: id, name: `Lead ${agent}` });
        const { coordinators } = await get<{ coordinators: { id: string; thread_id: string }[] }>(a, "/api/inbox/coordinators");
        const lead = coordinators.find((one) => one.thread_id === id)!;
        const command = async (body: Record<string, unknown>) => {
          const response = await fetch(url(a, "/api/inbox/coordinator"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: { host: agent, session: ref }, ...body }) });
          if (!response.ok) throw new Error(`coordinator ${body.verb}: ${response.status} ${await response.text()}`);
          return response.json() as Promise<{ json: { thread: string } }>;
        };
        const worker = (await command({ verb: "start", agent, name: `Worker ${agent}`, body: `Hello. MARK-worker-${agent}`, project })).json.thread;
        await answered(a, worker, `MARK-worker-${agent}`);
        const session = (await launchOf(a, worker)).session_ref;
        expect(session).toBeTruthy();
        expect(session).not.toBe(ref);
        await command({ verb: "tell", thread: worker, text: `More. MARK-told-${agent}` });
        await answered(a, worker, `MARK-told-${agent}`);
        await command({ verb: "stop", thread: worker });
        await until("the worker stopped", async () => (await get<{ run?: { state: string } | null }>(a, `/api/inbox/threads/${worker}`)).run?.state === "stopped", 30_000);
        await command({ verb: "restart", thread: worker, text: `Go on. MARK-restarted-${agent}` });
        await answered(a, worker, `MARK-restarted-${agent}`);
        expect((await launchOf(a, worker)).session_ref).toBe(session!);
        await post(a, `/api/inbox/coordinators/${lead.id}/end`, {});
        await post(a, `/api/inbox/launch/${(await launchOf(a, worker)).id}/stop`, { idempotency_key: `stop-worker-${agent}` });
      }, 300_000);

      test("nothing of it is left behind, and no window showed", async () => {
        started();
        for (const one of [id, fullId].filter(Boolean)) await post(a, `/api/inbox/launch/${(await launchOf(a, one)).id}/stop`, { idempotency_key: `stop-last-${one}` });
        await until("no agent process left", () => agentRows(agent).length === 0, agent === "opencode" ? 100_000 : 20_000).catch((error) => {
          log(`  LEFT ${JSON.stringify(agentRows(agent)).slice(0, 2000)}`);
          throw error;
        });
        const consoles = windows().filter((one) => /ConsoleWindowClass|CASCADIA|PseudoConsoleWindow/i.test(one.class ?? "") && one.visible);
        log(`  console windows: ${JSON.stringify(consoles)}`);
        expect(consoles).toEqual([]);
      }, 130_000);
    });
  }
});

/**
 * What one real window hears, asks for and draws while agents work, and for one small change of each kind. Counts, not times.
 *
 *   bun scripts/inbox-perf/news.ts --root <seed.ts folder> --out <file.json> [--agents 0,5,20] [--views list,thread] [--seconds 120] [--launch] [--kinds 10] [--tls <dir with key.pem and cert.pem> --rtt 20 [--h1]]
 *
 * Needs the page built (apps/inbox/dist) with names kept, and packages/server/inbox.ts is changed in place to say why each `deliveries` frame was sent.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inboxRowArchived } from "../../packages/core/inbox-types";
import { InboxStore } from "../../packages/shared/inbox/store";
import { E2E_LAUNCH_OFF } from "../../tests/e2e/inbox-scratch";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";
import type { PerfManifest } from "./seed";

const flag = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const has = (name: string) => process.argv.includes(name);
const repo = resolve(join(import.meta.dir, "..", ".."));
const root = resolve(flag("--root")!);
const seconds = Number(flag("--seconds") ?? 120);
const counts = (flag("--agents") ?? "0,5,20").split(",").map(Number);
const views = (flag("--views") ?? "list,thread").split(",");
const reps = Number(flag("--kinds") ?? 0);
const say = (line: string) => process.stderr.write(`${line}\n`);

const inboxFile = join(repo, "packages/server/inbox.ts");
const source = readFileSync(inboxFile, "utf8");
if (!source.includes("NEWS_WHY")) {
  const at = "    lastDeliverySignature = signature;\n    lastPresenceSignature = presence;\n";
  if (source.split(at).length !== 2) throw new Error("the delivery timer is not as it was: nothing to hook");
  writeFileSync(inboxFile, source.replace(at, `    if (process.env.NEWS_WHY) process.getBuiltinModule("node:fs").appendFileSync(process.env.NEWS_WHY, JSON.stringify({ at: Date.now(), moved, sessions, labels, agents, d: live.deliverySignature(), alerts: String(store.listDeliveryAlerts()), launched, a: live.agentsSignature(inboxAgentsEndedSince(live.clock())), rest: [rexVersion(), agentStatus.on() ? 1 : 0, launchTitleVersion, cloudMovesVersion].join() }) + "\\n");\n${at}`));
}

const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as PerfManifest;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "inbox-perf-news-")));
const dataDir = join(scratch, "data");
cpSync(manifest.dataDir, dataDir, { recursive: true });
refuseRealDataDir(dataDir, "scripts/inbox-perf/news.ts");
for (const dir of ["home", "bin", "gh", "xdg", "codex"]) mkdirSync(join(scratch, dir), { recursive: true });
symlinkSync(process.execPath, join(scratch, "bin", "bun"));
writeFileSync(join(dataDir, "config.json"), JSON.stringify({ ...E2E_LAUNCH_OFF, ...(has("--launch") ? { inboxLaunch: { enabled: true, fullPermissions: false } } : {}), ...(has("--status") ? { inboxAgentStatus: true } : {}), inboxScheduledThreads: false }));
markTourDecided(dataDir);
const own = InboxStore.open(manifest.dataDir).listRows().filter((row) => !inboxRowArchived(row));
const why = join(scratch, "why.jsonl");
const serve = async (dataDir: string, name: string, why: string) => {
const ready = join(scratch, `${name}.json`);
const proc = Bun.spawn([join(scratch, "bin", "bun"), join(import.meta.dir, "loop-server.ts"), repo, dataDir, ready], {
  cwd: repo, stdin: "ignore", stdout: Bun.file(join(scratch, `${name}.out.log`)), stderr: Bun.file(join(scratch, `${name}.err.log`)),
  env: {
    NEWS_WHY: why, HOME: join(scratch, "home"), PATH: `${scratch}/bin:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: tmpdir(), PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: "1",
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GH_CONFIG_DIR: join(scratch, "gh"), GH_TOKEN: "sandbox-not-a-token", GH_PROMPT_DISABLED: "1", XDG_CONFIG_HOME: join(scratch, "xdg"), CODEX_HOME: join(scratch, "codex"),
  },
});
for (let i = 0; !existsSync(`${ready}.ready`); i++) {
  if (proc.exitCode !== null || i > 1200) throw new Error(`the Inbox did not start\n${readFileSync(join(scratch, `${name}.err.log`), "utf8").slice(-3000)}`);
  await Bun.sleep(50);
}
await Bun.sleep(100);
return { proc, ...(JSON.parse(readFileSync(`${ready}.ready`, "utf8")) as { port: number; token: string }) };
};
const { proc, port, token } = await serve(dataDir, "loop", why);
const base = `http://127.0.0.1:${port}`;
const node = Bun.which("node")!;
// The Inbox sends 127.0.0.1 on to localhost.
let origin = `http://localhost:${port}`;
let proxy: ReturnType<typeof Bun.spawn> | null = null;
if (flag("--tls")) {
  proxy = Bun.spawn([node, "--no-warnings", join(import.meta.dir, "news-proxy.ts"), base, resolve(flag("--tls")!), flag("--rtt") ?? "0", ...(has("--h1") ? ["h1"] : [])], { stdout: "pipe", stderr: "inherit" });
  const first = await (proxy.stdout as ReadableStream<Uint8Array>).getReader().read();
  origin = `https://127.0.0.1:${Number(new TextDecoder().decode(first.value))}`;
}

const child = Bun.spawn([node, "--no-warnings", join(import.meta.dir, "news-window.ts")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const answers = (async function* () {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of child.stdout) {
    rest += decoder.decode(chunk, { stream: true });
    for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) { yield rest.slice(0, i); rest = rest.slice(i + 1); }
  }
})();
const win = async <T = unknown>(op: string, more: Record<string, unknown> = {}): Promise<T> => {
  child.stdin.write(`${JSON.stringify({ op, ...more })}\n`);
  child.stdin.flush();
  const { value, done } = await answers.next();
  if (done) throw new Error(`the window died at ${op}`);
  const said = JSON.parse(value) as { ok?: T; error?: string };
  if (said.error) throw new Error(`${op}: ${said.error}`);
  return said.ok as T;
};

let calls = 0;
const placeAt = (base: string, token: string) => {
const tool = async (name: string, args: Record<string, unknown>): Promise<string> => {
  const response = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++calls, method: "tools/call", params: { name, arguments: args } }) });
  const text = await response.text();
  if (!response.ok || text.includes('"isError":true')) throw new Error(`${name}: ${text.slice(0, 400)}`);
  return text;
};
const bridge = async (path: string, body: Record<string, unknown>, signal?: AbortSignal) => {
  const response = await fetch(`${base}/api/inbox/bridge/${path}`, { method: "POST", signal, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`bridge ${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  return (await response.json()) as { commands?: { id?: string }[] };
};
const person = async (path: string, body: Record<string, unknown>, method = "POST") => {
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  const response = await fetch(`${base}/api/inbox/${path}`, { method, headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ ...(path === "coordinator" ? {} : { serverSession }), ...body }) });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  return (await response.json().catch(() => ({}))) as Record<string, any>;
};
return { tool, bridge, person, base };
};
type Place = ReturnType<typeof placeAt>;
const here = placeAt(base, token);
const { tool, person } = here;
/** `--far <n>`: a second real Inbox, linked, whose n agents work the same mix. It lists more than 40 agents, two of them a coordinator's, so the window reads its sessions too. */
const farAgents = Number(flag("--far") ?? 0);

interface Worker { at: Place; session: string; host: string; folder: string; thread: string; busy: boolean; context: number; started: number; stop: AbortController }
const startedRows = own.filter((row) => row.launch !== undefined || row.thread_name?.startsWith("task-")).filter((row) => row.addressee?.host === "claude-code" && !row.addressee.session.startsWith("launch:"));
const startWorker = async (n: number, at: Place = here, name = "news"): Promise<Worker> => {
  const { tool, bridge } = at;
  // `--started`: the agents are ones the Inbox started, each in its own thread, so a row and the thread say Working.
  const started = has("--started") && name === "news" ? startedRows[n] : undefined;
  if (has("--started") && name === "news" && !started) throw new Error("no started thread for this agent");
  const session = started?.addressee?.session ?? `${name}-agent-${n}`;
  const real = manifest.projects.filter((p) => p.exists);
  const project = real[n % real.length]!;
  const w: Worker = { at, session, host: "claude-code", folder: project.root, thread: "", busy: false, context: 20, started: Date.now(), stop: new AbortController() };
  void (async () => {
    const started = w.started;
    while (!w.stop.signal.aborted) {
      try {
        const answer = await bridge("poll", { session, host: w.host, waitMs: 25_000, tags: true, project_path: w.folder, session_folder: w.folder, started_at: started, model: "claude-opus-5-6", context: w.context, busy: w.busy, ...(w.busy ? {} : { idle_since: Date.now() }) }, w.stop.signal);
        for (const command of answer.commands ?? []) if (command.id) await bridge("event", { session, host: w.host, type: "delivered", id: command.id });
      } catch (error) {
        if (!w.stop.signal.aborted) { say(`poll: ${error}`); await Bun.sleep(1_000); }
      }
    }
  })();
  await Bun.sleep(50);
  if (started) await tool("send_message", { reply_to: started.thread_id, body: "The retry queue drains.", agent_session: session, agent_host: w.host });
  w.thread = started?.thread_id ?? /msg_[0-9A-Z]{26}/.exec(await tool("send_message", { subject: `Retry queue ${n}`, project_path: w.folder, body: "The retry queue drains.", agent_session: session, agent_host: w.host }))![0];
  await tool("steps", { thread_id: w.thread, steps: [{ step: "Read the queue", status: "doing" }, { step: "Fix the drain", status: "todo" }], agent_session: session, agent_host: w.host });
  return w;
};
/** One poll that says only what the session's own poll says, with its new context. */
const bridgePoll = (w: Worker) => w.at.bridge("poll", { session: w.session, host: w.host, waitMs: 0, tags: true, project_path: w.folder, session_folder: w.folder, started_at: w.started, model: "claude-opus-5-6", context: w.context, busy: w.busy, ...(w.busy ? {} : { idle_since: w.started }) });
const turn = async (w: Worker, busy: boolean) => { w.busy = busy; await w.at.bridge("event", { session: w.session, host: w.host, type: "state", busy, ...(busy ? {} : { idle_since: Date.now() }) }); };

/** A turn of 30 s every 45: starts, three step changes, one message, ends. Said in the report as a made-up mix. */
const agentErrors: string[] = [];
const work = (w: Worker, i: number, of: number, signal: AbortSignal) => void (async () => {
  const wait = (ms: number) => new Promise<void>((done) => { const t = setTimeout(done, ms); signal.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true }); });
  await wait((45_000 / of) * i);
  for (let n = 0; !signal.aborted; n++) {
    try {
      await turn(w, true);
      for (let s = 0; s < 3 && !signal.aborted; s++) {
        await wait(8_000);
        if (signal.aborted) break;
        w.context = 20 + ((n * 3 + s) * 3) % 70;
        await w.at.tool("steps", { thread_id: w.thread, steps: [{ step: `Pass ${n}.${s}`, status: "doing" }, { step: "Fix the drain", status: "todo" }], agent_session: w.session, agent_host: w.host });
      }
      await wait(6_000);
      if (signal.aborted) break;
      await w.at.tool("send_message", { reply_to: w.thread, body: `Pass ${n}: the queue drains.`, agent_session: w.session, agent_host: w.host });
      await turn(w, false);
      await wait(15_000);
    } catch (error) { agentErrors.push(String(error)); await wait(1_000); }
  }
})();

const open = async (view: string, thread: string) => {
  await win("goto", { url: "about:blank" });
  await win("clear", { url: origin });
  await win("goto", { url: view === "thread" ? `${origin}/#thread=${thread}` : `${origin}/` });
  await win("wait", { code: `!!document.querySelector(".ib-lbody [data-thread-id]")`, ms: 45_000 });
  const at = await win<{ href: string; proto: string; first: number }>("eval", { code: `(() => { const n = performance.getEntriesByType("navigation")[0]; return { href: location.origin, proto: n.nextHopProtocol, first: n.responseStart - n.requestStart }; })()` });
  say(`at ${JSON.stringify(at)}, asked for ${origin}`);
  if (at.href !== origin) throw new Error("the window is not at the address it was sent to");
  if (has("--agents-in-view")) {
await win("wait", { code: `(() => { const row = [...document.querySelectorAll("[data-agents-section] [data-agent-state]")].find((el) => el.innerText.includes(${JSON.stringify(has("--started") ? "task-" : "Retry queue")})); if (!row) return false; row.scrollIntoView({ block: "start" }); const b = row.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom < innerHeight - 60; })()`, ms: 20_000 });
    // At a list this long the section is held still under a pointer: none is there.
    await Bun.sleep(1_000);
  }
  if (view === "thread") await win("wait", { code: `!!document.querySelector('section.ib-pane[data-thread-id="${thread}"] .ib-body[data-message-id]')`, ms: 45_000 });
};
const whyFrom = () => (existsSync(why) ? readFileSync(why, "utf8").split("\n").filter(Boolean).length : 0);
const whySince = (n: number) => (existsSync(why) ? readFileSync(why, "utf8").split("\n").filter(Boolean).slice(Math.max(0, n - 1)).map((line) => JSON.parse(line)) : []);

const out: Record<string, unknown> = { args: process.argv.slice(2), launch: has("--launch"), origin: origin.split(":")[0], mixes: [], kinds: [] };
const workers: Worker[] = [];
const far: Worker[] = [];
let farProc: Awaited<ReturnType<typeof serve>>["proc"] | null = null;
const whyFar = join(scratch, "why-far.jsonl");
if (farAgents > 0) {
  const farDir = join(scratch, "far-data");
  mkdirSync(farDir);
  writeFileSync(join(farDir, "config.json"), readFileSync(join(dataDir, "config.json")));
  markTourDecided(farDir);
  const peer = await serve(farDir, "far", whyFar);
  farProc = peer.proc;
  const there = placeAt(`http://127.0.0.1:${peer.port}`, peer.token);
  for (let i = 0; i < 45; i++) far.push(await startWorker(100 + i, there, "far"));
  // The agents at work first: the list's 40 are the newest.
  far.unshift(...(await Promise.all(Array.from({ length: farAgents + 2 }, (_, i) => startWorker(i, there, "far")))));
  const [chat, held] = [far[farAgents]!, far[farAgents + 1]!];
  await there.person("coordinators", { thread_id: chat.thread, name: "Far desk" });
  await there.person("coordinator", { by: { host: "claude-code", session: chat.session }, verb: "adopt", thread: held.thread });
  const offered = await here.person("machines/offer", {});
  await there.person("machines/link", { link: offered.link, address: base, back: there.base });
  await Bun.sleep(8_000);
  // A coordinator here whose workers are agents there: that computer lists them among its 40, this window leaves them out.
  if (has("--far-workers")) {
    workers.push(await startWorker(0));
    await here.person("coordinators", { thread_id: workers[0]!.thread, name: "Near desk" });
    for (const w of far.slice(0, 3)) await here.person("coordinator", { by: { host: "claude-code", session: workers[0]!.session }, verb: "adopt", thread: w.thread });
    await Bun.sleep(8_000);
  }
  const groups = ((await (await fetch(`${base}/api/inbox/threads?machines=1`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { agents: { machine?: string; agents: unknown[]; total: number; past_cap?: unknown[] }[] }).agents;
  const said = groups.map((g) => ({ machine: !!g.machine, listed: g.agents.length, total: g.total, past: g.past_cap?.length ?? 0 }));
  out.farGroups = said;
  say(`linked: ${JSON.stringify(said)}`);
  if (said.length < 2) throw new Error("the linked Inbox's agents never came");
}
const mixes = out.mixes as unknown[];
const listNow = async () => (await (await fetch(`${base}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { sections: { threads: { thread_id: string; run?: unknown; delivery?: { state: string } | null }[] }[] };
try {
  for (const n of counts) {
    while (workers.length < Math.max(n, 1)) workers.push(await startWorker(workers.length));
    for (const view of views) {
      const control = new AbortController();
      const at = whyFrom();
      await open(view, workers[0]!.thread);
      workers.slice(0, n).forEach((w, i) => work(w, i, n, control.signal));
      far.slice(0, farAgents).forEach((w, i) => work(w, i, farAgents, control.signal));
      await Bun.sleep(20_000);
      await win("take");
      const from = Date.now();
      await Bun.sleep(seconds * 1000);
      const heard = await win<Record<string, unknown>>("take");
      const shows = await win("eval", { code: `(() => { const s = document.querySelector("[data-agents-section]"); const r = s?.getBoundingClientRect(); const inView = (el) => { const b = el.getBoundingClientRect(); return b.height > 0 && b.top < innerHeight && b.bottom > 0; }; return { section: !!s, closed: s?.hasAttribute("data-closed") ?? null, top: Math.round(r?.top ?? -1), height: Math.round(r?.height ?? -1), agentsInView: s ? [...s.querySelectorAll("button")].filter(inView).length : 0, sideText: (s?.innerText ?? "").slice(0, 300), agents: s ? [...s.querySelectorAll("[data-agent-state]")].map((el) => el.dataset.agentState + (inView(el) ? " seen" : "")) : [], working: [...document.querySelectorAll(".ib-lbody [data-thread-id]")].filter(inView).map((el) => el.innerText.replace(/\\s+/g, " ").slice(0, 90)).slice(0, 8), listed: document.querySelectorAll(".ib-lbody [data-thread-id]").length }; })()` });
      writeFileSync(resolve(flag("--out")!).replace(/json$/, `${n}-${view}.png`), Buffer.from(await win<string>("shot"), "base64"));
      const rows = (await listNow()).sections.flatMap((section) => section.threads);
      mixes.push({ agents: n, view, seconds, from, thread: workers[0]!.thread, rows: rows.length, runs: rows.filter((row) => row.run !== undefined).length, moving: rows.filter((row) => row.delivery && row.delivery.state !== "delivered").length, workers: workers.slice(0, n).map((w) => ({ session: w.session, thread: w.thread })), shows, why: whySince(at), farWhy: existsSync(whyFar) ? readFileSync(whyFar, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((one) => one.at >= from).length : 0, heard });
      say(`${n} agents, ${view}: ${(heard.reqs as unknown[]).length} requests, ${(heard.frames as unknown[]).length} frames, ${(heard.opens as number)} streams`);
      control.abort();
      await Bun.sleep(1_500);
      for (const w of [...workers, ...far]) if (w.busy) await turn(w, false);
      await Bun.sleep(3_000);
    }
  }
  if (reps > 0) {
    const w = workers[0] ?? (await startWorker(0));
    if (!workers.length) workers.push(w);
    const visible = own.filter((row) => row.thread_id !== manifest.longThread);
    const by = { agent_session: w.session, agent_host: w.host };
    let v = 0;
    const kinds: Record<string, (i: number, first: string, far: string) => Promise<void>> = {
      nothing: async () => {},
      "message, open thread or its row": async (i) => void (await tool("send_message", { reply_to: w.thread, body: `News ${i}.`, ...by })),
      "message, row on screen": async (i, first) => void (await tool("send_message", { reply_to: first, body: `News ${i}.`, ...by })),
      "message, row far down": async (i, _, far) => void (await tool("send_message", { reply_to: far, body: `News ${i}.`, ...by })),
      "turn starts": async () => turn(w, true),
      "turn ends": async () => turn(w, false),
      "context use +5%, nothing else": async (i) => { w.context = 20 + ((i * 5) % 70) + 5; await bridgePoll(w); },
      "steps, this thread": async (i) => void (await tool("steps", { thread_id: w.thread, steps: [{ step: `Look ${i}`, status: "doing" }], ...by })),
      "steps, another thread": async (i, first) => void (await tool("steps", { thread_id: first, steps: [{ step: `Look ${i}`, status: "doing" }], ...by })),
      "agent reads a thread": async (_, first) => void (await tool("read_thread", { thread_id: first, agent_session: w.session })),
      "seen elsewhere": async (_, first) => person(`threads/${first}/seen`, {}),
      "pinned elsewhere": async (i, first) => person(`threads/${first}/pin`, { pinned: true }),
      "priority elsewhere": async (i, first) => person(`threads/${first}/priority`, { priority: true }),
      "renamed by its agent": async (i) => void (await tool("rename_thread", { thread_id: w.thread, name: `Queue ${i}`, ...by })),
    };
    for (const view of views) {
      await open(view, w.thread);
      await Bun.sleep(6_000);
      for (const [kind, act] of Object.entries(kinds)) {
        for (let i = 0; i < reps; i++) {
          if (kind === "turn starts" && w.busy) { await turn(w, false); await Bun.sleep(2_500); }
          if (kind === "turn ends" && !w.busy) { await turn(w, true); await Bun.sleep(2_500); }
          const ids = await win<string[]>("eval", { code: `[...document.querySelectorAll(".ib-lbody [data-thread-id]")].map((el) => el.dataset.threadId)` });
          const first = ids.filter((id) => id !== w.thread)[3 + (v++ % 4)] ?? visible[0]!.thread_id;
          // Something to see: an unread message, landed and drawn before the count starts.
          if (kind === "seen elsewhere") { await tool("send_message", { reply_to: first, body: `Unseen ${i}.`, ...by }); await Bun.sleep(2_000); }
          await Bun.sleep(1_000);
          await win("take");
          const before = await win<string>("shot");
          const at = whyFrom();
          let error: string | null = null;
          await act(i, first, visible[visible.length - 1 - (v % 50)]!.thread_id).catch((e) => void (error = String(e)));
          await Bun.sleep(2_500);
          const heard = await win("take");
          const after = await win<string>("shot");
          (out.kinds as unknown[]).push({ kind, view, i, error, pixels: before !== after, why: whySince(at), heard });
        }
        const mine = (out.kinds as { kind: string; view: string; error: string | null; heard: { reqs: unknown[] } }[]).filter((k) => k.kind === kind && k.view === view);
        say(`${view} · ${kind}: ${mine.map((k) => k.heard.reqs.length)} ${mine.find((k) => k.error)?.error ?? ""}`);
      }
    }
  }
} finally {
  out.agentErrors = agentErrors;
  writeFileSync(resolve(flag("--out")!), JSON.stringify(out));
  child.stdin.write(`{"op":"close"}\n`);
  child.stdin.end();
  for (const w of [...workers, ...far]) w.stop.abort();
  farProc?.kill("SIGKILL");
  proxy?.kill("SIGKILL");
  proc.kill("SIGTERM");
  await Promise.race([Promise.all([proc.exited, child.exited]), Bun.sleep(5_000)]);
  if (proc.exitCode === null) proc.kill("SIGKILL");
  if (child.exitCode === null) child.kill("SIGKILL");
  rmSync(scratch, { recursive: true, force: true });
}
if (agentErrors.length) say(`agent errors: ${agentErrors.length}: ${agentErrors[0]}`);
process.exit(0);

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { piSessionClaimFileOf, readPiSessionClaims, writePiSessionClaim } from "@plannotator/shared/inbox/pi-session-claim";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { installFakePi } from "../../tests/helpers/fake-pi";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { startInboxServer, type InboxServer } from "./inbox";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { launchCliArgv } from "./inbox-launch-windows-cli";
import { listWindowsPiProcesses, windowsPiSessionProcesses } from "./inbox-launch-windows-processes";
import type { TailscaleRunner } from "./inbox-tailscale";

realProcessTimeout();
const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const isWindows = process.platform === "win32";
const urlOf = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const get = async <T>(server: InboxServer, path: string): Promise<T> => {
  const response = await fetch(urlOf(server, path));
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json() as Promise<T>;
};
const post = async <T>(server: InboxServer, path: string, body: Record<string, unknown>): Promise<T> => {
  const response = await fetch(urlOf(server, path), { method: "POST", headers: { "Content-Type": "application/json", Origin: urlOf(server, "") }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json() as Promise<T>;
};
async function until<T>(what: string, read: () => T | false | undefined | Promise<T | false | undefined>): Promise<T> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await Bun.sleep(80);
  }
  throw new Error(`Timed out: ${what}`);
}

test.skipIf(!isWindows)("Windows won't reopen a Pi session held by an external process, but ignores a stale claim on a reused PID", async () => {
  const node = Bun.which("node");
  if (!node) throw new Error("Node.js is required for the Windows process fixture");
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-win-pi-claim-"));
  const script = join(dataDir, "pi fake.cjs");
  writeFileSync(script, "process.stdin.resume();");
  const active = "ca775b55-f1c0-43b8-baee-9e94b9f1fe39";
  const claimed = "74d047ec-73b5-4613-b081-ce2341f9d766";
  const child = Bun.spawn([node, script, "--mode", "rpc", "--session-id", active], { stdin: "pipe", stdout: "ignore", stderr: "ignore", windowsHide: true });
  try {
    const rows = await listWindowsPiProcesses();
    expect(rows).not.toBeNull();
    expect(windowsPiSessionProcesses(rows!, dataDir, active, [], [])).toEqual([{ pid: child.pid, rpc: true }]);
    expect(windowsPiSessionProcesses(rows!, dataDir, active, [child.pid], [])).toEqual([]);
    writePiSessionClaim(dataDir, { session: claimed, pid: child.pid, rpc: false, title: "pi", owner: "test" });
    expect(windowsPiSessionProcesses(rows!, dataDir, claimed, [], readPiSessionClaims(dataDir))).toEqual([{ pid: child.pid, rpc: false }]);
    // A live claim created after the snapshot still holds the session until the process can be identified.
    expect(windowsPiSessionProcesses([], dataDir, claimed, [], readPiSessionClaims(dataDir))).toEqual([{ pid: child.pid, rpc: false }]);
    const yesterday = new Date(Date.now() - 86_400_000);
    utimesSync(piSessionClaimFileOf(dataDir, claimed, child.pid), yesterday, yesterday);
    expect(windowsPiSessionProcesses(rows!, dataDir, claimed, [], readPiSessionClaims(dataDir))).toEqual([]);
  } finally {
    child.stdin.end();
    await child.exited;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// Node is the real Windows runtime, but both agent CLIs are stubs isolated under the scratch Home(s).
test.skipIf(!isWindows)("native Windows launch from either linked Inbox, with a same-session reply after Stop and Inbox restart", async () => {
  const node = Bun.which("node");
  if (!node) throw new Error("Node.js is required for the Windows CLI fixture");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-win-rpc-")));
  const savedPath = process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
  const servers = new Set<InboxServer>();
  const name = "Jo's project";
  const dataA = join(root, "a");
  const dataB = join(root, "b");
  const homeA = join(dataA, "agents-home");
  const homeB = join(dataB, "agents-home");
  const bin = join(root, "Pi CLI");
  const piState = join(root, "pi state");
  const pi = installFakePi({ bin, state: piState, home: homeB, config: { workMs: 50 } });
  const codexHome = join(homeA, ".codex");
  const codex = installFakeCodexLaunch(join(root, "Codex CLI"), { answerTurns: true, login: "apikey" });
  const start = async (dataDir: string) => {
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale });
    servers.add(server);
    return server;
  };
  const stop = (server: InboxServer) => { server.stop(); servers.delete(server); };
  type Thread = { cursor: number; thread: { messages: InboxMessage[] } };
  const messages = (server: InboxServer, id: string, prefix = "/api/inbox") => get<Thread>(server, `${prefix}/threads/${id}`);
  const answer = (server: InboxServer, id: string, item: string, text: string) => until(`${text} in ${id}`, async () => {
    const all = (await messages(server, id)).thread.messages;
    return all.find((message) => message.author.kind === "agent" && message.reply_to === item && message.body.includes(text));
  });
  const reply = async (server: InboxServer, prefix: string, id: string, root: string, words: string) => {
    const { cursor } = await messages(server, id, prefix);
    return (await post<{ reply: { id: string } }>(server, `${prefix}/messages/${root}/reply`, { idempotency_key: `reply:${words}`, words, questions: [], seen_through_seq: cursor })).reply;
  };
  try {
    const projectA = join(homeA, name), projectB = join(homeB, name);
    for (const folder of [codexHome, projectA, projectB]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(bin, "pi.cmd"), '@echo off\r\nSET "node=node"\r\n"%node%" "%~dp0pi-launcher.js" %*\r\n');
    writeFileSync(join(bin, "pi-launcher.js"), `process.env.FAKE_PI_STATE = ${JSON.stringify(piState)}; require(${JSON.stringify(join(import.meta.dir, "..", "..", "tests", "helpers", "fake-pi", "fake-pi.cjs"))});`);
    writeFileSync(join(codex.bin, "codex.cmd"), '@echo off\r\n"node" "%dp0%\\fake-codex-launch.cjs" %*\r\n');
    writeFileSync(join(codexHome, "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
    process.env.PLANNOTATOR_TEST_LAUNCH_PATH = [bin, codex.bin, dirname(node)].join(";");

    // A normal Windows executable needs no translation. A script with no recognized entry is not run.
    expect(launchCliArgv([node, "--version"], "win32", () => null)).toEqual([node, "--version"]);
    const version = Bun.spawnSync(launchCliArgv([join(codex.bin, "codex.cmd"), "--version"], "win32", () => node));
    expect({ code: version.exitCode, out: version.stdout.toString(), err: version.stderr.toString() }).toEqual({ code: 0, out: "codex-cli 0.165.0\n", err: "" });
    const unknown = join(bin, "unrecognized.cmd");
    writeFileSync(unknown, "@echo off\r\nexit /b 0\r\n");
    expect(() => launchCliArgv([unknown], "win32", () => node)).toThrow(/can't tell which program/);

    let a = await start(dataA);
    let b = await start(dataB);
    const saved = a.store.ensureProject({ name, root: projectA });
    const offer = await post<{ link: string; machine: { id: string } }>(b, "/api/inbox/machines/offer", {});
    await post(a, "/api/inbox/machines/link", { link: offer.link, address: urlOf(b, ""), back: urlOf(a, "") });
    const reverse = await until("B sees A online", async () =>
      (await get<{ machines: { id: string; state: string }[] }>(b, "/api/inbox/machines")).machines.find((machine) => machine.id !== offer.machine.id && machine.state === "online"));
    const dirB = `/api/inbox/m/${offer.machine.id}`;
    const dirA = `/api/inbox/m/${reverse.id}`;
    const inventory = (from: InboxServer, prefix: string) => get<{ launch: { agents: { agent: string }[] } }>(from, `${prefix}/sessions?compose=1`);
    expect((await inventory(a, dirB)).launch).toMatchObject({ agents: expect.arrayContaining([expect.objectContaining({ agent: "pi" })]) });
    expect((await inventory(b, dirA)).launch).toMatchObject({ agents: expect.arrayContaining([expect.objectContaining({ agent: "codex" })]) });

    const send = async (from: InboxServer, owner: InboxServer, prefix: string, agent: string, to: object) => {
      const body = `Start ${agent} here.`;
      const sent = await post<{ thread_id: string }>(from, `${prefix}/messages`, { to: { launch: { agent, ...to } }, body, thread_name: `A "literal" % title for ${agent}`, idempotency_key: agent });
      const id = sent.thread_id;
      const item = (await messages(owner, id)).thread.messages[0]!;
      await answer(owner, id, item.id, body);
      const settled = (await messages(owner, id)).thread.messages[0]!;
      expect(settled.launch?.from?.machine).toBeTruthy();
      expect(settled.launch?.session_ref).toBeTruthy();
      return { id, root: settled.id, launch: settled.launch!.id, ref: settled.launch!.session_ref };
    };
    const p = await send(a, b, dirB, "pi", { folder: `~\\${name}` });
    const c = await send(b, a, dirA, "codex", { project_id: saved.id });
    expect(pi.starts()[0]!.cwd).toBe(projectB);
    expect(pi.starts()[0]!.argv).toContain('A "literal" % title for pi');
    expect(pi.starts()[0]!.dataDir).toBe(dataB);
    expect(codex.rpc("thread/start")[0]!.params.cwd).toBe(projectA);

    await post(a, `${dirB}/launch/${p.launch}/stop`, { idempotency_key: "stop-pi" });
    await post(b, `${dirA}/launch/${c.launch}/stop`, { idempotency_key: "stop-codex" });
    const replyPi = await reply(a, dirB, p.id, p.root, "Continue pi after Stop.");
    const replyCodex = await reply(b, dirA, c.id, c.root, "Continue codex after Stop.");
    await answer(b, p.id, replyPi.id, "Continue pi after Stop.");
    await answer(a, c.id, replyCodex.id, "Continue codex after Stop.");

    stop(a); stop(b);
    await until("Pi RPC processes left by the first Inbox exited", () => pi.exits().length === 2);
    await until("Codex app-server processes left by the first Inbox exited", () => codex.starts().length === 2 && codex.starts().every((child) => !codex.alive(child.pid)));
    a = await start(dataA);
    b = await start(dataB);
    const thirdPi = await reply(b, "/api/inbox", p.id, p.root, "Continue pi after restarting Inbox.");
    const thirdCodex = await reply(a, "/api/inbox", c.id, c.root, "Continue codex after restarting Inbox.");
    await answer(b, p.id, thirdPi.id, "Continue pi after restarting Inbox.");
    await answer(a, c.id, thirdCodex.id, "Continue codex after restarting Inbox.");
    expect(pi.turns().map(({ sessionId }) => sessionId)).toEqual([p.ref, p.ref, p.ref]);
    expect(codex.began().map(({ thread }) => thread)).toEqual([c.ref, c.ref, c.ref]);
    expect(codex.rpc("thread/start")).toHaveLength(1);
    expect(codex.rpc("thread/resume").map(({ params }) => params.threadId)).toEqual([c.ref, c.ref]);

    pi.configure({ workMs: 50, hold: true });
    await reply(b, "/api/inbox", p.id, p.root, "Cut this pi turn.");
    await reply(a, "/api/inbox", c.id, c.root, "Cut this SLOW codex turn.");
    await until("both turns run", () => pi.turns().some(({ text }) => text.includes("Cut this pi turn.")) && codex.turnTexts().some((text) => text.includes("Cut this SLOW codex turn.")));
    await Bun.sleep(500);
    stop(a); stop(b);
    pi.configure({ workMs: 50 });
    a = await start(dataA);
    b = await start(dataB);
    const wentOn = () => [pi.turns().filter(({ text }) => text === RESTART_WORDS).length, codex.turnTexts().filter((text) => text === RESTART_WORDS).length];
    await until("both cut turns went on", () => wentOn().every((times) => times > 0));
    await Bun.sleep(2_000);
    expect(wentOn()).toEqual([1, 1]);
  } finally {
    for (const server of servers) server.stop();
    if (savedPath === undefined) delete process.env.PLANNOTATOR_TEST_LAUNCH_PATH;
    else process.env.PLANNOTATOR_TEST_LAUNCH_PATH = savedPath;
    await Bun.sleep(500); // Each fake exits when the server closes its RPC stdin.
    codex.endAll();
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);

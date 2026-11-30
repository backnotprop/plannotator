/**
 * The Inbox's Herdr Core client (inbox-herdr.ts) against a stand-in core (tests/helpers/fake-herdr.ts). What this
 * catches: a Herdr that isn't there, is too old, or lacks a method read as ready; a start that loses the command,
 * the folder, the project's space label or the options that make the agent outlive the Inbox; a refusal, a hung or
 * half-open socket, or a garbled answer that throws, hangs, or counts as "nothing started" when it may have; an ended
 * terminal read as live; Stop of a missing terminal read as refused; the person's real socket used under test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { startFakeHerdr, type FakeHerdr, type FakeHerdrOptions } from "../../tests/helpers/fake-herdr";
import { createInboxHerdr, createInboxHerdrFor, herdrVersionTooOld, inboxHerdrInstalled, inboxHerdrLine, inboxHerdrSocketPath, inboxHerdrSpaceLabels, type InboxHerdrMine, type InboxHerdrOpened } from "./inbox-herdr";

const fakes: FakeHerdr[] = [];
afterEach(async () => {
  for (const fake of fakes.splice(0)) await fake.stop();
});

async function setup(options: FakeHerdrOptions = {}) {
  const fake = await startFakeHerdr(options);
  fakes.push(fake);
  // Installed (its core app is there): a core that doesn't answer is then "not open", not "not on this computer".
  const herdr = createInboxHerdr({ socketPath: fake.socketPath, installed: () => true, helloTimeoutMs: 300, callTimeoutMs: 300, runTimeoutMs: 300 });
  return { fake, herdr };
}

const START = { launch: "lch_harbor1", projectKey: "prj_harbor", folder: "/work/harbor", command: "cd '/work/harbor' && exec claude --session-id 1111", pathPrepend: ["/opt/agents/bin"] };

/** The launch record's terminal after a start that opened one. */
const mineOf = (opened: InboxHerdrOpened, launch = START.launch): InboxHerdrMine => {
  if (!opened.opened) throw new Error("not opened");
  return { terminal: opened.terminal, launch, own: opened.own };
};
const kills = (fake: FakeHerdr) => fake.calls.filter((call) => call.method === "terminal.kill").map((call) => call.params);

describe("detecting Herdr", () => {
  test("a core that answers hello is open, with its version; nothing but hello is called", async () => {
    const { fake, herdr } = await setup();
    expect(await herdr.here()).toEqual({ installed: true, open: true, version: "0.1.22" });
    expect(fake.calls.map((call) => call.method)).toEqual(["hello"]);
  });

  test("no socket: not open, and installed only as the install folders say", async () => {
    const none = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => false, helloTimeoutMs: 300 });
    expect(await none.here()).toEqual({ installed: false, open: false });
    const closed = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, helloTimeoutMs: 300 });
    expect(await closed.here()).toEqual({ installed: true, open: false });
  });

  test("a core older than the minimum, or one without a method a start needs, is too old", async () => {
    expect((await (await setup({ version: "0.1.16" })).herdr.here()).old).toBe(true);
    expect((await (await setup({ methods: ["hello", "terminal.run", "terminal.get"] })).herdr.here()).old).toBe(true);
    expect((await (await setup({ version: "0.1.17" })).herdr.here()).old).toBeUndefined();
    expect(herdrVersionTooOld("v0.2.0-beta.1")).toBe(false);
    expect(herdrVersionTooOld("not a version")).toBeNull();
  });

  test("the old Herdr (`herdr`, Herdr 1) is not modern Herdr installed", () => {
    const seen: string[] = [];
    expect(inboxHerdrInstalled("/Users/ada", (path) => (seen.push(path), path === "/Users/ada/.local/bin/herdr"))).toBe(false);
    expect(seen.some((path) => path.endsWith("/herdr"))).toBe(false);
    expect(inboxHerdrInstalled("/Users/ada", (path) => path === "/Users/ada/.local/bin/hc")).toBe(true);
  });
});

describe("starting in Herdr", () => {
  test("one terminal.run: the command with the login PATH first, the folder, the project's own space, no parent, outliving one", async () => {
    const { fake, herdr } = await setup();
    const opened = await herdr.open(START);
    // What tells this terminal apart later: Herdr's core id, when it made it, its program's pid and what it ran.
    expect(opened).toEqual({ opened: true, terminal: "t1", own: { core: fake.coreId(), created_ms: fake.terminals[0]!.created_ms, pid: fake.terminals[0]!.pid!, argv: expect.stringMatching(/^[0-9a-f]{16}$/) } });
    const run = fake.calls.find((call) => call.method === "terminal.run")!;
    expect(run.params).toMatchObject({ cwd: "/work/harbor", no_parent: true, outlive_parent: true, keep: true, labels: { ...inboxHerdrSpaceLabels("prj_harbor"), "plannotator.launch": START.launch } });
    expect(run.params.line).toBe(`PATH='/opt/agents/bin':"$PATH"; export PATH; ${START.command}`);
    // Never a tab label (that would pick the person's tab), never a name (names are unique: a second start would fail).
    expect(Object.keys(run.params.labels as object).sort()).toEqual(["herdr.space", "plannotator.launch"]);
    expect(run.params.name).toBeUndefined();
  });

  test("the space is one per project, never a space the person named", () => {
    expect(inboxHerdrSpaceLabels("prj_harbor")).toEqual(inboxHerdrSpaceLabels("prj_harbor"));
    expect(inboxHerdrSpaceLabels("prj_harbor")["herdr.space"]).not.toBe(inboxHerdrSpaceLabels("prj_fern")["herdr.space"]);
    expect(inboxHerdrSpaceLabels("prj_harbor")["herdr.space"]).toMatch(/^plannotator-[0-9a-f]{12}$/);
  });

  test("not running: nothing sent, and `missing` only when it isn't installed either", async () => {
    const none = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => false, helloTimeoutMs: 300 });
    expect(await none.open(START)).toEqual({ opened: false, sent: false, missing: true });
    const closed = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, helloTimeoutMs: 300 });
    expect(await closed.open(START)).toEqual({ opened: false, sent: false });
  });

  test("too old: refused, and no terminal.run is sent", async () => {
    const { fake, herdr } = await setup({ version: "0.1.12" });
    expect(await herdr.open(START)).toEqual({ opened: false, sent: false, refused: true });
    expect(fake.calls.some((call) => call.method === "terminal.run")).toBe(false);
  });

  test("a JSON-RPC error to the run: refused (it made nothing)", async () => {
    const { herdr } = await setup({ refuse: { "terminal.run": "invalid_params" } });
    expect(await herdr.open(START)).toEqual({ opened: false, sent: false, refused: true });
  });

  test("a hung socket: hello times out quickly, nothing is sent, and the start is never held", async () => {
    const { fake, herdr } = await setup({ mode: "hang" });
    const began = Date.now();
    expect(await herdr.open(START)).toEqual({ opened: false, sent: false });
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(fake.calls.map((call) => call.method)).toEqual(["hello"]);
  });

  test("a half-open socket (accepts, then closes) and a garbled answer read as not open; nothing throws", async () => {
    expect(await (await setup({ mode: "drop" })).herdr.open(START)).toEqual({ opened: false, sent: false });
    expect(await (await setup({ mode: "garble" })).herdr.here()).toMatchObject({ open: false });
  });

  test("a run sent whose answer never comes, with no terminal of its own made: `sent`, so the caller starts nothing beside it", async () => {
    const { fake, herdr } = await setup({ hangOn: ["terminal.run"] });
    const began = Date.now();
    expect(await herdr.open(START)).toEqual({ opened: false, sent: true });
    expect(Date.now() - began).toBeLessThan(2_000);
    // It looked for a terminal with the launch's label before saying so.
    expect(fake.calls.map((call) => call.method)).toEqual(["hello", "terminal.run", "terminal.list"]);
    expect(fake.calls[2]!.params).toEqual({ all: true, labels: { "plannotator.launch": START.launch } });
  });

  test("a slow first start (no answer in time, or Herdr's spawn timeout) that made its terminal: found by its label and recorded, so it can be stopped", async () => {
    for (const runThen of ["hang", { kind: "spawn_failed", message: "the holder did not answer" }, { kind: "unavailable", message: "registry persistence timed out" }] as const) {
      const { fake, herdr } = await setup({ runThen });
      // Another launch's terminal and one of the person's own are never taken for it.
      fake.personRun();
      fake.personRun({ "plannotator.launch": "lch_other" });
      const opened = await herdr.open(START);
      expect(opened).toMatchObject({ opened: true, terminal: "t3", own: { core: fake.coreId(), created_ms: fake.terminals[2]!.created_ms } });
      // Herdr was still starting it: no pid yet, so what it ran tells it apart instead.
      expect(opened.opened && opened.own.pid).toBeUndefined();
      expect(opened.opened && opened.own.argv).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  test("an error that proves nothing started (Herdr's own list): refused, nothing looked up; any other error may have started: never refused", async () => {
    const proved = await setup({ refuse: { "terminal.run": { kind: "spawn_failed", message: "No such file or directory" } } });
    expect(await proved.herdr.open(START)).toEqual({ opened: false, sent: false, refused: true });
    expect(proved.fake.calls.some((call) => call.method === "terminal.list")).toBe(false);
    const stopping = await setup({ refuse: { "terminal.run": { kind: "unavailable", message: "the core is stopping" } } });
    expect(await stopping.herdr.open(START)).toEqual({ opened: false, sent: false, refused: true });
    const unknown = await setup({ refuse: { "terminal.run": { kind: "something_new", message: "?" } } });
    expect(await unknown.herdr.open(START)).toEqual({ opened: false, sent: true });
  });
});

describe("ended and Stop", () => {
  test("gone: live is false, finished or unknown to Herdr is true, no answer is null", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    expect(await herdr.gone(mine)).toBe(false);
    fake.finish("t1");
    expect(await herdr.gone(mine)).toBe(true);
    expect(await herdr.gone({ ...mine, terminal: "t9" })).toBe(true);
    const none = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, callTimeoutMs: 300 });
    expect(await none.gone(mine)).toBeNull();
  });

  test("kill ends its own terminal only; a missing terminal is gone, a refusal is refused, no core is no answer", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    await herdr.open({ ...START, launch: "lch_fern1", projectKey: "prj_fern" });
    expect(await herdr.kill(mine)).toBe("closed");
    expect(fake.terminals.map((each) => each.state)).toEqual(["finished", "live"]);
    expect(kills(fake)).toEqual([{ terminal: "t1" }]);
    expect(await herdr.kill({ ...mine, terminal: "t9" })).toBe("gone");
    const refusing = await setup({ refuse: { "terminal.kill": "busy" } });
    expect(await refusing.herdr.kill(mineOf(await refusing.herdr.open(START)))).toBe("refused");
    expect(await createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, callTimeoutMs: 300 }).kill(mine)).toBe("no_answer");
  });

  test("Herdr wiped (or moved machines) and counts from t1 again: the person's own terminal at the agent's old address is never ended, and isn't read as the agent", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    fake.reset();
    const persons = fake.personRun();
    expect(persons.address).toBe(mine.terminal);
    expect(await herdr.gone(mine)).toBe(true);
    expect(await herdr.kill(mine)).toBe("gone");
    expect(kills(fake)).toEqual([]);
    expect(persons.state).toBe("live");
  });

  test("another launch's terminal at that address, or one whose core is another, is not the agent's", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    expect(await herdr.kill({ ...mine, launch: "lch_someone_else" })).toBe("gone");
    expect(await herdr.gone({ ...mine, own: { ...mine.own!, core: "core-elsewhere" } })).toBe(true);
    expect(await herdr.kill({ ...mine, own: { ...mine.own!, core: "core-elsewhere" } })).toBe("gone");
    expect(kills(fake)).toEqual([]);
    expect(fake.terminals[0]!.state).toBe("live");
  });

  test("a kept terminal that came back as a new shell (after a reboot) is not the agent's: never ended, read as ended", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    fake.keepAsShell(mine.terminal);
    expect(await herdr.gone(mine)).toBe(true);
    expect(await herdr.kill(mine)).toBe("gone");
    expect(kills(fake)).toEqual([]);
    expect(fake.terminals[0]!.state).toBe("live");
    // The same after a start Herdr hadn't finished when it answered (no pid then): what it ran tells them apart.
    const slow = await setup({ runThen: "hang" });
    const pending = mineOf(await slow.herdr.open(START));
    slow.fake.keepAsShell(pending.terminal);
    expect(await slow.herdr.kill(pending)).toBe("gone");
    expect(kills(slow.fake)).toEqual([]);
  });

  test("its program lost and not brought back yet (holder died, Mac restarted): still the agent's; Stop ends it for good, so it never comes back", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    fake.loseProgram(mine.terminal);
    expect(await herdr.gone(mine)).toBe(false);
    expect(await herdr.kill(mine)).toBe("closed");
    expect(kills(fake)).toEqual([{ terminal: "t1" }]);
    fake.keepAsShell(mine.terminal);
    expect(fake.terminals[0]!.state).toBe("finished");
    // After a reboot (the core stopped with it), the same.
    const rebooted = await setup();
    const agent = mineOf(await rebooted.herdr.open(START));
    rebooted.fake.loseProgram(agent.terminal, "server_stop");
    expect(await rebooted.herdr.kill(agent)).toBe("closed");
  });

  test("no pid without Herdr bringing its program back, or a lost program whose argv is a shell now: not the agent's, never ended", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    // Live with no pid and no reason: not the state Herdr brings a program back from.
    fake.terminals[0]!.pid = null;
    expect(await herdr.gone(mine)).toBe(true);
    expect(await herdr.kill(mine)).toBe("gone");
    // Lost, and Herdr already put its shell's argv in (it sets the pid next).
    fake.loseProgram(mine.terminal);
    fake.terminals[0]!.argv = ["/bin/zsh", "-l"];
    expect(await herdr.gone(mine)).toBe(true);
    expect(await herdr.kill(mine)).toBe("gone");
    // Lost, then brought back as a shell.
    const kept = await setup();
    const agent = mineOf(await kept.herdr.open(START));
    kept.fake.loseProgram(agent.terminal);
    kept.fake.keepAsShell(agent.terminal);
    expect(await kept.herdr.kill(agent)).toBe("gone");
    expect(kills(fake)).toEqual([]);
    expect(kills(kept.fake)).toEqual([]);
    expect(kept.fake.terminals[0]!.state).toBe("live");
  });

  test("Stop when the core doesn't answer hello: no answer, and nothing is ended; when it does, the kill follows the terminal's read at once", async () => {
    const { fake, herdr } = await setup();
    const mine = mineOf(await herdr.open(START));
    fake.options.refuse = { hello: "unavailable" };
    expect(await herdr.kill(mine)).toBe("no_answer");
    expect(await herdr.gone(mine)).toBeNull();
    expect(kills(fake)).toEqual([]);
    expect(fake.terminals[0]!.state).toBe("live");
    fake.options.refuse = {};
    const before = fake.calls.length;
    expect(await herdr.kill(mine)).toBe("closed");
    expect(fake.calls.slice(before).map((call) => call.method)).toEqual(["hello", "terminal.get", "terminal.kill"]);
  });

  test("after a run with no answer, a terminal of the same launch made before the run was sent is never taken for it", async () => {
    const { fake, herdr } = await setup({ hangOn: ["terminal.run"] });
    const stale = fake.personRun({ "plannotator.launch": START.launch });
    stale.created_ms -= 10_000;
    expect(await herdr.open(START)).toEqual({ opened: false, sent: true });
    expect(await herdr.find(START.launch, Date.now())).toBeNull();
  });

  test("a record from before the Inbox kept what tells its terminal apart is never ended blind, and nothing is asked", async () => {
    const { fake, herdr } = await setup();
    const { terminal } = mineOf(await herdr.open(START));
    const before = fake.calls.length;
    expect(await herdr.kill({ terminal, launch: START.launch })).toBe("gone");
    expect(await herdr.gone({ terminal, launch: START.launch })).toBe(true);
    expect(fake.calls.length).toBe(before);
    expect(fake.terminals[0]!.state).toBe("live");
  });
});

describe("where the socket is", () => {
  test("Herdr's own rules: HC_SOCKET, XDG_RUNTIME_DIR, /run/user, else the state folder; the session from HC_SESSION", () => {
    const noRun = () => false;
    const noConfig = () => null;
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun, noConfig)).toBe("/Users/ada/.local/state/herdr-core/default/default.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SESSION: "work" }, 501, noRun, noConfig)).toBe("/Users/ada/.local/state/herdr-core/work/work.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SOCKET: "/tmp/x.sock" }, 501, noRun, noConfig)).toBe("/tmp/x.sock");
    expect(inboxHerdrSocketPath("linux", "/home/ada", { XDG_RUNTIME_DIR: "/run/user/1000" }, 1000, noRun, noConfig)).toBe("/run/user/1000/herdr-core/default.sock");
    expect(inboxHerdrSocketPath("linux", "/home/ada", {}, 1000, (path) => path === "/run/user/1000", noConfig)).toBe("/run/user/1000/herdr-core/default.sock");
    expect(inboxHerdrSocketPath("win32", "C:\\Users\\ada", {}, null, noRun, noConfig)).toBeNull();
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SESSION: "../x" }, 501, noRun, noConfig)).toBeNull();
  });

  test("the core's config.toml `socket`, read where the core reads it, after HC_SOCKET and before the runtime and state folders", () => {
    const noRun = () => false;
    const read: string[] = [];
    const config = (text: string) => (path: string) => (read.push(path), text);
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun, config('detach_key = "ctrl+b"\nsocket = "/tmp/hc.sock"\n'))).toBe("/tmp/hc.sock");
    expect(read).toEqual(["/Users/ada/.config/herdr-core/config.toml"]);
    expect(inboxHerdrSocketPath("linux", "/home/ada", { XDG_CONFIG_HOME: "/home/ada/cfg", XDG_RUNTIME_DIR: "/run/user/1000" }, 1000, noRun, config('socket = "/srv/hc.sock"'))).toBe("/srv/hc.sock");
    expect(read.at(-1)).toBe("/home/ada/cfg/herdr-core/config.toml");
    // HC_SOCKET wins; a config without the key, or one that doesn't parse, is no config (the core does the same).
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SOCKET: "/tmp/x.sock" }, 501, noRun, config('socket = "/tmp/hc.sock"'))).toBe("/tmp/x.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun, config('history_mb = 9'))).toBe("/Users/ada/.local/state/herdr-core/default/default.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun, config('socket = "unterminated'))).toBe("/Users/ada/.local/state/herdr-core/default/default.sock");
    // A relative one is relative to the core's own folder: not one the Inbox can reach.
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun, config('socket = "hc.sock"'))).toBeNull();
  });

  test("under test nothing reaches a real socket: bun test has none; a sandbox only its own stand-in, never HC_SOCKET", async () => {
    const real = { HC_SOCKET: "/Users/ada/.local/state/herdr-core/default/default.sock" };
    expect(await createInboxHerdrFor({ ...real, NODE_ENV: "test" }, "/Users/ada", "darwin", 501).here()).toEqual({ installed: false, open: false });
    expect(await createInboxHerdrFor({ ...real, PLANNOTATOR_TEST_SANDBOX: "1" }, "/Users/ada", "darwin", 501).here()).toEqual({ installed: false, open: false });
    const { fake } = await setup();
    const sandboxed = createInboxHerdrFor({ ...real, PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TEST_HERDR_SOCKET: fake.socketPath }, "/Users/ada", "darwin", 501);
    expect((await sandboxed.here()).open).toBe(true);
  });

  test("the line puts each PATH folder first, quoted, and leaves out a folder with a colon", () => {
    expect(inboxHerdrLine("exec claude", [])).toBe("exec claude");
    expect(inboxHerdrLine("exec claude", ["/a b", "/c:d", "/e'f"])).toBe(`PATH='/a b:/e'\\''f':"$PATH"; export PATH; exec claude`);
  });
});

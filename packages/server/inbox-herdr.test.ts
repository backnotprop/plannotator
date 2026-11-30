/**
 * The Inbox's Herdr Core client (inbox-herdr.ts) against a stand-in core (tests/helpers/fake-herdr.ts). What this
 * catches: a Herdr that isn't there, is too old, or lacks a method read as ready; a start that loses the command,
 * the folder, the project's space label or the options that make the agent outlive the Inbox; a refusal, a hung or
 * half-open socket, or a garbled answer that throws, hangs, or counts as "nothing started" when it may have; an ended
 * terminal read as live; Stop of a missing terminal read as refused; the person's real socket used under test.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { startFakeHerdr, type FakeHerdr, type FakeHerdrOptions } from "../../tests/helpers/fake-herdr";
import { createInboxHerdr, createInboxHerdrFor, herdrVersionTooOld, inboxHerdrInstalled, inboxHerdrLine, inboxHerdrSocketPath, inboxHerdrSpaceLabels } from "./inbox-herdr";

const fakes: FakeHerdr[] = [];
afterEach(async () => {
  for (const fake of fakes.splice(0)) await fake.stop();
});

async function setup(options: FakeHerdrOptions = {}) {
  const fake = await startFakeHerdr(options);
  fakes.push(fake);
  // Installed (its core app is there): a core that doesn't answer is then "not open", not "not on this computer".
  const herdr = createInboxHerdr({ socketPath: fake.socketPath, installed: () => true, helloTimeoutMs: 300, callTimeoutMs: 300 });
  return { fake, herdr };
}

const START = { projectKey: "prj_harbor", folder: "/work/harbor", command: "cd '/work/harbor' && exec claude --session-id 1111", pathPrepend: ["/opt/agents/bin"] };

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
    expect(await herdr.open(START)).toEqual({ opened: true, terminal: "t1" });
    const run = fake.calls.find((call) => call.method === "terminal.run")!;
    expect(run.params).toMatchObject({ cwd: "/work/harbor", no_parent: true, outlive_parent: true, keep: true, labels: inboxHerdrSpaceLabels("prj_harbor") });
    expect(run.params.line).toBe(`PATH='/opt/agents/bin':"$PATH"; export PATH; ${START.command}`);
    // Never a tab label (that would pick the person's tab), never a name (names are unique: a second start would fail).
    expect(Object.keys(run.params.labels as object)).toEqual(["herdr.space"]);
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

  test("a run sent whose answer never comes may be running: `sent`, so the caller starts nothing beside it", async () => {
    const { fake, herdr } = await setup({ hangOn: ["terminal.run"] });
    const began = Date.now();
    expect(await herdr.open(START)).toEqual({ opened: false, sent: true });
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(fake.calls.map((call) => call.method)).toEqual(["hello", "terminal.run"]);
  });
});

describe("ended and Stop", () => {
  test("gone: live is false, finished or unknown to Herdr is true, no answer is null", async () => {
    const { fake, herdr } = await setup();
    await herdr.open(START);
    expect(await herdr.gone("t1")).toBe(false);
    fake.finish("t1");
    expect(await herdr.gone("t1")).toBe(true);
    expect(await herdr.gone("t9")).toBe(true);
    const none = createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, callTimeoutMs: 300 });
    expect(await none.gone("t1")).toBeNull();
  });

  test("kill ends its own terminal only; a missing terminal is gone, a refusal is refused, no core is no answer", async () => {
    const { fake, herdr } = await setup();
    await herdr.open(START);
    await herdr.open({ ...START, projectKey: "prj_fern" });
    expect(await herdr.kill("t1")).toBe("closed");
    expect(fake.terminals.map((each) => each.state)).toEqual(["finished", "live"]);
    expect(fake.calls.filter((call) => call.method === "terminal.kill").map((call) => call.params)).toEqual([{ terminal: "t1" }]);
    expect(await herdr.kill("t9")).toBe("gone");
    expect(await (await setup({ refuse: { "terminal.kill": "busy" } })).herdr.kill("t1")).toBe("refused");
    expect(await createInboxHerdr({ socketPath: "/tmp/no-herdr-here/core.sock", installed: () => true, callTimeoutMs: 300 }).kill("t1")).toBe("no_answer");
  });
});

describe("where the socket is", () => {
  test("Herdr's own rules: HC_SOCKET, XDG_RUNTIME_DIR, /run/user, else the state folder; the session from HC_SESSION", () => {
    const noRun = () => false;
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", {}, 501, noRun)).toBe("/Users/ada/.local/state/herdr-core/default/default.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SESSION: "work" }, 501, noRun)).toBe("/Users/ada/.local/state/herdr-core/work/work.sock");
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SOCKET: "/tmp/x.sock" }, 501, noRun)).toBe("/tmp/x.sock");
    expect(inboxHerdrSocketPath("linux", "/home/ada", { XDG_RUNTIME_DIR: "/run/user/1000" }, 1000, noRun)).toBe("/run/user/1000/herdr-core/default.sock");
    expect(inboxHerdrSocketPath("linux", "/home/ada", {}, 1000, (path) => path === "/run/user/1000")).toBe("/run/user/1000/herdr-core/default.sock");
    expect(inboxHerdrSocketPath("win32", "C:\\Users\\ada", {}, null, noRun)).toBeNull();
    expect(inboxHerdrSocketPath("darwin", "/Users/ada", { HC_SESSION: "../x" }, 501, noRun)).toBeNull();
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

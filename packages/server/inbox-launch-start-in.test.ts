/**
 * New message's "Starts in" (approval "new-message-starts-in"): a message's own choice of where its new session starts
 * rides on `to.launch.start_in`, and the engine starts it there by the paths Settings → Agents' "Start new agents in"
 * uses, for that message only (the setting is never written). A choice that can't start the agent is refused before
 * anything is written; no choice is the setting, exactly as before. The launch block says what New message may offer.
 *
 * The launch engine with the agents' hosts, T3 Code, Orca and Rex standing in (tests/helpers/t3-launch.ts,
 * tests/helpers/fake-orca.ts), in a scratch home and data folder. No Inbox server, no runtime and no agent run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchAgent } from "@plannotator/core/inbox-types";
import { startInDefault, startInRows } from "../inbox/compose/startIn";
import { makeFakeOrca } from "../../tests/helpers/fake-orca";
import { startFakeRex } from "../../tests/helpers/fake-rex";
import { createInboxRex, INBOX_REX_FRESH_MS } from "./inbox-rex";
import { t3LaunchSetup, until } from "../../tests/helpers/t3-launch";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

/** The engine with "Start new agents in" `startIn`, Orca and T3 Code on this computer, and Rex standing in. */
function setup(startIn: "inbox" | "orca" | "t3" | "rex", options: { orca?: false; rexKnown?: boolean | null | (() => boolean | null); inboxTool?: Record<string, boolean> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-starts-in-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const orca = options.orca === false ? null : makeFakeOrca(root, { running: true, repos: [] });
  const t = t3LaunchSetup(cleanup, { startIn, rex: true, rexCommands: true, omp: true, ...(options.rexKnown !== undefined ? { rexKnown: options.rexKnown } : {}), ...(options.inboxTool ? { inboxTool: options.inboxTool } : {}), ...(orca ? { pathFirst: orca.binDir } : {}) });
  /** What compose sends for a new session in the project, with this message's "Starts in" when there is one. */
  const prepare = (agent: InboxLaunchAgent, startIn: unknown, body: string) => {
    const target = t.launch.target({ launch: { agent, project_id: t.project.id, ...(startIn === undefined ? {} : { start_in: startIn }) } })!;
    return t.launch.prepare(target, { name: "Harbor notes", body, resolveProject: async () => t.project });
  };
  /** A whole Send: prepared, written and begun. */
  const send = async (agent: InboxLaunchAgent, startIn: unknown, body: string) => {
    const prepared = await prepare(agent, startIn, body);
    const message = t.store.startPersonThread({ project_id: t.project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body.slice(0, 40), launch: prepared.launch }).message;
    t.launch.begin(message);
    return message;
  };
  const orcaLaunches = () => (orca ? orca.calls().filter((c) => c.argv[0] === "agent" && c.argv[1] === "launch") : []);
  const setting = () => (JSON.parse(readFileSync(join(t.dataDir, "config.json"), "utf8")) as { inboxLaunch: { startIn?: string } }).inboxLaunch.startIn;
  return { ...t, prepare, send, orcaLaunches, setting };
}

describe("New message's Starts in", () => {
  test("with no choice the setting decides, exactly as before", async () => {
    const inOrca = setup("orca");
    const launch = (await inOrca.prepare("claude-code", undefined, "One.")).launch;
    expect(launch.orca).toEqual({});
    expect(launch.t3).toBeUndefined();
    expect(launch.rex).toBeUndefined();
    const background = setup("inbox");
    const plain = (await background.prepare("claude-code", undefined, "Two.")).launch;
    expect([plain.orca, plain.t3, plain.rex]).toEqual([undefined, undefined, undefined]);
  });

  test("a message's choice starts it there, for that message only, and never writes the setting", async () => {
    const t = setup("inbox");
    const chosen = await t.send("claude-code", "orca", "Tidy the harbor deploy notes.");
    await until("the Orca chat", () => t.store.message(chosen.id)!.launch!.session_ref);
    expect(t.orcaLaunches()).toHaveLength(1);
    expect(t.store.message(chosen.id)!.to).toMatchObject({ host: "orca" });
    expect(t.background).toHaveLength(0);
    expect(t.setting()).toBeUndefined();
    // The next message with no choice starts where the setting says: in the background, Orca not asked again.
    await t.send("claude-code", undefined, "Keep the rollback steps.");
    await until("the background start", () => t.background.length > 0);
    expect(t.orcaLaunches()).toHaveLength(1);
  });

  test("the background chosen for a message wins over a place in Settings: Orca is never asked", async () => {
    const t = setup("orca");
    const chosen = await t.send("claude-code", "inbox", "Three.");
    await until("the background start", () => t.background.length > 0);
    expect(t.store.message(chosen.id)!.launch!.orca).toBeUndefined();
    expect(t.orcaLaunches()).toHaveLength(0);
    expect(t.setting()).toBe("orca");
  });

  test("T3 Code and Rex chosen for a message are fixed on its launch as the setting would fix them", async () => {
    const t = setup("inbox");
    expect((await t.prepare("codex", "t3", "Four.")).launch.t3).toEqual({});
    const rex = (await t.prepare("pi", "rex", "Five.")).launch;
    expect(rex.rex).toEqual({});
    expect(rex.t3).toBeUndefined();
  });

  // OpenCode and Pi with their Inbox tool off (their default): an Orca chat of theirs could never read the message.
  test("a choice that can't start the agent is refused in the not-ready words, with nothing written or started", async () => {
    const t = setup("inbox");
    await expect(t.prepare("opencode", "orca", "Six.")).rejects.toMatchObject({ code: "agent_unavailable", message: "OpenCode can't be started in Orca. Nothing was sent." });
    await expect(t.prepare("codex", "rex", "Seven.")).rejects.toMatchObject({ code: "agent_unavailable", message: "Codex can't be started in Rex. Nothing was sent." });
    await expect(t.prepare("pi", "orca", "Eight.")).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(t.store.listRows()).toHaveLength(0);
    expect(t.orcaLaunches()).toHaveLength(0);
    expect(t.background).toHaveLength(0);
  });

  test("OpenCode and Pi chosen for Orca while their Inbox tool is on are fixed on the launch, and start there", async () => {
    const t = setup("inbox", { inboxTool: { opencode: true, pi: true } });
    expect((await t.prepare("opencode", "orca", "Six.")).launch.orca).toEqual({});
    const chosen = await t.send("pi", "orca", "Tidy the harbor deploy notes.");
    await until("the Orca chat", () => t.store.message(chosen.id)!.launch!.session_ref);
    expect(t.orcaLaunches()).toHaveLength(1);
    expect(t.background).toHaveLength(0);
  });

  test("a choice that names no place is refused at the request", () => {
    const t = setup("inbox");
    expect(() => t.launch.target({ launch: { agent: "claude-code", project_id: t.project.id, start_in: "herdr" } })).toThrow(expect.objectContaining({ code: "validation_error", details: { field: "to.launch.start_in" } }));
  });

  test("the launch block gives New message the setting and, for each place, the agents it takes and whether it is here", async () => {
    const t = setup("orca");
    const block = (await t.launch.composeBlock())!;
    expect(block.start_in?.default).toBe("orca");
    const place = (id: string) => {
      const found = block.start_in?.places.find((p) => p.id === id);
      return found && { ...found, agents: [...found.agents].sort() };
    };
    // Oh My Pi's Inbox tool is on by default; OpenCode's and Pi's are off, so Orca doesn't take them.
    expect(place("orca")).toEqual({ id: "orca", agents: ["claude-code", "codex", "oh-my-pi"], here: true });
    expect(place("t3")).toEqual({ id: "t3", agents: ["claude-code", "codex", "opencode", "pi"], here: true });
    // Rex's stand-in has no last read to give: Rex is not here, and Settings' own read (which would say yes) is not asked.
    expect(place("rex")).toEqual({ id: "rex", agents: ["claude-code", "opencode", "pi"], here: false });
    const none = setup("inbox", { orca: false });
    const without = (await none.launch.composeBlock())!;
    expect(without.start_in?.default).toBe("inbox");
    expect(without.start_in?.places.find((p) => p.id === "orca")?.here).toBe(false);
    // Turned on, they are Orca's too.
    const on = setup("orca", { inboxTool: { opencode: true, pi: true } });
    expect([...(await on.launch.composeBlock())!.start_in!.places.find((p) => p.id === "orca")!.agents].sort()).toEqual(["claude-code", "codex", "oh-my-pi", "opencode", "pi"]);
  });

  test("the coordinator's local choice keeps Orca for agents with their Inbox tool enabled", () => {
    const off = setup("orca");
    expect(off.launch.startsIn("orca", "pi")).toBe(false);
    expect(off.launch.localStartIn("pi")).toBe("inbox");
    const on = setup("orca", { inboxTool: { pi: true } });
    expect(on.launch.startsIn("orca", "pi")).toBe(true);
    expect(on.launch.localStartIn("pi")).toBe("orca");
  });

  test("Rex is here for New message as its last read said, and opening New message starts no read of Rex", async () => {
    const attached = setup("inbox", { rexKnown: true });
    expect((await attached.launch.composeBlock())!.start_in?.places.find((p) => p.id === "rex")?.here).toBe(true);
    const gone = setup("rex", { rexKnown: false });
    const block = (await gone.launch.composeBlock())!;
    expect(block.start_in?.default).toBe("rex");
    expect(block.start_in?.places.find((p) => p.id === "rex")?.here).toBe(false);
    expect(gone.rexOpens).toHaveLength(0);
  });

  test("Rex as the setting with no read since the Inbox started: the block says not known (not 'not here'), and a Send with no choice opens it in Rex", async () => {
    const t = setup("rex", { rexKnown: null });
    const block = (await t.launch.composeBlock())!;
    expect(block.start_in?.default).toBe("rex");
    // null, never false: New message must not say "the background" or "Not on this computer" for a Send that goes to Rex.
    expect(block.start_in?.places.find((p) => p.id === "rex")?.here).toBeNull();
    expect(t.rexOpens).toHaveLength(0);
    const sent = await t.send("claude-code", undefined, "Tidy the harbor deploy notes.");
    expect(t.store.message(sent.id)!.launch!.rex).toBeDefined();
    await until("the Rex tab", () => t.rexOpens.length > 0);
    expect(t.rexOpens).toHaveLength(1);
    expect(t.background).toHaveLength(0);
  });

  test("Rex as the setting, read absent and opened since: once that read is old the block says not known, so New message offers Rex as the default", async () => {
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    let clock = 1_000_000;
    const rex = createInboxRex({ socketPath: fake.socketPath, readTimeoutMs: 1_000, now: () => clock });
    cleanup.push(() => rex.close());
    // Settings → Agents is opened while Rex's app is closed: its read says absent.
    fake.setApp(false);
    expect(await rex.appAttachedNow()).toBe(false);
    const t = setup("rex", { rexKnown: () => rex.attachedKnown() });
    const rexHere = async () => {
      const block = (await t.launch.composeBlock())!.start_in!;
      return { block, here: block.places.find((p) => p.id === "rex")?.here };
    };
    expect((await rexHere()).here).toBe(false);
    // Rex's app is opened; nothing reads it again.
    fake.setApp(true);
    const opened = fake.connections().opened;
    clock += INBOX_REX_FRESH_MS;
    const { block, here } = await rexHere();
    expect(here).toBeNull();
    expect(fake.connections().opened).toBe(opened);
    // What the dialog shows from that block: Rex is where it starts, and its row is the default and can be picked.
    expect(startInDefault(block, "claude-code")).toBe("rex");
    expect(startInRows(block, "claude-code", null).find((r) => r.id === "rex")).toMatchObject({ note: "default", off: false });
    // And a Send with no pick does open it in Rex.
    await t.send("claude-code", undefined, "Tidy the harbor deploy notes.");
    await until("the Rex tab", () => t.rexOpens.length > 0);
    expect(t.background).toHaveLength(0);
  });

  test("a refused pick for a folder to create makes no folder: the check runs before anything is made", async () => {
    const t = setup("inbox");
    const target = t.launch.target({ launch: { agent: "pi", folder: "~/code/harbor-next", create: true, start_in: "orca" } })!;
    await expect(t.launch.prepare(target, { name: "Harbor next", body: "Start it.", resolveProject: async () => t.project })).rejects.toMatchObject({ code: "agent_unavailable", message: "Pi can't be started in Orca. Nothing was sent." });
    expect(existsSync(join(t.home, "code", "harbor-next"))).toBe(false);
    expect(t.store.listRows()).toHaveLength(0);
    expect(t.orcaLaunches()).toHaveLength(0);
  });
});

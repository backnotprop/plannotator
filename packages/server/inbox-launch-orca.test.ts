/**
 * Start an agent in Orca: Settings → Agents' "Start new agents in" Orca, as T3 Code is. New message starts the
 * person's Claude Code or Codex as a new Orca chat in the project's folder, with a fixed first prompt and the person's
 * model and effort; a folder Orca has no project for is added first. When Orca isn't open or says no, the agent starts
 * in the background and the line says why. OpenCode, Pi and Oh My Pi start in Orca the Codex way while their Inbox
 * tool is on, and in the background as before while it is off.
 *
 * The launch engine and the real Orca runner against the Orca stand-in (tests/helpers/fake-orca.ts: an `orca` that
 * answers `status`, `repo list`, `repo add` and `agent launch` as Orca 1.4.281's CLI does), in a scratch home and data
 * folder, with the agents' own hosts standing in (tests/helpers/t3-launch.ts). No Inbox server, no Orca and no agent run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_ORCA_TOO_OLD, INBOX_RUN_IN_ORCA_STOP } from "@plannotator/core/inbox-launch-choice";
import { INBOX_LAUNCHED_LINE, INBOX_ORCA_DOORBELL_BODY, isInboxOrcaDoorbell } from "@plannotator/shared/inbox/connection";
import { FAKE_ORCA_SESSION, makeFakeOrca, type FakeOrcaState } from "../../tests/helpers/fake-orca";
import { t3LaunchSetup, until } from "../../tests/helpers/t3-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createOrcaLaunchHost, ORCA_CONNECT_WAIT_MS, ORCA_FIRST_PROMPT, ORCA_LAUNCH_INTERRUPTED, ORCA_STARTED_IN_TERMINAL, orcaAppCommands, orcaChildEnv, orcaFor, orcaLaunchArgs } from "./inbox-launch-orca";
import { noteOrcaOld, noteOrcaVersion, orcaKnownOld, orcaVersionTooOld } from "./inbox-orca-version";
import { createInboxReplyLaunch } from "./inbox-reply-launch";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

/** The engine with "Start new agents in" Orca, and the Orca stand-in on PATH (`orca: null`: no Orca on this computer). */
function setup(orca: Partial<FakeOrcaState> | null = {}, startIn: "orca" | "inbox" = "orca", extra: { orcaStartTimeoutMs?: number; inboxTool?: Record<string, boolean>; omp?: true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-orca-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = orca ? makeFakeOrca(root, { running: true, repos: [], ...orca }) : null;
  const t = t3LaunchSetup(cleanup, { startIn, t3: false, ...extra, ...(fake ? { pathFirst: fake.binDir } : {}) });
  return { ...t, orca: fake };
}

const launches = (fake: ReturnType<typeof makeFakeOrca>) => fake.calls().filter((c) => c.argv[0] === "agent" && c.argv[1] === "launch");
const adds = (fake: ReturnType<typeof makeFakeOrca>) => fake.calls().filter((c) => c.argv[0] === "repo" && c.argv[1] === "add");
const flag = (argv: string[], name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);

describe("Start new agents in Orca", () => {
  test("Claude Code starts as an Orca chat in the project's folder, with the model and the effort, and none of the person's words on the command line", async () => {
    const t = setup();
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy", { model: "opus", effort: "high" });
    const session = await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(session).toBe(FAKE_ORCA_SESSION);
    const [call] = launches(t.orca!);
    expect(call!.argv).toEqual(expect.arrayContaining(["--agent", "claude", "--surface", "chat", "--json"]));
    expect(flag(call!.argv, "--worktree")).toBe(`path:${t.shop}`);
    // The prompt is the fixed line: neither the message, the thread's title nor its id is on Orca's command line.
    expect(flag(call!.argv, "--prompt")).toBe(ORCA_FIRST_PROMPT);
    for (const arg of call!.argv) for (const word of ["Fix the checkout total", "Checkout copy", root.thread_id]) expect(arg).not.toContain(word);
    expect(flag(call!.argv, "--model")).toBe("opus");
    expect(flag(call!.argv, "--effort")).toBe("high");
    expect(call!.cwd).toBe(t.shop);
    // The chat is Orca's, and nothing started in the background. The message waits in the Inbox for the chat's session.
    const settled = t.store.message(root.id)!;
    expect(settled.to).toMatchObject({ host: "orca", session: FAKE_ORCA_SESSION });
    expect(settled.delivery).toBeUndefined();
    expect(t.background).toHaveLength(0);
    expect(t.launch.runOfMessage(root.id)?.orca).toMatchObject({ started: true });
  });

  // Finding 5: the chat's Claude reaches the Inbox as its own Claude Code session, never as Orca's chat id.
  test("once the chat's Claude Code polls and names its chat, the message and a reply written meanwhile are that session's to take", async () => {
    const t = setup();
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    const early = t.store.sendReply(root.id, { words: "Also the tax line.", questions: [], idempotency_key: "early" } as never).reply!;
    const claude = "5b0c7d1e-2f3a-4b5c-8d9e-0f1a2b3c4d5e";
    const pendingFor = () => (t.store.pendingRepliesFor(new Set([claude])).get(claude) ?? []).map((m) => m.id);
    expect(pendingFor()).toEqual([]);
    // Another chat's poll moves nothing.
    t.launch.orcaChat(claude, "some-other-chat");
    expect(t.store.message(root.id)!.to).toMatchObject({ host: "orca" });
    t.launch.orcaChat(claude, FAKE_ORCA_SESSION);
    expect(t.store.message(root.id)!.to).toEqual({ host: "claude-code", session: claude });
    expect(pendingFor()).toEqual(expect.arrayContaining([root.id, early.id]));
    // Still Orca's chat: Stop stays Orca's, and Orca's id is kept for asking it.
    expect(t.store.message(root.id)!.launch!.session_ref).toBe(FAKE_ORCA_SESSION);
    const stopped = await t.route(t.store.message(root.id)!.launch!.id, "stop");
    expect(stopped).toMatchObject({ ok: false, message: INBOX_RUN_IN_ORCA_STOP });
  });

  // Finding 1: Try again after an answer that never came opened a second chat.
  test("no answer in time: Try again gets the chat Orca made, under the same launch id, and never makes a second", async () => {
    const t = setup({ loseReply: 1, loseAs: "hang" }, "orca", { orcaStartTimeoutMs: 1500 });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the failed start", () => t.store.message(root.id)!.launch!.error);
    expect(t.background).toHaveLength(0);
    const first = flag(launches(t.orca!)[0]!.argv, "--retry-launch");
    expect(first).toMatch(/^\d{13}-[0-9a-f]{32}$/);
    await t.route(t.store.message(root.id)!.launch!.id, "retry");
    const session = await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(session).toBe(FAKE_ORCA_SESSION);
    expect(launches(t.orca!).map((c) => flag(c.argv, "--retry-launch"))).toEqual([first, first]);
    expect(Object.keys(t.orca!.state().chats ?? {})).toEqual([FAKE_ORCA_SESSION]);
  });

  // Finding 2: Orca's own "outcome unknown", or no JSON, started a background agent beside the chat.
  for (const loseAs of ["unknown", "garbage"] as const) {
    test(`Orca can't say whether it made the chat (${loseAs}): nothing starts in the background, and Try again takes the chat`, async () => {
      const t = setup({ loseReply: 1, loseAs });
      const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
      await until("the failed start", () => t.store.message(root.id)!.launch!.error);
      expect(t.background).toHaveLength(0);
      expect(t.store.message(root.id)!.launch!.orca).toEqual({});
      await t.route(t.store.message(root.id)!.launch!.id, "retry");
      expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
      expect(Object.keys(t.orca!.state().chats ?? {})).toEqual([FAKE_ORCA_SESSION]);
      expect(t.background).toHaveLength(0);
    });
  }

  // Finding 3: Orca kept the first prompt ("not-delivered"): the chat would sit there and its Claude never start.
  test("Orca didn't put the first prompt in: the chat gets the Inbox's doorbell mail on stdin (nothing of the message), and the message is never marked delivered", async () => {
    const t = setup({ promptOutcome: "not-delivered" });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the mail", () => t.orca!.mail().length > 0);
    expect(t.orca!.mail()).toEqual([expect.objectContaining({ to: `orca_session_id:${FAKE_ORCA_SESSION}`, from: "plannotator-inbox", subject: "Plannotator Inbox", body: INBOX_ORCA_DOORBELL_BODY })]);
    // As Orca shows it, the chat's mod knows it for the doorbell.
    expect(isInboxOrcaDoorbell(t.orca!.mail()[0]!.turn)).toBe(true);
    expect(t.store.message(root.id)!.delivery).toBeUndefined();
  });

  // The prep report: Orca 1.4.259 answers `orchestration send --body-file` with "Unknown flag --body-file".
  test("an Orca too old for the mail: the chat is made, nothing starts in the background, and the line and Settings say to update Orca", async () => {
    const t = setup({ promptOutcome: "not-delivered", old: true });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    const error = await until("the failed start", () => t.store.message(root.id)!.launch!.error);
    expect(error.text).toBe(INBOX_ORCA_TOO_OLD);
    expect(launches(t.orca!)).toHaveLength(1);
    expect(t.orca!.mail()).toEqual([]);
    expect(t.background).toHaveLength(0);
    expect(await t.settings()).toMatchObject({ orca_here: true, orca_old: true });
    // Updated, Try again asks Orca for the same chat and the mail goes in.
    t.orca!.set({ old: undefined });
    await t.route(t.store.message(root.id)!.launch!.id, "retry");
    await until("the mail", () => t.orca!.mail().length > 0);
    expect(new Set(launches(t.orca!).map((c) => flag(c.argv, "--retry-launch"))).size).toBe(1);
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(await t.settings()).not.toHaveProperty("orca_old");
    expect(t.background).toHaveLength(0);
  });

  test("an older Orca still starts the chat as a newer one does, and a version `orca status` reports says whether it is too old", async () => {
    const t = setup({ old: true });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(t.store.message(root.id)!.launch!.error ?? null).toBeNull();
    expect(t.background).toHaveLength(0);
    // Nothing has said it is old yet: Settings says nothing of it.
    expect(await t.settings()).not.toHaveProperty("orca_old");
    t.orca!.set({ version: "1.4.259" });
    expect(await until("Orca's version", async () => (await t.settings()).orca_old === true)).toBe(true);
    t.orca!.set({ version: "1.4.282" });
    expect(await until("Orca's newer version", async () => !("orca_old" in (await t.settings())))).toBe(true);
  });

  test("Orca can't confirm the first prompt (unconfirmed): it is never sent again", async () => {
    const t = setup({ promptOutcome: "unconfirmed" });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(t.orca!.mail()).toEqual([]);
    expect(t.store.message(root.id)!.delivery).toBeUndefined();
  });

  // Finding 6: the Inbox closing mid-start left a dead line.
  test("the Inbox closed during the start: the restarted Inbox asks Orca again under the same id and takes the chat it made", async () => {
    const t = setup({ repos: [] });
    const root = await t.prepare("Fix the checkout total.");
    // The cut start: its id written down, then `agent launch` ran (Orca made the chat) and the Inbox closed before the answer.
    const retry = "1764400000000-0123456789abcdef0123456789abcdef";
    const dir = join(t.dataDir, "inbox", "launch", root.launch!.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "orca-start.json"), `${JSON.stringify({ retry })}\n`);
    t.orca!.set({ repos: [{ id: "repo-1", displayName: "shop", path: t.shop }] });
    const made = Bun.spawn([t.orca!.bin, ...orcaLaunchArgs({ folder: t.shop }, "claude", retry)], { cwd: t.shop, stdout: "pipe", stderr: "pipe" });
    await made.exited;
    const again = t.restart();
    // The restarted Inbox's read of the line: the cut start is asked again, once.
    expect(again.runOfMessage(root.id)).toMatchObject({ state: "failed", cause: ORCA_LAUNCH_INTERRUPTED });
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(launches(t.orca!).map((c) => flag(c.argv, "--retry-launch"))).toEqual([retry, retry]);
    expect(Object.keys(t.orca!.state().chats ?? {})).toEqual([FAKE_ORCA_SESSION]);
    expect(t.background).toHaveLength(0);
  });

  // Finding 4: a long first turn read as "hasn't connected" after 10 minutes.
  test("ten minutes on and its Claude hasn't reached the Inbox: not called unconnected while Orca says its turn runs", async () => {
    const t = setup();
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    t.orca!.set({ chats: { [FAKE_ORCA_SESSION]: { kind: "chat", open: true, state: "working" } } });
    const shows = () => t.orca!.calls().filter((c) => c.argv[0] === "agent" && c.argv[1] === "show").length;
    // Before the line is due, Orca is never asked.
    t.launch.runOfMessage(root.id);
    expect(shows()).toBe(0);
    t.clock.now += ORCA_CONNECT_WAIT_MS + 1000;
    t.launch.runOfMessage(root.id);
    await until("Orca asked", () => shows() > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.launch.runOfMessage(root.id)?.state).not.toBe("failed");
  });

  test("a folder Orca has no project for is added once; one it has is not added again", async () => {
    const t = setup();
    const first = await t.send("One.", "claude-code", "One");
    await until("the first chat", () => t.store.message(first.id)!.launch!.session_ref);
    expect(adds(t.orca!).map((c) => flag(c.argv, "--path"))).toEqual([t.shop]);
    // Not a git repository's top: added as a folder.
    expect(adds(t.orca!)[0]!.argv).toContain("folder");
    const second = await t.send("Two.", "claude-code", "Two");
    await until("the second chat", () => t.store.message(second.id)!.launch!.session_ref);
    expect(adds(t.orca!)).toHaveLength(1);
    expect(launches(t.orca!)).toHaveLength(2);
  });

  // The probe: Orca keeps a folder as it was given (`/tmp/…`, not `/private/tmp/…`) and selects it only that way.
  test("a project Orca keeps under another name for the folder (a link) is used as Orca names it, and not added again", async () => {
    const t = setup();
    const link = join(t.root, "shop-link");
    symlinkSync(t.shop, link);
    t.orca!.set({ repos: [{ id: "repo-1", displayName: "shop", path: link }] });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(adds(t.orca!)).toHaveLength(0);
    expect(flag(launches(t.orca!)[0]!.argv, "--worktree")).toBe(`path:${link}`);
    expect(t.background).toHaveLength(0);
  });

  // Seen in use: 35 projects, some with uploaded icons (data: URLs), made `repo list` 68–900 KB, past the 64 Ki
  // every other call keeps; the cut JSON read as "Orca didn't list its projects" and the agent started in the background.
  test("a project list past 64 KB (projects with uploaded icons) is read whole: the chat starts in Orca", async () => {
    const t = setup();
    const icon = `data:image/png;base64,${"A".repeat(30_000)}`;
    const others = Array.from({ length: 5 }, (_, i) => ({ id: `repo-${i + 2}`, displayName: `other-${i}`, path: join(t.root, `other-${i}`), repoIcon: { type: "image", source: "upload", src: icon } }));
    t.orca!.set({ repos: [...others, { id: "repo-1", displayName: "shop", path: t.shop }] });
    const root = await t.send("Fix the checkout total.", "claude-code", "Checkout copy");
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(adds(t.orca!)).toHaveLength(0);
    expect(t.background).toHaveLength(0);
  });

  test("a git repository's top is added as a git project", async () => {
    const t = setup();
    mkdirSync(join(t.shop, ".git"));
    const root = await t.send("Three.", "claude-code", "Three");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(adds(t.orca!)[0]!.argv).not.toContain("--kind");
  });

  test("an effort with no model goes on no command line (Orca needs a model for it)", async () => {
    const t = setup();
    const root = await t.send("Four.", "claude-code", "Four", { effort: "high" });
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(launches(t.orca!)[0]!.argv).not.toContain("--effort");
    expect(launches(t.orca!)[0]!.argv).not.toContain("--model");
  });

  test("Orca closed: it starts in the background, and the line says why", async () => {
    const t = setup({ running: false });
    const root = await t.send("Five.", "claude-code", "Five");
    await until("the background start", () => t.background.length > 0 && t.store.message(root.id)!.launch!.orca?.unavailable);
    expect(launches(t.orca!)).toHaveLength(0);
    expect(t.store.message(root.id)!.to?.host).toBe("claude-code");
    expect(t.launch.runOfMessage(root.id)?.orca).toMatchObject({ unavailable: true });
  });

  test("no Orca on this computer: it starts in the background, the line never says Orca isn't open, and Settings doesn't offer Orca", async () => {
    const t = setup(null);
    const root = await t.send("Six.", "claude-code", "Six");
    await until("the background start", () => t.background.length > 0 && t.store.message(root.id)!.launch!.orca?.refused);
    expect(t.store.message(root.id)!.launch!.orca?.unavailable).toBeUndefined();
    // Orca was never asked: the line says it isn't on this computer (`missing`), not that it didn't start a chat.
    expect(t.launch.runOfMessage(root.id)?.orca).toMatchObject({ refused: true, missing: true });
    const settings = await t.settings();
    // Oh My Pi's Inbox tool is on by default; OpenCode's and Pi's are off, so they aren't Orca's.
    expect(settings).toMatchObject({ orca_here: false, orca_agents: ["claude-code", "oh-my-pi", "codex"] });
    // Not known, so not said: "Orca isn't open on this computer now" needs `orca_open: false`.
    expect(settings).not.toHaveProperty("orca_open");
  });

  // The review's cost note: Settings → Agents ran `orca status` (up to 10 s) before it answered.
  test("Settings → Agents never waits on a slow `orca status`, and says nothing of Orca being open until it answers", async () => {
    const t = setup({});
    const fake = t.orca!;
    // A status that takes 4 s: the stand-in's own `status` waits first.
    fake.set({ statusDelayMs: 4000 });
    const started = Date.now();
    const settings = await t.settings();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(settings).toMatchObject({ orca_here: true });
    expect(settings).not.toHaveProperty("orca_open");
  });

  test("Orca says no: it starts in the background, marked refused", async () => {
    const t = setup({ refuseLaunch: "incompatible_runtime" });
    const root = await t.send("Seven.", "claude-code", "Seven");
    await until("the background start", () => t.background.length > 0 && t.store.message(root.id)!.launch!.orca?.refused);
    expect(t.launch.runOfMessage(root.id)?.orca).toMatchObject({ refused: true });
    expect(t.launch.runOfMessage(root.id)?.orca?.missing).toBeUndefined();
  });

  // Every call carries `--retry-launch`, so Orca answers its host's refusal of the request's form as "unknown".
  test("Orca's host refuses the request's form (invalid_argument, answered as unknown): it starts in the background, never Try again forever", async () => {
    const t = setup({ refuseLaunch: "invalid_argument" });
    const root = await t.send("Seven.", "claude-code", "Seven");
    await until("the background start", () => t.background.length > 0 && t.store.message(root.id)!.launch!.orca?.refused);
    expect(t.store.message(root.id)!.launch!.error ?? null).toBeNull();
    expect(t.background).toHaveLength(1);
    expect(launches(t.orca!)).toHaveLength(1);
  });

  test("an unknown answer with no refusal in it (a lost reply) still starts nothing in the background", async () => {
    const t = setup({ refuseLaunch: "agent_launch_replay_unsupported" });
    const root = await t.send("Seven.", "claude-code", "Seven");
    await until("the failed start", () => t.store.message(root.id)!.launch!.error);
    expect(t.background).toHaveLength(0);
  });

  // Orca ran it in a terminal (no chat runtime here): that Claude runs, but it never names a chat.
  test("Orca opens it in a terminal, not a chat: nothing starts in the background, and the line sends the person to Orca", async () => {
    const t = setup({ terminal: true });
    const root = await t.send("Seven.", "claude-code", "Seven");
    const error = await until("the failed start", () => t.store.message(root.id)!.launch!.error);
    expect(error.text).toBe(ORCA_STARTED_IN_TERMINAL);
    expect(t.background).toHaveLength(0);
    // Try again asks Orca under the same id: the same terminal, never a second agent.
    await t.route(t.store.message(root.id)!.launch!.id, "retry");
    // Until Try again has settled too: a start still running after the test would write into a removed folder.
    await until("Try again settled", () => t.logged.filter((line) => line.includes("did not start")).length === 2);
    expect(launches(t.orca!)).toHaveLength(2);
    expect(new Set(launches(t.orca!).map((c) => flag(c.argv, "--retry-launch"))).size).toBe(1);
    expect(t.store.message(root.id)!.launch!.error?.text).toBe(ORCA_STARTED_IN_TERMINAL);
    expect(t.background).toHaveLength(0);
  });

  for (const agent of ["opencode", "pi"] as const) {
    test(`${agent} with its Inbox tool off (its default) starts in the background as before, and Orca is never asked`, async () => {
      const t = setup();
      const root = await t.send("Eight.", agent, "Eight");
      await until("the background start", () => t.background.length > 0);
      expect(t.background[0]!.agent).toBe(agent);
      expect(t.store.message(root.id)!.launch!.orca).toBeUndefined();
      expect(launches(t.orca!)).toHaveLength(0);
    });
  }

  test("with the background chosen, Orca is never asked, and Settings says Orca is here and open", async () => {
    const t = setup({}, "inbox");
    const root = await t.send("Nine.", "claude-code", "Nine");
    await until("the background start", () => t.background.length > 0);
    expect(launches(t.orca!)).toHaveLength(0);
    expect(t.store.message(root.id)!.launch!.orca).toBeUndefined();
    expect(await t.settings()).toMatchObject({ orca_here: true, orca_agents: ["claude-code", "oh-my-pi", "codex"] });
    // Settings waits at most ORCA_SETTINGS_WAIT_MS for `orca status` (a loaded computer may take longer to answer): the
    // answer is there by a later read, and it says Orca is open.
    expect(await until("Orca's answer", async () => (await t.settings()).orca_open !== undefined && t.settings())).toMatchObject({ orca_here: true, orca_open: true });
    expect(launches(t.orca!)).toHaveLength(0);
  });

  test("Stop of an Orca chat is refused in Orca's words, and nothing reads as stopped", async () => {
    const t = setup();
    const root = await t.send("Ten.", "claude-code", "Ten");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    const stopped = await t.route(t.store.message(root.id)!.launch!.id, "stop");
    expect(stopped).toMatchObject({ ok: false, message: INBOX_RUN_IN_ORCA_STOP });
    expect(t.launch.runOfMessage(root.id)?.state ?? null).not.toBe("stopped");
  });
});

// #3869: "Start a new one" for an Orca chat whose chat is gone ran `claude --bg` outside Orca, where its person never sees it.
/** A Codex thread id, as Codex's MCP calls name the thread the chat's Codex runs as. */
const CODEX_THREAD = "0199c3a2-5b7e-7c1d-9e2f-3a4b5c6d7e8f";

/** The chat's Codex answers in the message's thread as its own Codex thread (its `send_message` with `reply_to`). */
const codexWrites = (t: ReturnType<typeof setup>, root: { id: string }, body: string, session = CODEX_THREAD, host = "codex") =>
  t.store.sendMessage({ project_id: t.project.id, reply_to: root.id, author: { kind: "agent", host, session, name: "Codex" }, body, wakes: true }).message;

describe("Codex in Orca", () => {
  test("Codex starts as an Orca chat with the model and the effort, and its first prompt names the message by its id, never the person's words", async () => {
    const t = setup();
    const root = await t.send("Fix the checkout total.", "codex", "Checkout copy", { model: "gpt-5.5", effort: "high" });
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    const [call] = launches(t.orca!);
    expect(call!.argv).toEqual(expect.arrayContaining(["--agent", "codex", "--surface", "chat", "--json"]));
    expect(flag(call!.argv, "--worktree")).toBe(`path:${t.shop}`);
    expect(flag(call!.argv, "--model")).toBe("gpt-5.5");
    expect(flag(call!.argv, "--effort")).toBe("high");
    const prompt = flag(call!.argv, "--prompt")!;
    // The chat's Codex can find the message and answer in its thread: the id on the first line, the read and the
    // answer each name it, with the tools as Codex lists them (it has no `plannotator_inbox` tool).
    expect(prompt.split("\n")[0]).toContain(`(${root.id})`);
    expect(prompt).toContain(`read_thread (message_id ${root.id})`);
    expect(prompt).toContain(`send_message with reply_to ${root.id}`);
    expect(prompt).not.toContain("plannotator_inbox");
    // Questions go to the Inbox: the launched line says so, and nothing else in the prompt names a chat-question tool.
    expect(prompt).toContain(INBOX_LAUNCHED_LINE);
    expect(prompt.replace(INBOX_LAUNCHED_LINE, "")).not.toMatch(/AskUserQuestion|request_user_input|ask_user/i);
    for (const arg of call!.argv) for (const word of ["Fix the checkout total", "Checkout copy"]) expect(arg).not.toContain(word);
    // The chat is Orca's, nothing started in the background, and the message waits in the Inbox for the chat's Codex.
    const settled = t.store.message(root.id)!;
    expect(settled.to).toMatchObject({ host: "orca", session: FAKE_ORCA_SESSION });
    expect(settled.delivery).toBeUndefined();
    expect(settled.launch!.inner).toMatchObject({ agent: "Codex", model: "gpt-5.5" });
    expect(t.background).toHaveLength(0);
    expect(t.launch.runOfMessage(root.id)?.orca).toMatchObject({ started: true });
  });

  test("a chat's agent that never reached the Inbox: the line names what connects that agent, as from the background", async () => {
    const causeOf = async (agent: "codex" | "claude-code") => {
      const t = setup();
      const root = await t.send("Fix the checkout total.", agent, "Checkout copy");
      await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
      // Its turn ended in Orca (the stand-in's chat reads "done") and the wait is over: the line is due.
      t.clock.now += ORCA_CONNECT_WAIT_MS + 1000;
      t.launch.runOfMessage(root.id);
      const run = await until("the line", () => {
        const line = t.launch.runOfMessage(root.id);
        return line?.state === "failed" ? line : null;
      });
      return run.cause;
    };
    expect(await causeOf("codex")).toBe("Started, but not connected to the Inbox. Is Plannotator's Inbox MCP server on in that folder?");
    expect(await causeOf("claude-code")).toBe("Started, but not connected to the Inbox. Is Plannotator's plugin on in that folder?");
  });

  test("once the chat's Codex answers as its own thread, the message and a reply written meanwhile are that thread's, and the message reads delivered", async () => {
    const t = setup();
    const root = await t.send("Fix the checkout total.", "codex", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    const early = t.store.sendReply(root.id, { words: "Also the tax line.", questions: [], idempotency_key: "early" } as never).reply!;
    // Another agent's words in the thread move nothing.
    codexWrites(t, root, "I can look too.", "5b0c7d1e-2f3a-4b5c-8d9e-0f1a2b3c4d5e", "claude-code");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.store.message(root.id)!.to).toMatchObject({ host: "orca", session: FAKE_ORCA_SESSION });
    codexWrites(t, root, "On it: the total drops the cents.");
    await until("the move", () => t.store.message(root.id)!.to?.host === "codex");
    const moved = t.store.message(root.id)!;
    expect(moved.to).toEqual({ host: "codex", session: CODEX_THREAD });
    expect(moved.delivery).toMatchObject({ state: "delivered", host: "codex", session: CODEX_THREAD });
    expect(t.store.message(early.id)!.to).toEqual({ host: "codex", session: CODEX_THREAD });
    // Still Orca's chat: Orca's id is kept, Stop stays Orca's, and its line reads connected.
    expect(moved.launch!.session_ref).toBe(FAKE_ORCA_SESSION);
    expect(await t.route(moved.launch!.id, "stop")).toMatchObject({ ok: false, message: INBOX_RUN_IN_ORCA_STOP });
    t.clock.now += ORCA_CONNECT_WAIT_MS + 1000;
    expect(t.launch.runOfMessage(root.id)?.state).not.toBe("failed");
    // The thread is Orca's to run, never the background Codex host's: a reply goes the Codex wake's own way.
    expect(await t.launch.deliver("codex", CODEX_THREAD, "Also the tax line.")).toBe("queue");
  });

  test("Orca didn't put the first prompt in: the chat's Codex gets its read line as the mail, still none of the message", async () => {
    const t = setup({ promptOutcome: "not-delivered" });
    const root = await t.send("Fix the checkout total.", "codex", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the mail", () => t.orca!.mail().length > 0);
    // The mail is the same read line the launch asked Orca to put in.
    const asked = flag(launches(t.orca!)[0]!.argv, "--prompt")!;
    expect(asked).toContain(`read_thread (message_id ${root.id})`);
    expect(t.orca!.mail()).toEqual([expect.objectContaining({ to: `orca_session_id:${FAKE_ORCA_SESSION}`, from: "plannotator-inbox", body: asked })]);
    expect(t.store.message(root.id)!.delivery).toBeUndefined();
  });
});

/** An OpenCode session id and a Pi session id, as their Inbox tool calls name the session the chat's agent runs as. */
const OPENCODE_SESSION = "ses_7c1d9e2f3a4b5c6d7e8f0a1b2c";
const PI_SESSION = "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b";

/** The chat's agent answers in the message's thread as its own session (its `plannotator_inbox send_message` with `reply_to`). */
const ownWrites = (t: ReturnType<typeof setup>, root: { id: string }, host: string, session: string, name: string, body: string) =>
  t.store.sendMessage({ project_id: t.project.id, reply_to: root.id, author: { kind: "agent", host, session, name }, body, wakes: true }).message;

describe("OpenCode, Pi and Oh My Pi in Orca", () => {
  const toolOn = { inboxTool: { opencode: true, pi: true } };

  for (const [agent, orcaId] of [
    ["opencode", "opencode"],
    ["pi", "pi"],
  ] as const) {
    test(`${agent} with its Inbox tool on starts as an Orca chat (--agent ${orcaId}), and its first prompt names the message and plannotator_inbox, never the person's words`, async () => {
      const t = setup({}, "orca", toolOn);
      const root = await t.send("Fix the checkout total.", agent, "Checkout copy", { model: "sonnet", effort: "high" });
      expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
      const [call] = launches(t.orca!);
      expect(call!.argv).toEqual(expect.arrayContaining(["--agent", orcaId, "--surface", "chat", "--json"]));
      expect(flag(call!.argv, "--worktree")).toBe(`path:${t.shop}`);
      expect(flag(call!.argv, "--model")).toBe("sonnet");
      expect(flag(call!.argv, "--effort")).toBe("high");
      const prompt = flag(call!.argv, "--prompt")!;
      // Its agent has Plannotator's one tool (`plannotator_inbox <action>`), not Codex's MCP tools on their own.
      expect(prompt.split("\n")[0]).toContain(`(${root.id})`);
      expect(prompt).toContain(`plannotator_inbox read_thread (message_id ${root.id})`);
      expect(prompt).toContain(`plannotator_inbox send_message with reply_to ${root.id}`);
      expect(prompt).toContain(INBOX_LAUNCHED_LINE);
      for (const arg of call!.argv) for (const word of ["Fix the checkout total", "Checkout copy"]) expect(arg).not.toContain(word);
      const settled = t.store.message(root.id)!;
      expect(settled.to).toMatchObject({ host: "orca", session: FAKE_ORCA_SESSION });
      expect(settled.delivery).toBeUndefined();
      expect(t.background).toHaveLength(0);
    });
  }

  test("OpenCode starts as Orca's `opencode2` when that alias is on the PATH, as the Inbox's own OpenCode host picks it", async () => {
    const t = setup({}, "orca", toolOn);
    // The stand-in's folder is first on PATH: an `opencode2` there is found as the person's would be.
    writeFileSync(join(t.orca!.binDir, "opencode2"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const root = await t.send("Fix the checkout total.", "opencode", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    expect(flag(launches(t.orca!)[0]!.argv, "--agent")).toBe("opencode2");
  });

  test("Try again asks Orca for the OpenCode it first asked for, even once `opencode2` is on the PATH (Orca's replay refuses a changed request)", async () => {
    const t = setup({ loseReply: 1, loseAs: "unknown" }, "orca", toolOn);
    const root = await t.send("Fix the checkout total.", "opencode", "Checkout copy");
    await until("the failed start", () => t.store.message(root.id)!.launch!.error);
    writeFileSync(join(t.orca!.binDir, "opencode2"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await t.route(t.store.message(root.id)!.launch!.id, "retry");
    expect(await until("the chat", () => t.store.message(root.id)!.launch!.session_ref)).toBe(FAKE_ORCA_SESSION);
    expect(launches(t.orca!).map((c) => flag(c.argv, "--agent"))).toEqual(["opencode", "opencode"]);
    expect(t.background).toHaveLength(0);
  });

  test("once the chat's Pi answers as its own session, the message and a reply written meanwhile are that session's, delivered", async () => {
    const t = setup({}, "orca", toolOn);
    const root = await t.send("Fix the checkout total.", "pi", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    const early = t.store.sendReply(root.id, { words: "Also the tax line.", questions: [], idempotency_key: "early" } as never).reply!;
    // Another agent's words in the thread move nothing.
    ownWrites(t, root, "opencode", OPENCODE_SESSION, "OpenCode", "I can look too.");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.store.message(root.id)!.to).toMatchObject({ host: "orca", session: FAKE_ORCA_SESSION });
    ownWrites(t, root, "pi", PI_SESSION, "Pi", "On it: the total drops the cents.");
    await until("the move", () => t.store.message(root.id)!.to?.host === "pi");
    const moved = t.store.message(root.id)!;
    expect(moved.to).toEqual({ host: "pi", session: PI_SESSION });
    expect(moved.delivery).toMatchObject({ state: "delivered", host: "pi", session: PI_SESSION });
    expect(t.store.message(early.id)!.to).toEqual({ host: "pi", session: PI_SESSION });
    // Still Orca's chat: Orca's id is kept, Stop stays Orca's, and the line reads connected after the wait.
    expect(moved.launch!.session_ref).toBe(FAKE_ORCA_SESSION);
    expect(await t.route(moved.launch!.id, "stop")).toMatchObject({ ok: false, message: INBOX_RUN_IN_ORCA_STOP });
    t.clock.now += ORCA_CONNECT_WAIT_MS + 1000;
    expect(t.launch.runOfMessage(root.id)?.state).not.toBe("failed");
    expect(t.background).toHaveLength(0);
  });

  test("Oh My Pi starts in Orca by default (its Inbox tool is on there), and its chat, which writes as `pi`, is linked", async () => {
    const t = setup({}, "orca", { omp: true });
    expect((await t.settings()).orca_agents).toEqual(expect.arrayContaining(["oh-my-pi"]));
    const root = await t.send("Fix the checkout total.", "oh-my-pi", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    const call = launches(t.orca!)[0]!;
    expect(flag(call.argv, "--agent")).toBe("omp");
    expect(flag(call.argv, "--prompt")).toContain(`plannotator_inbox read_thread (message_id ${root.id})`);
    // The Pi extension writes in Oh My Pi as host `pi` (its host's `sessionHost`).
    ownWrites(t, root, "pi", PI_SESSION, "Oh My Pi", "On it.");
    await until("the move", () => t.store.message(root.id)!.to?.host === "pi");
    expect(t.store.message(root.id)!.to).toEqual({ host: "pi", session: PI_SESSION });
    expect(t.background).toHaveLength(0);
  });

  test("Oh My Pi with Pi's Inbox tool turned off (the key it shares) starts in the background, and Orca is never asked", async () => {
    const t = setup({}, "orca", { omp: true, inboxTool: { pi: false } });
    const root = await t.send("Eight.", "oh-my-pi", "Eight");
    await until("the background start", () => t.background.length > 0);
    expect(t.background[0]!.agent).toBe("oh-my-pi");
    expect(t.store.message(root.id)!.launch!.orca).toBeUndefined();
    expect(launches(t.orca!)).toHaveLength(0);
    expect((await t.settings()).orca_agents).not.toContain("oh-my-pi");
  });

  test("Settings lists OpenCode and Pi as Orca's only while their Inbox tool is on", async () => {
    expect((await setup().settings()).orca_agents).toEqual(["claude-code", "oh-my-pi", "codex"]);
    expect((await setup({}, "orca", toolOn).settings()).orca_agents).toEqual(["claude-code", "pi", "oh-my-pi", "codex", "opencode"]);
  });

  test("Orca didn't put the first prompt in: the chat's Pi gets its read line as the mail, still none of the message", async () => {
    const t = setup({ promptOutcome: "not-delivered" }, "orca", toolOn);
    const root = await t.send("Fix the checkout total.", "pi", "Checkout copy");
    await until("the chat", () => t.store.message(root.id)!.launch!.session_ref);
    await until("the mail", () => t.orca!.mail().length > 0);
    const asked = flag(launches(t.orca!)[0]!.argv, "--prompt")!;
    expect(asked).toContain(`plannotator_inbox read_thread (message_id ${root.id})`);
    expect(t.orca!.mail()).toEqual([expect.objectContaining({ to: `orca_session_id:${FAKE_ORCA_SESSION}`, from: "plannotator-inbox", body: asked })]);
    expect(t.store.message(root.id)!.delivery).toBeUndefined();
  });
});

describe("a reply that starts a new session in place of an Orca chat's", () => {
  const ASKER = "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
  /** The reply box's "New Claude Code session" for a Claude Code session that asked; `orcaChat`: the chat it was. */
  async function replyInPlace(t: ReturnType<typeof setup>, orcaChat: string | null) {
    const author = { kind: "agent" as const, host: "claude-code", session: ASKER, name: "Claude Code" };
    const asked = t.store.sendMessage({ project_id: t.project.id, author, body: "Ship the worker today?", wakes: true }).message;
    const replies = createInboxReplyLaunch({ store: t.store, launch: t.launch, live: { askerLive: () => false }, resolveProject: async () => t.project, orcaChatOf: (session) => (session === ASKER ? orcaChat : null) });
    const body = { to: { launch: { agent: "claude-code", project_id: t.project.id } }, words: "Carry on with the freeze.", idempotency_key: "r1" };
    const prepared = await replies.prepare(asked.id, body, null);
    const result = t.store.sendReply(asked.id, { words: body.words, to: prepared!.to, launch: prepared!.launch, took_over: true, questions: [], idempotency_key: "r1" } as never);
    replies.settle(prepared, { message: result.reply!, replayed: result.replayed });
    return result.reply!;
  }

  test("starts Claude Code as a new Orca chat, though new agents start in the background", async () => {
    const t = setup({}, "inbox");
    const reply = await replyInPlace(t, "3540ecf3-0000-4000-8000-00000000dead");
    await until("the chat", () => t.store.message(reply.id)!.launch!.session_ref);
    expect(launches(t.orca!)).toHaveLength(1);
    expect(t.background).toHaveLength(0);
  });

  test("Orca closed: it starts in the background, and the line says why", async () => {
    const t = setup({ running: false }, "inbox");
    const reply = await replyInPlace(t, "3540ecf3-0000-4000-8000-00000000dead");
    await until("the background start", () => t.background.length > 0 && t.store.message(reply.id)!.launch!.orca?.unavailable);
  });

  test("a session that was no Orca chat starts in the background, as before, and Orca is never asked", async () => {
    const t = setup({}, "inbox");
    await replyInPlace(t, null);
    await until("the background start", () => t.background.length > 0);
    expect(t.orca!.calls()).toHaveLength(0);
  });
});

describe("the orca command", () => {
  test("an Inbox started inside an Orca chat never hands Orca's CLI that chat's identity", () => {
    const e = createAgentEnvironmentFor({ platform: "darwin", homeDir: "/tmp/h", env: { HOME: "/tmp/h", PATH: "/usr/bin", ORCA_AGENT_SESSION_ID: "chat-1", ORCA_TERMINAL_HANDLE: "term_1", ORCA_STRUCTURED_SESSION: "1", ORCA_USER_DATA_PATH: "/tmp/h/orca" } });
    expect(orcaChildEnv(e)).toEqual({ HOME: "/tmp/h", PATH: "/usr/bin", ORCA_USER_DATA_PATH: "/tmp/h/orca" });
  });

  // The prep report: Orca installed as an app whose shell command was never set up was not offered at all.
  test("on a Mac with Orca's app but no `orca` on PATH, the app's own command is found; one on PATH comes first", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-app-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const home = join(root, "home");
    const app = makeFakeOrca(join(home, "Applications", "Orca.app", "Contents", "Resources"), { running: true, repos: [] }, "orca", "bin");
    const env = (path: string) => createAgentEnvironmentFor({ platform: "darwin", homeDir: home, env: { HOME: home, PATH: path, PLANNOTATOR_TEST_SANDBOX: "1" } });
    expect(orcaFor(env("/usr/bin:/bin"), "darwin")).toBe(app.bin);
    const onPath = makeFakeOrca(join(root, "shell"), { running: true, repos: [] }, "orca");
    expect(orcaFor(env(`${onPath.binDir}:/usr/bin:/bin`), "darwin")).toBe(onPath.bin);
    // Only a Mac's app: Linux never looks there.
    expect(orcaFor(env("/usr/bin:/bin"), "linux")).toBeNull();
  });

  test("a sandboxed Inbox never looks in the real /Applications, nor takes an app outside its scratch home", () => {
    const e = createAgentEnvironmentFor({ platform: "darwin", homeDir: "/tmp/h", env: { HOME: "/tmp/h", PATH: "", PLANNOTATOR_TEST_SANDBOX: "1" } });
    expect(orcaAppCommands(e)).toEqual(["/tmp/h/Applications/Orca.app/Contents/Resources/bin/orca"]);
    // Even unmarked in its own env, the test run's mark keeps /Applications out.
    expect(orcaAppCommands({ homeDir: "/tmp/h", env: {} })).toEqual(["/tmp/h/Applications/Orca.app/Contents/Resources/bin/orca"]);
  });

  test("a version is too old below 1.4.265 and not from it on; anything else says nothing", () => {
    expect(orcaVersionTooOld("1.4.259")).toBe(true);
    expect(orcaVersionTooOld("1.3.999")).toBe(true);
    expect(orcaVersionTooOld("1.4.265")).toBe(false);
    expect(orcaVersionTooOld("v1.4.282-beta.1")).toBe(false);
    expect(orcaVersionTooOld("2.0.0")).toBe(false);
    expect(orcaVersionTooOld("dev")).toBeNull();
    expect(orcaVersionTooOld(undefined)).toBeNull();
  });

  // Real Orca 1.4.282 reports `result.runtime.appVersion`: a refusal of some other flag must not read it as old.
  test("the version `orca status` reports stands over a refusal; without one, a refusal says old and an answer clears it", () => {
    const command = `/no/such/orca-${Math.random()}`;
    noteOrcaOld(command, true);
    expect(orcaKnownOld(command)).toBe(true);
    noteOrcaOld(command, false);
    expect(orcaKnownOld(command)).toBe(false);
    noteOrcaVersion(command, false);
    noteOrcaOld(command, true);
    expect(orcaKnownOld(command)).toBe(false);
    noteOrcaVersion(command, true);
    noteOrcaOld(command, false);
    expect(orcaKnownOld(command)).toBe(true);
  });

  test("on Linux only `orca-ide` is Orca's: a bare `orca` there is GNOME's screen reader", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-linux-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const bare = makeFakeOrca(root, { running: true, repos: [] }, "orca");
    const env = (path: string) => createAgentEnvironmentFor({ platform: "linux", homeDir: root, env: { HOME: root, PATH: path } });
    expect(orcaFor(env(bare.binDir), "linux")).toBeNull();
    const ide = makeFakeOrca(join(root, "ide"), { running: true, repos: [] }, "orca-ide");
    expect(orcaFor(env(ide.binDir), "linux")).toBe(ide.bin);
    expect(orcaFor(env(ide.binDir), "win32")).toBeNull();
  });
});

test("Orca open but too busy to answer in its first seconds is asked again on Windows, not read as closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-busy-"));
  const orca = join(dir, "orca.exe");
  writeFileSync(orca, "");
  const busy = JSON.stringify({ id: "local", ok: false, error: { code: "runtime_timeout", message: "Timed out waiting for the Orca runtime to respond." } });
  const ready = JSON.stringify({ id: "local-status", ok: true, result: { runtime: { reachable: true, appVersion: "1.4.319" } } });
  const answers = [busy, busy, ready];
  const environment = async () => ({ ...createAgentEnvironmentFor({ platform: "win32", homeDir: dir, env: { HOME: dir, PATH: dir } }), which: () => orca, run: async () => ({ exitCode: 0, timedOut: false, stdout: answers.shift() ?? ready, stderr: "" }) });
  const host = createOrcaLaunchHost({ platform: "win32", environment } as unknown as Parameters<typeof createOrcaLaunchHost>[0]);
  try {
    expect(await host.here(5_000)).toMatchObject({ installed: true, open: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

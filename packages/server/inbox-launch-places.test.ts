/**
 * New message's "Starts in", step 2 (approval "starts-in-places"): each runtime's own places, listed only when the
 * person opens that list, and a message's pick of one carried on `to.launch.place`, checked on the computer that
 * starts it before anything is written. No pick is step 1 exactly.
 *
 * The launch engine with Orca (tests/helpers/fake-orca.ts), T3 Code (tests/helpers/t3-launch.ts) and Rex standing in,
 * and the Inbox's Rex code against a fake Rex server (tests/helpers/fake-rex.ts), in a scratch home and data folder.
 * No Inbox server, no runtime and no agent run; git runs on a scratch repository only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchAgent, InboxStartPlaces } from "@plannotator/core/inbox-types";
import { makeFakeOrca } from "../../tests/helpers/fake-orca";
import { startFakeRex } from "../../tests/helpers/fake-rex";
import { t3LaunchSetup, until } from "../../tests/helpers/t3-launch";
import { doorRouteOf } from "./inbox-devices";
import { orcaRepoIdOf } from "./inbox-launch-orca";
import { createStartPlaces } from "./inbox-launch-places";
import { INBOX_REX_NOT_HERE_AGAIN, INBOX_REX_REFUSED_AGAIN, INBOX_REX_SHARED_AGAIN } from "@plannotator/core/inbox-run-line";
import { createInboxRex, type InboxRexListedSession, type InboxRexOpened, type InboxRexOpenRequest } from "./inbox-rex";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

const SESSION_INBOX = "session:11111111-1111-4111-8111-111111111111";
const SESSION_LEDGER = "session:22222222-2222-4222-8222-222222222222";

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", "-c", "user.name=Charlie Dunn", "-c", "user.email=charlie@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
}

/** The engine with nothing in Settings, Orca, T3 Code and Rex standing in, and the project's folder a git repository. */
function setup(options: { orcaRunning?: boolean; rexSessions?: InboxRexListedSession[] | null; worktreeDelayMs?: number; rexOpen?: (request: InboxRexOpenRequest) => Promise<InboxRexOpened> } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-starts-in-places-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const orca = makeFakeOrca(root, { running: options.orcaRunning ?? true, repos: [] });
  const rexAsked: string[] = [];
  const t = t3LaunchSetup(cleanup, {
    startIn: "inbox",
    rex: true,
    rexCommands: true,
    rexKnown: true,
    pathFirst: orca.binDir,
    placesWaitMs: 3_000,
    rexSessions: (key) => (rexAsked.push(key), options.rexSessions === undefined ? [] : options.rexSessions),
    ...(options.rexOpen ? { rexOpen: options.rexOpen } : {}),
  });
  // The project in Orca, with its own workspace and one more.
  const fix = join(root, "shop-fix-deploy");
  mkdirSync(fix);
  orca.set({
    repos: [{ id: "repo-1", displayName: "shop", path: t.shop }],
    worktrees: { "repo-1": [{ id: "wt-shop", path: t.shop, branch: "main", displayName: "shop" }, { id: "wt-fix", path: fix, branch: "fix-deploy", displayName: "fix-deploy" }] },
    ...(options.worktreeDelayMs ? { worktreeDelayMs: options.worktreeDelayMs } : {}),
  });
  // The folder's branches: main, then fix-deploy (the newest).
  git(t.shop, "init", "-q");
  git(t.shop, "commit", "-q", "--allow-empty", "-m", "one");
  git(t.shop, "branch", "release/2.4");
  git(t.shop, "checkout", "-q", "-b", "fix-deploy");
  git(t.shop, "commit", "-q", "--allow-empty", "-m", "two");
  /** The window's read of a runtime's list (`headers`: as this computer's window sends it, unless given). */
  const list = async (startIn: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => {
    const at = "/api/inbox/launch/places";
    const response = (await t.launch.route(new Request(`http://127.0.0.1:4000${at}?start_in=${startIn}&project=${t.project.id}`, { headers: { host: "127.0.0.1:4000", ...headers } }), at, "local"))!;
    return { status: response.status, body: (await response.json()) as InboxStartPlaces & { code?: string } };
  };
  const target = (agent: InboxLaunchAgent, launch: Record<string, unknown>) => t.launch.target({ launch: { agent, project_id: t.project.id, ...launch } })!;
  const prepare = (agent: InboxLaunchAgent, launch: Record<string, unknown>, body: string) => t.launch.prepare(target(agent, launch), { name: "Harbor notes", body, resolveProject: async () => t.project });
  const send = async (agent: InboxLaunchAgent, launch: Record<string, unknown>, body: string) => {
    const prepared = await prepare(agent, launch, body);
    const message = t.store.startPersonThread({ project_id: t.project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body.slice(0, 40), launch: prepared.launch }).message;
    t.launch.begin(message);
    return message;
  };
  const orcaCalls = (verb: string) => orca.calls().filter((c) => `${c.argv[0]} ${c.argv[1]}` === verb);
  /** The start's failure, once it settled (`after`: a failure at another time than this one, for Try again). */
  const failed = (id: string, after?: string) => until("the start's end", () => {
    const error = t.store.message(id)!.launch!.error;
    return error && error.at !== after ? error : null;
  });
  /** Try again on the run line, then its failure. */
  const tryAgain = async (id: string) => {
    const before = t.store.message(id)!.launch!.error!.at;
    // A new failure carries a later time: the clock moves on first.
    t.clock.now += 1_000;
    expect((await t.route(t.store.message(id)!.launch!.id, "retry")).ok).toBe(true);
    return failed(id, before);
  };
  return { ...t, orca, rexAsked, list, target, prepare, send, orcaCalls, failed, tryAgain };
}

describe("Starts in: a runtime's places", () => {
  test("nothing is asked of a runtime until its list is opened: not by New message's block, nor by a Send with no pick", async () => {
    const t = setup();
    const block = (await t.launch.composeBlock())!;
    expect(block.start_in?.lists).toBe(true);
    const plain = (await t.prepare("claude-code", { start_in: "orca" }, "One.")).launch;
    // No pick: step 1 exactly, the folder's own workspace.
    expect(plain.orca).toEqual({});
    expect((await t.prepare("pi", { start_in: "rex" }, "Two.")).launch.rex).toEqual({});
    expect((await t.prepare("codex", { start_in: "t3" }, "Three.")).launch.t3).toEqual({});
    expect(t.orcaCalls("worktree list")).toHaveLength(0);
    expect(t.rexAsked).toHaveLength(0);
  });

  test("Orca: the project's workspaces besides its own; a pick starts the chat in that workspace by its id", async () => {
    const t = setup();
    const listed = await t.list("orca");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ start_in: "orca", places: [{ place: { orca_workspace: "wt-fix" }, name: "fix-deploy" }] });
    expect(t.orcaCalls("worktree list")[0]!.argv).toEqual(["worktree", "list", "--repo", "id:repo-1", "--json"]);
    const sent = await t.send("claude-code", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Tidy the harbor deploy notes.");
    expect(t.store.message(sent.id)!.launch!.orca).toEqual({ workspace: "wt-fix" });
    await until("the Orca chat", () => t.store.message(sent.id)!.launch!.session_ref);
    const launched = t.orcaCalls("agent launch");
    expect(launched).toHaveLength(1);
    expect(launched[0]!.argv[launched[0]!.argv.indexOf("--worktree") + 1]).toBe("id:wt-fix");
    expect(t.background).toHaveLength(0);
  });

  test("Orca closed, or slower than the wait: the list says it couldn't be read, and the default still starts", async () => {
    const closed = setup({ orcaRunning: false });
    expect((await closed.list("orca")).body).toEqual({ start_in: "orca", places: [], unavailable: true });
    const slow = setup({ worktreeDelayMs: 9_000 });
    const began = Date.now();
    expect((await slow.list("orca")).body.unavailable).toBe(true);
    expect(Date.now() - began).toBeLessThan(6_000);
    expect((await slow.prepare("claude-code", { start_in: "orca" }, "Four.")).launch.orca).toEqual({});
  }, 15_000);

  test("Rex: the Inbox's session for the project first, then the person's own, each said whose; a pick opens a tab there", async () => {
    const t = setup({
      rexSessions: [
        { id: SESSION_LEDGER, label: "ledger-ops", inbox: false, project: false },
        { id: SESSION_INBOX, label: "shop", inbox: true, project: true },
      ],
    });
    const listed = await t.list("rex");
    expect(listed.body.places).toEqual([
      { place: { rex_session: SESSION_INBOX }, name: "shop", whose: "inbox", default: true },
      { place: { rex_session: SESSION_LEDGER }, name: "ledger-ops", whose: "yours" },
    ]);
    expect(t.rexAsked).toEqual([t.project.id]);
    const sent = await t.send("claude-code", { start_in: "rex", place: { rex_session: SESSION_LEDGER } }, "Keep the Thursday window.");
    expect(t.store.message(sent.id)!.launch!.rex).toEqual({ place: SESSION_LEDGER });
    await until("the Rex tab", () => t.rexOpens.length > 0);
    expect(t.rexOpens[0]).toMatchObject({ place: SESSION_LEDGER });
  });

  test("Rex: a new session needs no list; Rex not answering is said, and its default still starts", async () => {
    const t = setup({ rexSessions: null });
    expect((await t.list("rex")).body).toEqual({ start_in: "rex", places: [], unavailable: true });
    const sent = await t.send("claude-code", { start_in: "rex", place: { rex_new_session: true } }, "Keep the rollback steps.");
    expect(t.store.message(sent.id)!.launch!.rex).toEqual({ place: "new" });
    await until("the Rex tab", () => t.rexOpens.length > 0);
    expect(t.rexOpens[0]).toMatchObject({ place: "new" });
  });

  test("T3 Code: the folder's branches, newest first, read with T3 not asked; a pick starts a new worktree from that branch", async () => {
    const t = setup();
    const before = t.t3!.calls().length;
    const listed = await t.list("t3");
    expect(listed.body.places.map((p) => p.name)).toEqual(["fix-deploy", expect.any(String), expect.any(String)]);
    expect(listed.body.places.map((p) => p.name).sort()).toEqual(["fix-deploy", "main", "release/2.4"]);
    expect(listed.body.places[0]!.place).toEqual({ t3_worktree: { base: "fix-deploy" } });
    expect(t.t3!.calls().length).toBe(before);
    const sent = await t.send("codex", { start_in: "t3", model: "gpt-5.5", place: { t3_worktree: { base: "release/2.4" } } }, "Draft the 2.4 notes.");
    expect(t.store.message(sent.id)!.launch!.t3).toEqual({ worktree: "release/2.4" });
    await until("the T3 thread", () => t.starts().length > 0);
    expect(t.starts()[0]).toContain("--worktree=release/2.4");
    await until("the thread taken", () => t.store.message(sent.id)!.launch!.session_ref);
  }, 20_000);

  test("a pick is refused before anything is written: the wrong runtime, no runtime, a place not listed now, a bad form", async () => {
    const t = setup();
    expect(() => t.target("claude-code", { place: { orca_workspace: "wt-fix" } })).toThrow(expect.objectContaining({ code: "validation_error", details: { field: "to.launch.place" } }));
    expect(() => t.target("claude-code", { start_in: "rex", place: { orca_workspace: "wt-fix" } })).toThrow(expect.objectContaining({ code: "validation_error" }));
    expect(() => t.target("claude-code", { start_in: "inbox", place: { rex_new_session: true } })).toThrow(expect.objectContaining({ code: "validation_error" }));
    expect(() => t.target("claude-code", { start_in: "t3", place: { t3_worktree: { base: "--upload-pack=x" } } })).toThrow(expect.objectContaining({ code: "validation_error" }));
    expect(() => t.target("claude-code", { start_in: "rex", place: { rex_session: "harbor" } })).toThrow(expect.objectContaining({ code: "validation_error" }));
    await expect(t.prepare("claude-code", { start_in: "orca", place: { orca_workspace: "wt-gone" } }, "Five.")).rejects.toMatchObject({ code: "place_unavailable", message: "That workspace isn't in Orca now. Nothing was sent." });
    await expect(t.prepare("claude-code", { start_in: "rex", place: { rex_session: SESSION_LEDGER } }, "Six.")).rejects.toMatchObject({ code: "place_unavailable", message: "That session isn't in Rex now. Nothing was sent." });
    await expect(t.prepare("codex", { start_in: "t3", place: { t3_worktree: { base: "no-such-branch" } } }, "Seven.")).rejects.toMatchObject({ code: "place_unavailable", message: "There's no branch no-such-branch in shop now. Nothing was sent." });
    // Step 1's agent × runtime check still comes first (OpenCode with its Inbox tool off, its default: not Orca's).
    await expect(t.prepare("opencode", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Eight.")).rejects.toMatchObject({ code: "agent_unavailable" });
    expect(t.store.listRows()).toHaveLength(0);
    expect(t.orcaCalls("agent launch")).toHaveLength(0);
    expect(t.background).toHaveLength(0);
  });

  test("a pick gone by Send is refused, whatever the window listed: Orca and Rex asked again, T3's branch looked up", async () => {
    const sessions: InboxRexListedSession[] = [{ id: SESSION_LEDGER, label: "ledger-ops", inbox: false, project: false }];
    const t = setup({ rexSessions: sessions });
    expect((await t.list("orca")).body.places).toHaveLength(1);
    expect((await t.list("rex")).body.places).toHaveLength(1);
    expect((await t.list("t3")).body.places.map((p) => p.name)).toContain("release/2.4");
    // Each place goes away after the window listed it.
    t.orca.set({ worktrees: { "repo-1": [{ id: "wt-shop", path: t.shop, branch: "main", displayName: "shop" }] } });
    sessions.splice(0);
    git(t.shop, "branch", "-D", "release/2.4");
    const listsBefore = t.orcaCalls("worktree list").length;
    await expect(t.prepare("claude-code", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Nine.")).rejects.toMatchObject({ code: "place_unavailable", message: "That workspace isn't in Orca now. Nothing was sent." });
    expect(t.orcaCalls("worktree list").length).toBe(listsBefore + 1);
    await expect(t.prepare("claude-code", { start_in: "rex", place: { rex_session: SESSION_LEDGER } }, "Ten.")).rejects.toMatchObject({ code: "place_unavailable", message: "That session isn't in Rex now. Nothing was sent." });
    await expect(t.prepare("codex", { start_in: "t3", model: "gpt-5.5", place: { t3_worktree: { base: "release/2.4" } } }, "Eleven.")).rejects.toMatchObject({ code: "place_unavailable", message: "There's no branch release/2.4 in shop now. Nothing was sent." });
    expect(t.store.listRows()).toHaveLength(0);
    expect(t.orcaCalls("agent launch")).toHaveLength(0);
    expect(t.rexOpens).toHaveLength(0);
    expect(t.starts()).toHaveLength(0);
    expect(t.background).toHaveLength(0);
  }, 20_000);

  test("T3: a branch deleted between the check and the start is said as T3 not starting, never as the model refused", async () => {
    const t = setup();
    // The stand-in refuses a base named no-such-branch in T3's words; here it exists at the Send's check only.
    git(t.shop, "branch", "no-such-branch");
    const prepared = await t.prepare("codex", { start_in: "t3", model: "gpt-5.5", place: { t3_worktree: { base: "no-such-branch" } } }, "Twelve.");
    git(t.shop, "branch", "-D", "no-such-branch");
    const message = t.store.startPersonThread({ project_id: t.project.id, body: "Twelve.", to: prepared.to, idempotency_key: "send-twelve", thread_name: "Twelve.", launch: prepared.launch }).message;
    t.launch.begin(message);
    await until("the start's end", () => t.store.message(message.id)!.launch!.error);
    expect(t.store.message(message.id)!.launch!.error).toMatchObject({ code: "failed", text: "T3 Code didn't start the thread." });
    // One start: no second on another model, nothing said refused of the model, nothing started in the background.
    expect(t.starts()).toHaveLength(1);
    expect(t.store.message(message.id)!.launch!.t3 ?? {}).not.toHaveProperty("declined");
    expect(t.background).toHaveLength(0);
  }, 20_000);

  test("Orca: a workspace closed between the check and the start: the start fails, and nothing starts in the background instead", async () => {
    const t = setup();
    const prepared = await t.prepare("claude-code", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Thirteen.");
    t.orca.set({ worktrees: { "repo-1": [{ id: "wt-shop", path: t.shop, branch: "main", displayName: "shop" }] } });
    const message = t.store.startPersonThread({ project_id: t.project.id, body: "Thirteen.", to: prepared.to, idempotency_key: "send-thirteen", thread_name: "Thirteen.", launch: prepared.launch }).message;
    t.launch.begin(message);
    await until("the start's end", () => t.store.message(message.id)!.launch!.error);
    expect(t.orcaCalls("agent launch")).toHaveLength(1);
    expect(t.background).toHaveLength(0);
  }, 20_000);

  test("T3 Code or Orca closed at the start of a pick: the start fails, and Try again goes to the same place or fails the same way, never the background", async () => {
    const t = setup();
    const t3Prepared = await t.prepare("codex", { start_in: "t3", model: "gpt-5.5", place: { t3_worktree: { base: "release/2.4" } } }, "Fourteen.");
    const orcaPrepared = await t.prepare("claude-code", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Fifteen.");
    t.t3!.setState("down");
    t.orca.set({ running: false });
    const begin = (prepared: typeof t3Prepared, body: string) => {
      const message = t.store.startPersonThread({ project_id: t.project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body, launch: prepared.launch }).message;
      t.launch.begin(message);
      return message;
    };
    const inT3 = begin(t3Prepared, "Fourteen.");
    const inOrca = begin(orcaPrepared, "Fifteen.");
    // The app's own cause, and no note of a start in the background: nothing started there.
    expect(await t.failed(inT3.id)).toMatchObject({ code: "failed", text: "T3 Code isn't open on this computer." });
    expect(await t.failed(inOrca.id)).toMatchObject({ code: "failed", text: "Orca isn't open on this computer." });
    expect(t.store.message(inT3.id)!.launch!.t3).toEqual({ worktree: "release/2.4" });
    expect(t.store.message(inOrca.id)!.launch!.orca).toEqual({ workspace: "wt-fix" });
    // Try again, still closed: the same place is asked again, and it fails the same way.
    expect(await t.tryAgain(inT3.id)).toMatchObject({ text: "T3 Code isn't open on this computer." });
    expect(await t.tryAgain(inOrca.id)).toMatchObject({ text: "Orca isn't open on this computer." });
    expect(t.store.message(inT3.id)!.launch!.t3).toEqual({ worktree: "release/2.4" });
    expect(t.store.message(inOrca.id)!.launch!.orca).toEqual({ workspace: "wt-fix" });
    expect(t.background).toHaveLength(0);
    // Open again: Try again starts it in the picked place.
    t.t3!.setState("up");
    t.orca.set({ running: true });
    expect((await t.route(inOrca.launch!.id, "retry")).ok).toBe(true);
    await until("the Orca chat", () => t.store.message(inOrca.id)!.launch!.session_ref);
    const launched = t.orcaCalls("agent launch");
    expect(launched[launched.length - 1]!.argv[launched[launched.length - 1]!.argv.indexOf("--worktree") + 1]).toBe("id:wt-fix");
    expect((await t.route(inT3.launch!.id, "retry")).ok).toBe(true);
    await until("the T3 thread", () => t.starts().length > 0);
    expect(t.starts()[0]).toContain("--worktree=release/2.4");
    await until("the thread taken", () => t.store.message(inT3.id)!.launch!.session_ref);
    expect(t.background).toHaveLength(0);
  }, 30_000);

  test("Rex another account's at the start of a Rex pick: the start fails in a reply restart's words, never the background", async () => {
    const t = setup({ rexSessions: [{ id: SESSION_LEDGER, label: "ledger-ops", inbox: false, project: false }], rexOpen: async () => ({ opened: false, sent: false, shared: true }) });
    const sent = await t.send("claude-code", { start_in: "rex", place: { rex_session: SESSION_LEDGER } }, "Sixteen.");
    expect(await t.failed(sent.id)).toMatchObject({ code: "failed", text: INBOX_REX_SHARED_AGAIN });
    expect(t.store.message(sent.id)!.launch!.rex).toEqual({ place: SESSION_LEDGER });
    expect(await t.tryAgain(sent.id)).toMatchObject({ text: INBOX_REX_SHARED_AGAIN });
    expect(t.rexOpens).toHaveLength(2);
    expect(t.rexOpens.every((r) => (r as InboxRexOpenRequest).place === SESSION_LEDGER)).toBe(true);
    expect(t.background).toHaveLength(0);
  }, 20_000);

  test("a runtime that couldn't list by Send is refused as unread (the window keeps the pick), not as gone", async () => {
    const t = setup({ rexSessions: null, orcaRunning: false });
    await expect(t.prepare("claude-code", { start_in: "rex", place: { rex_session: SESSION_LEDGER } }, "Seventeen.")).rejects.toMatchObject({ code: "place_unread", message: "Rex didn't list its sessions. Nothing was sent." });
    await expect(t.prepare("claude-code", { start_in: "orca", place: { orca_workspace: "wt-fix" } }, "Eighteen.")).rejects.toMatchObject({ code: "place_unread", message: "Orca didn't list its workspaces. Nothing was sent." });
    expect(t.store.listRows()).toHaveLength(0);
  });

  test("Orca's other project paths outside home are compared as written, never resolved, on the list's and the check's path", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-orca-paths-")));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const shop = join(root, "shop");
    mkdirSync(shop);
    const link = join(root, "shop-link");
    symlinkSync(shop, link);
    const repos = { repos: [{ id: "repo-1", path: link }] };
    // Main's start resolves it, as before.
    expect(orcaRepoIdOf(repos, shop)).toBe("repo-1");
    // Not to be resolved here (outside home): only the same path as written matches.
    expect(orcaRepoIdOf(repos, shop, () => false)).toBeNull();
    expect(orcaRepoIdOf({ repos: [{ id: "repo-1", path: shop }] }, shop, () => false)).toBe("repo-1");
  });

  test("the list is the person's window's only, and a linked machine's window reads it through the forward's door", async () => {
    const t = setup();
    const bare = await t.list("orca", {});
    expect([bare.status, bare.body.code]).toEqual([403, "window_only"]);
    expect(t.orcaCalls("worktree list")).toHaveLength(0);
    expect((await t.list("herdr")).status).toBe(422);
    // The device door takes it from a linked machine only (a phone reads it as the owner, through the tailnet).
    expect(doorRouteOf("GET", "launch/places", true)?.windowPath).toBe("/api/inbox/launch/places");
    expect(doorRouteOf("GET", "launch/places", false)).toBeNull();
  });
});

describe("Starts in: Rex sessions, against a Rex server", () => {
  test("lists every session, the person's own too, and opens a tab in the one picked, or a new session that is never kept", async () => {
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-rex-places-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const rex = createInboxRex({ socketPath: fake.socketPath, readTimeoutMs: 1_000, openTimeoutMs: 2_000, sessionsFile: join(dir, "rex-sessions.json") });
    cleanup.push(() => rex.close());
    const theirs = fake.addSession("ledger-ops", "zsh");
    // The Inbox's own session for the project, made by a start with no pick.
    const own = await rex.open({ project: "harbor", projectKey: "prj-harbor", tab: "Claude Code", command: "true" });
    expect(own.opened).toBe(true);
    const listed = (await rex.sessions("prj-harbor"))!;
    expect(listed).toEqual(expect.arrayContaining([
      { id: theirs.session, label: "ledger-ops", inbox: false, project: false },
      { id: (own as { session: string }).session, label: "harbor", inbox: true, project: true },
    ]));
    // Listing joins no session: no attach, no tab, no focus.
    expect(fake.calls.filter((c) => c.method === "session.attach" && c.payload.session_id === theirs.session)).toHaveLength(0);
    const before = fake.sessions.find((s) => s.session_id === theirs.session)!.windows.length;
    const tab = await rex.open({ project: "harbor", projectKey: "prj-harbor", tab: "Claude Code", command: "true", place: theirs.session });
    expect(tab).toMatchObject({ opened: true, session: theirs.session, line: "Rex · ledger-ops / Claude Code" });
    expect(fake.sessions.find((s) => s.session_id === theirs.session)!.windows.length).toBe(before + 1);
    expect(fake.calls.filter((c) => c.method === "session.new_window").every((c) => c.payload.focus === false)).toBe(true);
    // A new session for one start: made, and the project's own session stays the Inbox's.
    const fresh = await rex.open({ project: "harbor", projectKey: "prj-harbor", tab: "Claude Code", command: "true", place: "new" });
    expect(fresh.opened && fresh.session).not.toBe((own as { session: string }).session);
    expect((await rex.sessions("prj-harbor"))!.find((s) => s.project)?.id).toBe((own as { session: string }).session);
    // A picked session that closed before the tab is asked for: nothing opens, not the Inbox's session nor a new one.
    const closing = fake.addSession("scratch", "zsh");
    fake.sessions.splice(fake.sessions.findIndex((s) => s.session_id === closing.session), 1);
    const windowsBefore = fake.sessions.map((s) => s.windows.length);
    const count = fake.sessions.length;
    expect(await rex.open({ project: "harbor", projectKey: "prj-harbor", tab: "Claude Code", command: "true", place: closing.session })).toEqual({ opened: false, sent: false, gone: true });
    expect(fake.sessions.length).toBe(count);
    expect(fake.sessions.map((s) => s.windows.length)).toEqual(windowsBefore);
  });

  test("a Rex pick Rex can't open a tab in fails the start, for each way Rex says no, never the background; Try again asks the same session", async () => {
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-rex-places-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const rex = createInboxRex({ socketPath: fake.socketPath, readTimeoutMs: 1_000, openTimeoutMs: 2_000, sessionsFile: join(dir, "rex-sessions.json") });
    cleanup.push(() => rex.close());
    const theirs = fake.addSession("ledger-ops", "zsh");
    const t = setup({ rexSessions: [{ id: theirs.session, label: "ledger-ops", inbox: false, project: false }], rexOpen: (request) => rex.open(request) });
    const windows = () => fake.sessions.map((s) => s.windows.length);
    const before = windows();
    const no = { code: "refused", message: "No.", status: 403 };
    const pick = { start_in: "rex", place: { rex_session: theirs.session } };
    // Rex says no to finding the session, to joining it, to the new tab.
    for (const method of ["target.resolve", "session.attach", "session.new_window"]) {
      fake.setRefusal(method, no);
      const sent = await t.send("claude-code", pick, `Refused at ${method}.`);
      expect(await t.failed(sent.id)).toMatchObject({ code: "failed", text: INBOX_REX_REFUSED_AGAIN });
      fake.setRefusal(method, null);
    }
    // Rex's app isn't attached here.
    fake.setApp(false);
    const noApp = await t.send("claude-code", pick, "No app.");
    expect(await t.failed(noApp.id)).toMatchObject({ text: INBOX_REX_NOT_HERE_AGAIN });
    fake.setApp(true);
    // The session closed after the Send's check: nothing opens, and the line says only what is true.
    const closing = fake.addSession("scratch", "zsh");
    const t2 = setup({ rexSessions: [{ id: closing.session, label: "scratch", inbox: false, project: false }], rexOpen: (request) => rex.open(request) });
    fake.sessions.splice(fake.sessions.findIndex((s) => s.session_id === closing.session), 1);
    const count = fake.sessions.length;
    const gone = await t2.send("claude-code", { start_in: "rex", place: { rex_session: closing.session } }, "Gone.");
    expect(await t2.failed(gone.id)).toMatchObject({ text: INBOX_REX_REFUSED_AGAIN });
    expect(fake.sessions.length).toBe(count);
    expect(windows()).toEqual(before);
    // Try again: the same session asked again (it still says no), and the record keeps the pick.
    fake.setRefusal("session.new_window", no);
    expect(await t.tryAgain(noApp.id)).toMatchObject({ text: INBOX_REX_REFUSED_AGAIN });
    expect(t.store.message(noApp.id)!.launch!.rex).toEqual({ place: theirs.session });
    // Rex not answering at all (no connection): the same.
    fake.setRefusal("session.new_window", null);
    await fake.stop();
    expect(await t.tryAgain(noApp.id)).toMatchObject({ text: INBOX_REX_NOT_HERE_AGAIN });
    expect(t.rexOpens.every((r) => (r as InboxRexOpenRequest).place === theirs.session)).toBe(true);
    expect(t.background).toHaveLength(0);
    expect(t2.background).toHaveLength(0);
  }, 30_000);

  test("a slow moment of the background reads never refuses the list or a Send's check: those read Rex for themselves", async () => {
    let clock = 1_000_000;
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-rex-places-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const rex = createInboxRex({ socketPath: fake.socketPath, readTimeoutMs: 150, now: () => clock, sessionsFile: join(dir, "rex-sessions.json") });
    cleanup.push(() => rex.close());
    const theirs = fake.addSession("ledger-ops", "zsh");
    // A background read past its deadline: the background reads leave Rex alone a while.
    fake.setDelay(Infinity);
    rex.places(new Map([["s", { kind: "rex" as const, session: theirs.session, block: theirs.block }]]));
    await rex.settled();
    fake.setDelay(0);
    clock += 1_000;
    // Slower than a background read's deadline, still in the list's own wait.
    fake.setDelay(400, "session.attach_all");
    expect((await rex.sessions("prj-harbor"))?.map((s) => s.id)).toContain(theirs.session);
  }, 20_000);

  /** The list and a Send's check, read from the Inbox's Rex code against the fake Rex server. */
  function rexPlaces(fake: ReturnType<typeof startFakeRex>) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-rex-places-")));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const rex = createInboxRex({ socketPath: fake.socketPath, readTimeoutMs: 1_000, openTimeoutMs: 2_000, sessionsFile: join(dir, "rex-sessions.json") });
    cleanup.push(() => rex.close());
    const places = createStartPlaces({ orca: { workspaces: async () => null }, rex, branches: async () => null, branchThere: async () => null, outsideHome: () => false, waitMs: 2_000 });
    const project = { key: "prj-harbor", folder: dir, name: "harbor" };
    return { list: () => places.list("rex", project), check: (session: string) => places.check({ rex_session: session }, project) };
  }

  test("Rex answers session.attach_all without its sessions, or with none: they are read from session.list, and can be picked", async () => {
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    const theirs = fake.addSession("ledger-ops", "zsh");
    const { list, check } = rexPlaces(fake);
    // No `sessions` at all.
    fake.setAnswer("session.attach_all", {});
    expect(await list()).toEqual({ start_in: "rex", places: [{ place: { rex_session: theirs.session }, name: "ledger-ops", whose: "yours" }] });
    await check(theirs.session);
    // A `sessions` list of another shape (no `session_id`).
    fake.setAnswer("session.attach_all", { sessions: [{ id: theirs.session, name: "ledger-ops" }] });
    expect((await list()).places.map((p) => p.place)).toEqual([{ rex_session: theirs.session }]);
    // An empty `sessions` (the reply's shape was never seen from a real Rex), while session.list lists one.
    fake.setAnswer("session.attach_all", { sessions: [] });
    expect((await list()).places.map((p) => p.place)).toEqual([{ rex_session: theirs.session }]);
    await check(theirs.session);
    expect(fake.methods().filter((m) => m === "session.list")).toHaveLength(5);
  }, 20_000);

  test("Rex lists its sessions in neither answer: the list couldn't be read (a pick is kept), never 'no sessions'; an empty list is none", async () => {
    const fake = startFakeRex();
    cleanup.push(() => fake.stop());
    const theirs = fake.addSession("ledger-ops", "zsh");
    const { list, check } = rexPlaces(fake);
    fake.setAnswer("session.attach_all", { sessions: [{ id: theirs.session, name: "ledger-ops" }] });
    for (const listAnswer of [{}, { sessions: [{ id: theirs.session }] }]) {
      fake.setAnswer("session.list", listAnswer);
      expect(await list()).toEqual({ start_in: "rex", places: [], unavailable: true });
      await expect(check(theirs.session)).rejects.toMatchObject({ code: "place_unread" });
    }
    fake.setAnswer("session.list", null);
    fake.setRefusal("session.list", { code: "method_not_found", message: "unknown method session.list", status: 404 });
    expect(await list()).toEqual({ start_in: "rex", places: [], unavailable: true });
    // Rex saying it has no sessions, with session.list asked too and not contradicting it: nothing to pick.
    fake.setAnswer("session.attach_all", { sessions: [] });
    const asked = fake.methods().filter((m) => m === "session.list").length;
    expect(await list()).toEqual({ start_in: "rex", places: [] });
    await expect(check(theirs.session)).rejects.toMatchObject({ code: "place_unavailable" });
    expect(fake.methods().filter((m) => m === "session.list").length).toBe(asked + 2);
    // session.list saying none, after an attach_all answer with no `sessions`: nothing to pick.
    fake.setRefusal("session.list", null);
    fake.setAnswer("session.attach_all", {});
    fake.setAnswer("session.list", { sessions: [] });
    expect(await list()).toEqual({ start_in: "rex", places: [] });
    await expect(check(theirs.session)).rejects.toMatchObject({ code: "place_unavailable" });
  }, 20_000);
});

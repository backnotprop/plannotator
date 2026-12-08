/**
 * The Board reveal for returning users and the reveals' queue (approval "inbox-feature-reveal", 2026-11-03) on a real
 * Inbox in a temp data dir.
 *
 * What regresses: the claim turning anything on (reveals are opt-in, the owner 2026-11-04: only the dialog's "Turn it
 * on" writes the switch) or touching a Board the person set, or one 0.28.49's reveal turned on; two tabs both showing it;
 * the owner's own pages (their phone, an allowed login on a tagged machine) being held back; the
 * claim stamping the Board's first-visit welcome (the owner, #2598 finding 5: the first visit to a Board turned on from
 * the offer, or later in Settings, shows it with Copy prompt; once seen, never again); a lost claim answer losing the
 * offer (the same page's key is shown it again, no other key is); `card` or any other agent word arriving
 * after the claim and Not now, or not after Turn it on; a dev build deciding it; the Snooze announcement losing its one-day
 * spacing or its stamp of the spacing clock; a stuck Snooze holding the Board back. The Checklist's one-time dialog,
 * retired (the owner, 2026-12-04: the checklist is on for everybody): offered again, an older page's claim or Not now
 * writing anything, its old stamps breaking the line or being dropped; the switch not on for someone who never set it,
 * or an explicit off not kept; agent text that depends on the switch. Code review's day-0 offer (approval "code-review-offer-card"):
 * while shown (`CODE_REVIEW_OFFER_SHOWN`; the `codeReviewOffer` option shows it whichever way the release has it), not next
 * for someone who used an earlier Inbox and never decided Code review (approval "inbox-code-review-offer"), or offered
 * to a new user (a fresh install); its claim turning anything on, changing a word agents read, being spent twice or letting
 * another dialog follow inside the gap; Not now turning it on or letting it come back; asked of someone who switched
 * Code review off or on. Switched off (as from 0.29.6): offered, holding the next dialog back, writing a record for
 * someone who never saw it, or touching the record of someone who did. The view choice
 * (`view_choice`): closed by List view's retired `list_view` stamp, holding the line, or claimed twice. The "Update
 * Claude Code" alert (`old_claude_code`): its id refused, its stamp dropping the other `inboxReveals` stamps or not
 * starting the gap, claimed twice, due inside the Inbox's start grace, or told to or spent by a window on another device.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { INBOX_SIDEBAR_DEFAULT } from "@plannotator/core/inbox-sidebar";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentTool, parseInboxToolList } from "@plannotator/shared/inbox/connection";
import { OLD_CLAUDE_CODE_GRACE_MS } from "@plannotator/shared/inbox/old-claude-code";
import type { RevealId } from "@plannotator/shared/inbox/reveals";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { savedBytes, savedConfig } from "../../tests/helpers/saved-config";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAGIC = "macbook-pro.tail0000.ts.net";
const OWNER = "owner@example.com";
const RELEASE = "0.30.0";

const roots: string[] = [];
const servers: InboxServer[] = [];
const restoreEnv: (() => void)[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const restore of restoreEnv.splice(0).reverse()) restore();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setEnv(name: string, value: string | undefined): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restoreEnv.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

/** A scripted `tailscale` (the real one never runs): the owner's machine, or a tagged one with no owner. */
function fakeTailscale(tagged: boolean): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "status") {
      return ok(JSON.stringify({ Self: { DNSName: `${MAGIC}.`, UserID: 42, ...(tagged ? { Tags: ["tag:server"] } : {}) }, User: { "42": { ID: 42, LoginName: tagged ? "tagged-devices" : OWNER } } }));
    }
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      return ok(
        JSON.stringify({
          TCP: Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }])),
          Web: Object.fromEntries([...serve].map(([p, proxy]) => [`${MAGIC}:${p}`, { Handlers: { "/": { Proxy: proxy } } }])),
        }),
      );
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) serve.delete(httpsPort);
    else serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://${MAGIC}:${httpsPort}/\n`);
  };
}

interface Options {
  version?: string;
  /** Days since first use: the event log's first record is that old. */
  days?: number;
  /** Threads in the store. */
  threads?: number;
  /** More of config.json (the Board switch, the Snooze and reveal stamps). By default Snooze was shown 3 days ago. */
  config?: Record<string, unknown>;
  /** Published over the tailnet: the owner's phone can reach it; `tagged`: a machine with no owner. */
  tailnet?: "owner" | "tagged";
  /** An agent was already started from this Inbox: one launched thread root in the store. */
  launched?: boolean;
  /** A fresh install: nothing in the store, so no Inbox ran here before. */
  fresh?: boolean;
  /** The person once added a thread to Priority (config.json `inboxPriorityIntro.usedAt`), which settles the Priority dialog (after Snooze in the line). Default true. */
  priorityUsed?: boolean;
  /**
   * A personal agent connected (a Hermes cloud agent in inbox/cloud-agents.json), which settles the personal agents
   * dialog (after Snooze in the line) without marking an earlier Inbox the way config.json `inboxTool` would. Default true.
   */
  personalAgent?: boolean;
  /** The person's own sends (replies to the first agent message), each at its local time. */
  sends?: readonly Date[];
  /** A routine was made here and deleted again (inbox/scheduled.jsonl keeps its record). */
  routineMade?: boolean;
  /**
   * "open": the view choice (reveals.ts `view_choice`, five threads, `ahead`) never shown. Default: shown 3 days ago
   * (`inboxReveals.view_choice`, merged into any `inboxReveals` the case brings), as the update-day dialogs are settled
   * below, so the other offers are what these cases see.
   */
  viewChoice?: "open";
  /** Code review's one-time offer shown or not (the Inbox's `codeReviewOffer` test option). Absent: `CODE_REVIEW_OFFER.enabled` decides. */
  codeReviewOffer?: boolean;
  /** Grid's removal notice on or off (the Inbox's `gridNotice` test option). Absent: `GRID_REMOVAL_NOTICE_ON` decides. */
  gridNotice?: boolean;
  /**
   * The line's entries shown or not (the Inbox's `revealShown` test option). Default: the Board's and Routines' offers
   * shown, as before 2026-12-08, so these cases keep them as the line's examples, and Work and decisions' offer off;
   * `{}` is the release's own line, where both are off and Work and decisions' is on ("the Board's and Routines' offers
   * are off" and "Work and decisions' offer" below).
   */
  revealShown?: Partial<Record<RevealId, boolean>>;
  /**
   * The `--version` line of a stand-in `claude` (a /bin/sh script) on the agents' PATH, with Plannotator's Claude Code
   * plugin enabled in the agents' home. Absent: no `claude`, no plugin.
   */
  claudeCode?: string;
  /** How long ago this Inbox counts as started (the Inbox's `startedAtMs` test option). Absent: now. */
  upMs?: number;
}

/** A cloud agent of `preset` in the data dir's inbox/cloud-agents.json, as Settings → Cloud agents pairs one. */
function writeCloudAgent(dataDir: string, preset: string) {
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  writeFileSync(
    join(dataDir, "inbox", "cloud-agents.json"),
    JSON.stringify({ v: 1, agents: [{ session: "cloud.0123456789ab", name: preset, preset, url: null, key: null, project_id: null, created_at: "2026-11-01T00:00:00.000Z", key_set_at: null, key_rejected_at: null }] }),
  );
}

type Json = Record<string, any>;

async function world(options: Options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-reveal-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  // PLANNOTATOR_EXPERIMENTAL turns Grid on from the shell: cleared, so "Grid off" here never depends on the developer's.
  for (const name of ["PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_URL_HOST", "PLANNOTATOR_UPDATE_CHECK", "PLANNOTATOR_EXPERIMENTAL"]) setEnv(name, undefined);
  const days = options.days ?? 4;
  const config: Record<string, unknown> = {
    updateCheck: false,
    inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - days * DAY).toISOString(), shownAt: new Date(Date.now() - 3 * DAY).toISOString() },
    // The update-day dialogs (sound, list options, voice) are first in the line (approval "inbox-one-time-dialogs"):
    // already settled here (a fresh install's marks), so the offers are what these cases see.
    inboxSound: { dialogShownFor: options.version ?? RELEASE },
    inboxListIntro: { shownAt: new Date(Date.now() - days * DAY).toISOString(), version: 2 },
    inboxVoiceIntro: { shownAt: new Date(Date.now() - days * DAY).toISOString() },
    // The tab icon dialog (an update-day dialog): settled by a favicon already chosen.
    favicon: "glass",
    // The "themes" dialog (after the tab icon dialog, ahead of the offers): settled, as for someone on another theme.
    inboxThemeChooser: { notNeededAt: "2026-10-01T10:00:00.000Z" },
    // Code review's offer (first in the line while `CODE_REVIEW_OFFER_SHOWN`): decided here, so the other dialogs are
    // what these cases see. Its own cases unset it.
    inboxCodeReview: false,
    ...(options.priorityUsed === false ? {} : { inboxPriorityIntro: { usedAt: new Date(Date.now() - 3 * DAY).toISOString() } }),
    ...options.config,
  };
  if (options.viewChoice !== "open") config.inboxReveals = { view_choice: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, ...(options.config?.inboxReveals as Record<string, unknown> | undefined) };
  if (options.tailnet === "owner") Object.assign(config, { inboxTailscale: true });
  // A tagged machine names no owner: the owner reaches it with a login they allowed.
  if (options.tailnet === "tagged") Object.assign(config, { inboxTailscale: true, inboxTailscaleAllow: [OWNER] });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  if (options.personalAgent !== false) writeCloudAgent(dataDir, "hermes");
  const then = new Date(Date.now() - days * DAY);
  let clock = then;
  const store = InboxStore.open(dataDir, { now: () => clock });
  const project = options.fresh ? null : store.ensureProject({ name: "docs", root: join(root, "docs") });
  // Each message starts its own thread.
  let firstAsked: string | null = null;
  for (let i = 0; i < (options.fresh ? 0 : (options.threads ?? 6)); i++) {
    const asked = store.sendMessage({ project_id: project!.id, author: { kind: "agent", host: "claude-code", session: `ses_${i}`, name: "Claude Code" }, body: `Question ${i}?` }).message;
    firstAsked ??= asked?.id ?? null;
  }
  (options.sends ?? []).forEach((sentAt, i) => {
    clock = sentAt;
    store.sendReply(firstAsked!, { words: `Reply ${i}.`, idempotency_key: `send-${i}` });
  });
  clock = then;
  if (options.routineMade) {
    const madeAt = then.toISOString();
    store.putScheduledThread({
      id: "sch_seeded",
      name: "Morning check",
      enabled: false,
      approved_at: null,
      prompt: "Check the build.",
      schedule: { kind: "cron", cron: "0 9 * * 1-5", tz: "UTC" },
      if_missed: "skip",
      runs_on: "this_computer",
      folder: { scratch: true },
      agent: "claude-code",
      attachments: [],
      thread_id: null,
      handled_through: null,
      created_at: madeAt,
      updated_at: madeAt,
      deleted_at: madeAt,
    } as unknown as Parameters<typeof store.putScheduledThread>[0]);
  }
  let launchedThread: string | null = null;
  if (options.launched) {
    launchedThread = store.startPersonThread({
      project_id: project!.id,
      body: "Fix the totals.",
      // A launch's placeholder `to` (inbox-launch.ts): the store refuses a Send with none.
      to: { host: "claude-code", session: "launch:lch_seeded" },
      idempotency_key: "launched-1",
      launch: { id: "lch_seeded", agent: "claude-code", session_ref: null, folder: join(root, "docs"), scratch: false, started_at: then.toISOString() },
    }).message.thread_id;
  }
  const home = join(root, "home");
  mkdirSync(home);
  const agentEnv: Record<string, string> = {};
  if (options.claudeCode) {
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "plannotator@plannotator": true } }));
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' '${options.claudeCode}'\n`, { mode: 0o755 });
    agentEnv.PATH = `${bin}:/usr/bin:/bin`;
  }
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    version: options.version ?? RELEASE,
    ...(options.codeReviewOffer === undefined ? {} : { codeReviewOffer: options.codeReviewOffer }),
    ...(options.gridNotice === undefined ? {} : { gridNotice: options.gridNotice }),
    // By default Work and decisions' offer (`thread_pane`, `ahead`) is off too: these worlds' cases are about the others.
    // A case that names `revealShown` gets the release's own table for every entry it does not name, this one included.
    revealShown: options.revealShown ?? { board: true, routines: true, thread_pane: false },
    ...(options.tailnet ? { tailscale: fakeTailscale(options.tailnet === "tagged") } : {}),
    ...(options.upMs === undefined ? {} : { startedAtMs: Date.now() - options.upMs }),
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: agentEnv }),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const viaTailnet = (who: string, path: string, body?: Record<string, unknown>) => {
    const listener = server.tailscale.listenerPort();
    if (listener === null) throw new Error("not published");
    return fetch(`http://127.0.0.1:${listener}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Host: `${MAGIC}:${server.port}`,
        Origin: `https://${MAGIC}:${server.port}`,
        "Sec-Fetch-Site": "same-origin",
        "X-Forwarded-Proto": "https",
        "Tailscale-User-Login": who,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify({ serverSession: server.serverSession, ...body }) } : {}),
    });
  };
  const settings = async () => (await (await fetch(`${base}/api/inbox/settings?store=0`)).json()) as Json;
  const next = async () => (await settings()).reveal.next as string | null;
  const claim = async (id = "board", key?: string) => (await (await post("/api/inbox/reveal", { id, ...(key ? { key } : {}) })).json()) as { show: boolean; reveal: { next: string | null }; board: { on: boolean }; steps: { on: boolean } };
  const saved = () => savedConfig(dataDir) as Json;
  let rpcId = 0;
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
    const text = await response.text();
    const data = text.split("\n").find((line) => line.startsWith("data:"));
    return (JSON.parse(data ? data.slice(5) : text) as { result: unknown }).result;
  };
  /** Every word an agent gets from this Inbox at session start: the server instructions, the tool list, and the agent tool built from it. */
  const agentText = async () => {
    const init = (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })) as Json;
    const list = await rpc("tools/list", {});
    return JSON.stringify({ instructions: init.instructions, list, tool: inboxAgentTool(parseInboxToolList(list)) });
  };
  const toolNames = async () => parseInboxToolList(await rpc("tools/list", {})).map((tool) => tool.name);
  return { server, base, post, viaTailnet, settings, next, claim, saved, agentText, toolNames, dataDir, launchedThread };
}

describe("the Board reveal at day 4", () => {
  test("next is the Board; the claim stamps it in one save and turns nothing on; Not now leaves agent text byte-equal to a Board switched off", async () => {
    // Today's Board-off Inbox, the same day 4: what agents read.
    const off = await world({ config: { inboxBoard: false } });
    expect(await off.next()).toBeNull();
    const today = await off.agentText();

    const w = await world();
    expect(w.saved().inboxBoard).toBeUndefined();
    expect(await w.next()).toBe("board");
    expect((await w.settings()).board).toEqual({ on: false });
    // Armed, not claimed: the queue adds no word for agents.
    expect(await w.toolNames()).not.toContain("card");
    expect(await w.agentText()).toBe(today);

    // The dialog shows: the claim is all the Inbox hears. Not now (and Escape, a click outside) sends nothing more.
    const answer = await w.claim();
    expect(answer).toEqual({ show: true, reveal: { next: null }, board: { on: false }, steps: { on: true } });
    const config = w.saved();
    expect(config.inboxBoard).toBeUndefined();
    // One instant for the reveal's stamp and the spacing clock: the same save. Never the Board's first-visit welcome
    // (the owner, finding 5 of #2598): the offer has no Copy prompt, so the first visit to the Board still shows it.
    const at = config.inboxReveals.board.shownAt;
    expect(config.inboxReveals.lastShownAt).toBe(at);
    expect(config.inboxBoardIntro).toBeUndefined();
    expect((await w.settings()).board).toEqual({ on: false });
    // A new session after Not now: no card, every agent word byte-equal to a Board switched off.
    expect(await w.toolNames()).not.toContain("card");
    expect(await w.agentText()).toBe(today);
    // Never again: not next, and a second claim (a reload, another tab) shows nothing and writes nothing.
    const after = savedBytes(w.dataDir);
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
    expect(savedBytes(w.dataDir)).toBe(after);
  });

  test("Turn it on: the dialog's switch save writes true; card from the next session; the first visit to #board shows the welcome, once", async () => {
    const on = await world({ config: { inboxBoard: true } });
    const onText = await on.agentText();

    const w = await world();
    expect((await w.claim()).show).toBe(true);
    expect(w.saved().inboxBoard).toBeUndefined();
    // "Turn it on" saves the switch as Settings does.
    expect((await w.post("/api/inbox/settings", { board: { on: true } })).ok).toBe(true);
    expect(w.saved().inboxBoard).toBe(true);
    expect((await w.settings()).board).toEqual({ on: true });
    expect(await w.toolNames()).toContain("card");
    expect(await w.agentText()).toBe(onText);
    // The first visit to #board: the welcome with Copy prompt (the offer had none), then never again.
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: true });
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
    expect(await w.next()).toBeNull();
  });

  test("Not now, then the Board turned on later in Settings: the first visit shows the welcome; the spacing runs from the offer", async () => {
    const w = await world({ days: 6 });
    expect((await w.claim()).show).toBe(true);
    const at = w.saved().inboxReveals.board.shownAt;
    // Not now sends nothing. Before the switch, #board is not there: no welcome claimed.
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
    expect(w.saved().inboxBoardIntro).toBeUndefined();
    // Days later, Settings, Capabilities.
    expect((await w.post("/api/inbox/settings", { board: { on: true } })).ok).toBe(true);
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: true });
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
    // The board claim's own stamp is the spacing clock's.
    expect(w.saved().inboxReveals.lastShownAt).toBe(at);
  });

  test("never over a Board the person set: on stays on, off stays off, nothing is written", async () => {
    for (const set of [true, false]) {
      const w = await world({ config: { inboxBoard: set } });
      const before = savedBytes(w.dataDir);
      expect(await w.next()).toBeNull();
      expect((await w.claim()).show).toBe(false);
      expect(savedBytes(w.dataDir)).toBe(before);
    }
  });

  test("turned on by 0.28.49's reveal (true, with its stamp): theirs now, never touched", async () => {
    const at = new Date(Date.now() - DAY).toISOString();
    const w = await world({ config: { inboxBoard: true, inboxBoardIntro: { shownAt: at }, inboxReveals: { lastShownAt: at, board: { shownAt: at } } } });
    const before = savedBytes(w.dataDir);
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
    expect((await w.settings()).board).toEqual({ on: true });
    expect(await w.toolNames()).toContain("card");
    // They saw the welcome with it: the Board's first visit never shows it again.
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
    expect(savedBytes(w.dataDir)).toBe(before);
  });

  test("two tabs claim at once: exactly one shows it", async () => {
    const w = await world();
    const answers = await Promise.all([w.claim(), w.claim(), w.claim()]);
    expect(answers.filter((a) => a.show)).toHaveLength(1);
    expect(w.saved().inboxReveals.board.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxBoard).toBeUndefined();
  });

  // Review of #2598, finding 2: the phone's network drops after the Inbox stamped the claim but before its answer
  // arrives. With opt-in that would lose the offer for good, the Board still off. The page's retry, with its key, is
  // shown it again; nothing else is (another tab, the phone), and the spacing still runs from the one stamp.
  test("a lost answer: the same page's key is shown it again; any other key, tab or device is not; one stamp, the spacing kept", async () => {
    const w = await world({ days: 6, tailnet: "owner" });
    const KEY = "0b6f6c1e-4d0a-4c55-9d43-2b1f7a3c9e11";
    expect((await w.claim("board", KEY)).show).toBe(true);
    const stamped = savedBytes(w.dataDir);
    expect(w.saved().inboxReveals.board.key).toBe(KEY);
    // The retry: shown again, nothing written again (the spacing clock and the stamp are the first claim's).
    expect(await w.claim("board", KEY)).toMatchObject({ show: true, board: { on: false } });
    expect(savedBytes(w.dataDir)).toBe(stamped);
    // Another tab (its own key, or an older page with none) and the owner's phone: one offer per person.
    expect((await w.claim("board", "6a1d2b4c-other-tab")).show).toBe(false);
    expect((await w.claim("board")).show).toBe(false);
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "board", key: "phone-key-1234" })).json()) as Json).show).toBe(false);
    // The same key never claims another reveal.
    expect((await w.claim("bro", KEY)).show).toBe(false);
    expect(savedBytes(w.dataDir)).toBe(stamped);
    // Turned on meanwhile (Turn it on, or Settings): the retry is not shown the offer.
    expect((await w.post("/api/inbox/settings", { board: { on: true } })).ok).toBe(true);
    expect((await w.claim("board", KEY)).show).toBe(false);
    // A key that is not a key.
    const bad = await w.post("/api/inbox/reveal", { id: "board", key: "../x" });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as Json).field).toBe("key");
  });

  test("405, 409, and an id that is not a reveal", async () => {
    const w = await world();
    expect((await fetch(`${w.base}/api/inbox/reveal`)).status).toBe(405);
    expect((await w.post("/api/inbox/reveal", { id: "board", serverSession: "another" })).status).toBe(409);
    const bad = await w.post("/api/inbox/reveal", { id: "dialog" });
    expect(bad.ok).toBe(false);
    expect(((await bad.json()) as Json).code).toBe("validation_error");
    expect(w.saved().inboxBoard).toBeUndefined();
  });

  test("a dev build decides nothing", async () => {
    const w = await world({ version: "0.0.0-dev", viewChoice: "open" });
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
    expect(w.saved().inboxBoard).toBeUndefined();
    expect(w.saved().inboxReveals).toBeUndefined();
  });

  test("tenure and threads: under 3 days or under 5 threads, it waits", async () => {
    expect(await (await world({ days: 2.9 })).next()).toBeNull();
    expect(await (await world({ threads: 4 })).next()).toBeNull();
    expect(await (await world({ threads: 5 })).next()).toBe("board");
  });

  test("an upgrade: Snooze and voice shown ten minutes ago by an Inbox before the reveals (no inboxReveals key): nothing is due", async () => {
    const hourAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const w = await world({
      config: {
        inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - 4 * DAY).toISOString(), shownAt: hourAgo },
        inboxVoiceIntro: { dueAt: new Date(Date.now() - 2 * DAY).toISOString(), shownAt: hourAgo },
      },
      viewChoice: "open",
    });
    expect(w.saved().inboxReveals).toBeUndefined();
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
    expect(w.saved().inboxBoard).toBeUndefined();
  });

  test("a fresh install's list options and voice marks (shownAt with no dueAt: never shown) do not hold it back", async () => {
    const hourAgo = new Date(Date.now() - HOUR).toISOString();
    const w = await world({ config: { inboxListIntro: { shownAt: hourAgo, version: 2 }, inboxVoiceIntro: { shownAt: hourAgo } } });
    expect(await w.next()).toBe("board");
  });

  test("someone who already saw the Board's first-visit dialog (before the Board was a switch): offered too, nothing on, their old stamp kept", async () => {
    const seen = new Date(Date.now() - 20 * DAY).toISOString();
    const w = await world({ config: { inboxBoardIntro: { shownAt: seen } } });
    expect(await w.next()).toBe("board");
    const answer = await w.claim();
    expect(answer.show).toBe(true);
    expect(answer.board.on).toBe(false);
    const saved = w.saved();
    expect(saved.inboxBoard).toBeUndefined();
    expect(saved.inboxBoardIntro.shownAt).toBe(seen);
    expect(saved.inboxReveals.board.shownAt).toBe(saved.inboxReveals.lastShownAt);
    // Turned on: they saw the welcome before, so the first visit does not show it again.
    expect((await w.post("/api/inbox/settings", { board: { on: true } })).ok).toBe(true);
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
    // Spent: never claimed again.
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
  });

  test("the same person with the Board switched off: never claimed, false stays false", async () => {
    const w = await world({ config: { inboxBoard: false, inboxBoardIntro: { shownAt: new Date(Date.now() - 20 * DAY).toISOString() } } });
    expect(await w.next()).toBeNull();
    expect((await w.claim()).show).toBe(false);
    expect(w.saved().inboxBoard).toBe(false);
    expect(w.saved().inboxReveals?.board).toBeUndefined();
  });

  test("a dev build's list options claim does not stamp the spacing clock", async () => {
    const w = await world({ version: "0.0.0-dev", viewChoice: "open", config: { inboxListIntro: { dueAt: new Date(Date.now() - DAY).toISOString() } } });
    expect(((await (await w.post("/api/inbox/list-intro")).json()) as Json).show).toBe(true);
    expect(w.saved().inboxListIntro.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxReveals).toBeUndefined();
  });
});

describe("the Checklist: on for everybody, its one-time dialog retired", () => {
  /** Day 6, the Board already decided (on) and revealed 3 days ago: the day the Checklist's dialog used to come. */
  const day6 = (config: Record<string, unknown> = {}, more: Options = {}) =>
    world({ days: 6, config: { inboxBoard: true, inboxReveals: { lastShownAt: new Date(Date.now() - 3 * DAY).toISOString() }, ...config }, ...more });

  test("never offered: not next, and an older page's claim or Not now is refused and writes nothing", async () => {
    const w = await day6();
    expect(await w.next()).toBeNull();
    const before = savedBytes(w.dataDir);
    for (const body of [{ id: "steps" }, { id: "steps", key: "5c2e9a70-1f3b-4e8d" }, { id: "steps", answer: "not_now" }]) {
      const answer = await w.post("/api/inbox/reveal", body);
      expect(answer.status).toBe(422);
      expect(((await answer.json()) as Json).code).toBe("validation_error");
    }
    expect(savedBytes(w.dataDir)).toBe(before);
    expect(w.saved().inboxSteps).toBeUndefined();
  });

  test("someone who saw the dialog or said Not now: the old stamps are kept and read by nothing, and the line goes on", async () => {
    // Four days ago: past the line's gap and Not now's three days, so only the retired dialog's own record is in question.
    const at = new Date(Date.now() - 4 * DAY).toISOString();
    const old = { lastShownAt: at, dayShownAt: at, notNowAt: at, steps: { shownAt: at, key: "old-page-key-1234" }, waitingSince: { steps: at } };
    const w = await day6({ inboxReveals: old });
    expect(await w.next()).toBeNull();
    expect((await w.settings()).steps).toEqual({ on: true });
    expect(w.saved().inboxReveals.steps).toEqual(old.steps);
    expect(w.saved().inboxReveals.waitingSince.steps).toBe(at);
    // The next offer still comes: an undecided Board, past the old stamps' gap.
    const board = await day6({ inboxBoard: undefined, inboxReveals: old });
    expect(await board.next()).toBe("board");
    expect((await board.claim("board")).show).toBe(true);
  });

  test("the switch: on for someone who never set it, off kept for someone who turned it off; agents read the same words either way", async () => {
    const never = await day6();
    expect(never.saved().inboxSteps).toBeUndefined();
    expect((await never.settings()).steps).toEqual({ on: true });
    const hidden = await day6({ inboxSteps: false });
    expect((await hidden.settings()).steps).toEqual({ on: false });
    expect(hidden.saved().inboxSteps).toBe(false);
    for (const w of [never, hidden]) expect(await w.toolNames()).toContain("steps");
    expect(await hidden.agentText()).toBe(await never.agentText());
  });
});

describe('"Which view do you prefer?" (view_choice): offered once, again to whoever saw List view\'s dialog', () => {
  const longAgo = new Date(Date.now() - 20 * DAY).toISOString();

  test("an old list_view stamp does not close it: armed ahead beside the next offer, claimed once, the old stamp kept", async () => {
    const w = await world({ viewChoice: "open", config: { inboxReveals: { list_view: { shownAt: longAgo, key: "old-page" } } } });
    const reveal = (await w.settings()).reveal;
    // It never holds the line (only the page sees the view): the Board stays next, the view choice beside it.
    expect(reveal.next).toBe("board");
    expect(reveal.ahead).toEqual(["view_choice"]);
    expect((await w.claim("view_choice", "vc-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.view_choice.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxReveals.list_view.shownAt).toBe(longAgo);
    // Spent: never armed or claimed again, by another page.
    expect((await w.settings()).reveal.ahead).toEqual([]);
    expect((await w.claim("view_choice", "vc-key-2")).show).toBe(false);
  });

  test("alone in the line it is next; Escape's Not now holds the next offer back three days", async () => {
    const w = await world({ viewChoice: "open", config: { inboxBoard: false, inboxSteps: false, inboxBro: false, inboxCodeReview: false } });
    expect(await w.next()).toBe("view_choice");
    expect((await w.claim("view_choice", "vc-key-3")).show).toBe(true);
    expect((await w.post("/api/inbox/reveal", { id: "view_choice", answer: "not_now" })).status).toBe(200);
    expect(w.saved().inboxReveals.notNowAt).toMatch(/^\d{4}-/);
  });

  test("under five threads: not offered", async () => {
    const w = await world({ viewChoice: "open", threads: 4, config: { inboxBoard: false } });
    const reveal = (await w.settings()).reveal;
    expect(reveal.next).toBeNull();
    expect(reveal.ahead).toEqual([]);
    expect((await w.claim("view_choice")).show).toBe(false);
  });

  test("List view's retired id is refused", async () => {
    const answer = await (await world({ viewChoice: "open" })).post("/api/inbox/reveal", { id: "list_view" });
    expect(((await answer.json()) as Json).code).toBe("validation_error");
  });
});

describe('"Set the rules" (Rules for your agents): last of the later group', () => {
  const decided = { inboxBoard: false, inboxSteps: false, inboxBro: false, inboxCodeReview: false, inboxReveals: { view_choice: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() } } };

  test("two days' use and ten threads: next, shown once (a second tab gets no), and Not now is final and holds the next dialog back", async () => {
    const w = await world({ threads: 10, config: decided });
    expect(await w.next()).toBe("agent_rules");
    expect((await w.claim("agent_rules", "rules-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.agent_rules.shownAt).toMatch(/^\d{4}-/);
    expect((await w.claim("agent_rules", "rules-key-2")).show).toBe(false);
    expect((await w.post("/api/inbox/reveal", { id: "agent_rules", answer: "not_now" })).status).toBe(200);
    expect(w.saved().inboxReveals.notNowAt).toMatch(/^\d{4}-/);
    expect(await w.next()).toBeNull();
    expect((await w.claim("agent_rules", "rules-key-3")).show).toBe(false);
  });

  for (const [name, options] of [
    ["nine threads", { threads: 9, config: decided }],
    ["day 1 of use", { threads: 10, days: 1, config: decided }],
    ["rules already set for one agent", { threads: 10, config: { ...decided, prompts: { inbox: { runtimes: { pi: { rules: "Keep messages short." } } } } } }],
  ] as const) {
    test(`never for ${name}`, async () => {
      const w = await world(options);
      expect(await w.next()).toBeNull();
      expect((await w.claim("agent_rules")).show).toBe(false);
    });
  }
});

describe("personal agents: after Snooze, only while none is connected", () => {
  const decided = { inboxBoard: false, inboxSteps: false, inboxBro: false, inboxCodeReview: false };

  test("two days' use and none connected: next, shown once, nothing turned on", async () => {
    const w = await world({ personalAgent: false, config: decided });
    expect(await w.next()).toBe("personal_agents");
    expect((await w.claim("personal_agents", "pa-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.personal_agents.shownAt).toMatch(/^\d{4}-/);
    expect((await w.claim("personal_agents", "pa-key-1")).show).toBe(true);
    expect((await w.claim("personal_agents", "pa-key-2")).show).toBe(false);
    expect(await w.next()).toBeNull();
  });

  test("connecting one drops it on the next read: a Hermes cloud agent, not a Claude Code routine", async () => {
    const w = await world({ personalAgent: false, config: decided });
    writeCloudAgent(w.dataDir, "claude-routine");
    expect(await w.next()).toBe("personal_agents");
    writeCloudAgent(w.dataDir, "hermes");
    expect(await w.next()).toBeNull();
    expect((await w.claim("personal_agents")).show).toBe(false);
  });

  test("never with the Inbox tool on for OpenClaw, nor on day 1", async () => {
    expect(await (await world({ personalAgent: false, config: { ...decided, inboxTool: { openclaw: true } } })).next()).toBeNull();
    expect(await (await world({ personalAgent: false, days: 1, config: decided })).next()).toBeNull();
  });
});

describe("Priority: after personal agents, only while the person never added a thread to Priority, never on an upgrade day", () => {
  // The version that has it first ran two days ago (the release start stamps `dueAt` only when none is saved).
  const decided = { inboxBoard: false, inboxSteps: false, inboxBro: false, inboxCodeReview: false, inboxReveals: { priority: { dueAt: new Date(Date.now() - 2 * DAY).toISOString() } } };
  const threadIds = async (w: Awaited<ReturnType<typeof world>>) =>
    ((await (await fetch(`${w.base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] }).sections.flatMap((s) => s.threads.map((t) => t.thread_id));

  test("three days' use and eight threads: next, shown once, nothing added", async () => {
    const w = await world({ priorityUsed: false, threads: 8, config: decided });
    expect(await w.next()).toBe("priority");
    expect((await w.claim("priority", "pq-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.priority.shownAt).toMatch(/^\d{4}-/);
    expect((await w.claim("priority", "pq-key-1")).show).toBe(true);
    expect((await w.claim("priority", "pq-key-2")).show).toBe(false);
    expect(w.saved().inboxPriorityIntro).toBeUndefined();
    expect(await w.next()).toBeNull();
  });

  test("its Not now holds the next offer three days", async () => {
    const w = await world({ priorityUsed: false, threads: 8, config: decided });
    expect((await w.claim("priority", "pq-key-1")).show).toBe(true);
    expect((await w.post("/api/inbox/reveal", { id: "priority", answer: "not_now" })).status).toBe(200);
    expect(w.saved().inboxReveals.notNowAt).toMatch(/^\d{4}-/);
  });

  test("adding a thread to Priority closes it for good, even after the thread is removed again", async () => {
    const w = await world({ priorityUsed: false, threads: 8, config: decided });
    expect(await w.next()).toBe("priority");
    const [first] = await threadIds(w);
    expect((await w.post(`/api/inbox/threads/${first}/priority`, { priority: true })).status).toBe(200);
    expect(w.saved().inboxPriorityIntro.usedAt).toMatch(/^\d{4}-/);
    expect(await w.next()).toBeNull();
    expect((await w.post(`/api/inbox/threads/${first}/priority`, { priority: false })).status).toBe(200);
    expect(await w.next()).toBeNull();
    expect((await w.claim("priority")).show).toBe(false);
  });

  test("the day the Inbox first runs a version that has it: stamped, not due; the next day: due", async () => {
    const w = await world({ priorityUsed: false, threads: 8, config: { ...decided, inboxReveals: undefined } });
    const dueAt = w.saved().inboxReveals.priority.dueAt as string;
    expect(Date.now() - Date.parse(dueAt)).toBeLessThan(60_000);
    expect(await w.next()).not.toBe("priority");
    expect((await w.claim("priority")).show).toBe(false);
    // The next day (the stamp a day back): due, and a claim keeps the stamp.
    const config = w.saved();
    const state = JSON.parse(readFileSync(join(w.dataDir, "state.json"), "utf8")) as Json;
    writeFileSync(join(w.dataDir, "state.json"), JSON.stringify({ ...state, inboxReveals: { ...config.inboxReveals, priority: { dueAt: new Date(Date.parse(dueAt) - DAY).toISOString() } } }));
    expect(await w.next()).toBe("priority");
    expect((await w.claim("priority", "pq-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.priority.dueAt).toMatch(/^\d{4}-/);
  });

  for (const [name, options] of [
    ["seven threads", { priorityUsed: false, threads: 7, config: decided }],
    ["day 2 of use", { priorityUsed: false, threads: 8, days: 2, config: decided }],
    ["someone who used Priority before", { threads: 8, config: decided }],
  ] as const) {
    test(`never for ${name}`, async () => {
      const w = await world(options);
      expect(await w.next()).not.toBe("priority");
      expect((await w.claim("priority")).show).toBe(false);
    });
  }
});

describe("Routines: after three good days of sends, once, opt-in", () => {
  const decided = { inboxBoard: false, inboxSteps: false, inboxBro: false, inboxCodeReview: false, inboxReveals: { view_choice: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() } } };
  /**
   * The process (and the in-process Inbox) in a fixed-offset zone where it is about noon now (restored after the test),
   * so these cases never depend on the time of day: "earlier today, past the 40-minute gap" always exists.
   */
  const middayZone = () => {
    const east = 12 - new Date().getUTCHours();
    setEnv("TZ", east === 0 ? "Etc/GMT" : `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`);
    expect([12, 13]).toContain(new Date().getHours());
  };
  /** Local 10:00 and 11:00, `d` days ago (in the zone the test set). */
  const twoOn = (d: number) => {
    const now = new Date();
    return [new Date(now.getFullYear(), now.getMonth(), now.getDate() - d, 10), new Date(now.getFullYear(), now.getMonth(), now.getDate() - d, 11)];
  };
  const goodDays = () => [...twoOn(3), ...twoOn(2), ...twoOn(1)];
  /** Two hours ago: earlier today (it is about noon), past the 40-minute gap. */
  const earlierToday = () => new Date(Date.now() - 2 * HOUR).toISOString();

  test("three local days with two sends each: next, shown once (another key gets no), nothing turned on; No thanks is final", async () => {
    middayZone();
    const w = await world({ config: decided, sends: goodDays() });
    expect(await w.next()).toBe("routines");
    expect((await w.claim("routines", "rt-key-1")).show).toBe(true);
    expect(w.saved().inboxReveals.routines.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxScheduledThreads).toBeUndefined();
    expect((await w.claim("routines", "rt-key-1")).show).toBe(true);
    expect((await w.claim("routines", "rt-key-2")).show).toBe(false);
    expect((await w.post("/api/inbox/reveal", { id: "routines", answer: "not_now" })).status).toBe(200);
    expect(w.saved().inboxScheduledThreads).toBeUndefined();
    expect(await w.next()).toBeNull();
    expect((await w.claim("routines", "rt-key-3")).show).toBe(false);
  });

  test("Turn on: the Settings switch's own save turns Routines on; it is never offered again", async () => {
    middayZone();
    const w = await world({ config: decided, sends: goodDays() });
    expect((await w.claim("routines", "rt-key-1")).show).toBe(true);
    const saved = (await (await w.post("/api/inbox/settings", { scheduled_threads: { on: true } })).json()) as Json;
    expect(saved.scheduled_threads.on).toBe(true);
    expect(w.saved().inboxScheduledThreads).toBe(true);
    expect(await w.next()).toBeNull();
    expect((await w.claim("routines", "rt-key-2")).show).toBe(false);
  });

  // The owner, 2026-11-17, on the day of its own it first had: "Feel like this shouldn't be huge blocker, just separate
  // them 20min or so". Only the line's gap (40 minutes), both ways.
  /** Ten minutes ago: inside the 40-minute gap. */
  const insideGap = () => new Date(Date.now() - HOUR / 6).toISOString();

  test("shown inside the gap: the Board behind it waits; shown earlier today, past the gap: the Board goes today", async () => {
    middayZone();
    const at = (shown: string) => ({ ...decided.inboxReveals, lastShownAt: shown, dayShownAt: shown, routines: { shownAt: shown } });
    const w = await world({ config: { ...decided, inboxBoard: undefined, inboxReveals: at(insideGap()) }, days: 6 });
    expect(await w.next()).toBeNull();
    expect((await w.claim("board")).show).toBe(false);
    const later = await world({ config: { ...decided, inboxBoard: undefined, inboxReveals: at(earlierToday()) }, days: 6 });
    expect(await later.next()).toBe("board");
  });

  test("something else shown inside the gap: not Routines yet; shown earlier today, past the gap: Routines goes today", async () => {
    middayZone();
    const w = await world({ config: { ...decided, inboxReveals: { ...decided.inboxReveals, lastShownAt: insideGap() } }, sends: goodDays() });
    expect(await w.next()).toBeNull();
    expect((await w.claim("routines")).show).toBe(false);
    expect(w.saved().inboxReveals?.routines).toBeUndefined();
    const later = await world({ config: { ...decided, inboxReveals: { ...decided.inboxReveals, lastShownAt: earlierToday() } }, sends: goodDays() });
    expect(await later.next()).toBe("routines");
    expect((await later.claim("routines", "rt-key-1")).show).toBe(true);
  });

  test("off since 2026-12-08 (the release's own line): three good days and never decided, yet never next or claimed, not even by a page whose key an earlier claim kept; Settings still turns Routines on", async () => {
    middayZone();
    const w = await world({ config: decided, sends: goodDays(), revealShown: {} });
    // The release's line: Work and decisions' offer (`ahead`, never decided here) is what is next, never Routines.
    expect(await w.next()).toBe("thread_pane");
    expect((await w.claim("routines", "rt-key-1")).show).toBe(false);
    expect(w.saved().inboxReveals?.routines).toBeUndefined();
    // Before the next world: a world points the data folder at itself, so this one's save would land in the later one's.
    const saved = (await (await w.post("/api/inbox/settings", { scheduled_threads: { on: true } })).json()) as Json;
    expect(saved.scheduled_threads.on).toBe(true);
    expect(w.saved().inboxScheduledThreads).toBe(true);
    const kept = await world({ config: { ...decided, inboxReveals: { ...decided.inboxReveals, routines: { shownAt: earlierToday(), key: "rt-key-1" } } }, sends: goodDays(), revealShown: {} });
    expect((await kept.claim("routines", "rt-key-1")).show).toBe(false);
  });

  for (const [name, options] of [
    ["only two good days", () => ({ config: decided, sends: [twoOn(3)[0]!, ...twoOn(2), ...twoOn(1)] })],
    ["the person's agents only, never their own sends", () => ({ config: decided })],
    ["Routines turned on", () => ({ config: { ...decided, inboxScheduledThreads: true }, sends: goodDays() })],
    ["Routines turned off in Settings", () => ({ config: { ...decided, inboxScheduledThreads: false }, sends: goodDays() })],
    ["a routine made (and deleted) here", () => ({ config: decided, sends: goodDays(), routineMade: true })],
    ["Start agents from New message off", () => ({ config: { ...decided, inboxLaunch: { enabled: false } }, sends: goodDays() })],
  ] as const) {
    test(`never for ${name}`, async () => {
      middayZone();
      const w = await world(options());
      expect(await w.next()).not.toBe("routines");
      expect((await w.claim("routines")).show).toBe(false);
      expect(w.saved().inboxReveals?.routines).toBeUndefined();
    });
  }
});

describe("the Board's offer is off (the owner, 2026-12-08: \"Stop showing the intros; people turn them on in Settings\")", () => {
  test("never decided, ten days and ten threads: never next or claimed, and the dialog behind it goes instead", async () => {
    const off = await world({ days: 10, threads: 10, revealShown: {} });
    expect(off.saved().inboxBoard).toBeUndefined();
    expect(await off.next()).toBe("agent_rules");
    expect((await off.claim("board")).show).toBe(false);
    expect(off.saved().inboxReveals?.board).toBeUndefined();
    // The same person on the line as it was: the Board first.
    expect(await (await world({ days: 10, threads: 10 })).next()).toBe("board");
  });

  test("a page whose key an older Inbox's claim kept is not shown it again; the Settings switch still turns the Board on, and its first visit still shows the welcome once", async () => {
    const at = new Date(Date.now() - 3 * DAY).toISOString();
    const w = await world({ revealShown: {}, config: { inboxReveals: { board: { shownAt: at, key: "6a1d2b4c-board-tab" }, waitingSince: { board: at } } } });
    expect((await w.claim("board", "6a1d2b4c-board-tab")).show).toBe(false);
    expect(w.saved().inboxReveals.board).toEqual({ shownAt: at, key: "6a1d2b4c-board-tab" });
    expect((await w.post("/api/inbox/settings", { board: { on: true } })).ok).toBe(true);
    expect((await w.settings()).board).toEqual({ on: true });
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: true });
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
  });
});

describe("Work and decisions' offer (reveals.ts `thread_pane`)", () => {
  const offer = { revealShown: { thread_pane: true } };

  test("the release's own line: next when nothing else is, armed ahead beside the offer that is, and retired 14 days after it was first armed", async () => {
    const w = await world({ revealShown: {} });
    expect(await w.next()).toBe("thread_pane");
    expect((await w.settings()).reveal.ahead ?? []).not.toContain("thread_pane");
    // Its wait starts with that read, for the retirement.
    expect(w.saved().inboxReveals.waitingSince.thread_pane).toBeString();
    // Ten days and ten threads: "Set the rules" is next, and Work and decisions is armed beside it, ahead.
    const beside = await world({ days: 10, threads: 10, revealShown: {} });
    expect(await beside.next()).toBe("agent_rules");
    expect((await beside.settings()).reveal.ahead).toContain("thread_pane");
    expect((await beside.claim("thread_pane", "wd-key-ahead")).show).toBe(true);
    // Armed 14 days ago and never claimed: retired without a word; it no longer stands ahead, and is never claimed.
    const armedAt = new Date(Date.now() - 14 * DAY).toISOString();
    const retired = await world({ days: 20, threads: 10, revealShown: {}, config: { inboxReveals: { waitingSince: { thread_pane: armedAt } } } });
    expect(await retired.next()).toBe("agent_rules");
    expect((await retired.settings()).reveal.ahead ?? []).not.toContain("thread_pane");
    expect((await retired.claim("thread_pane")).show).toBe(false);
    expect(retired.saved().inboxReveals.thread_pane).toBeUndefined();
    const alone = await world({ days: 20, revealShown: {}, config: { inboxReveals: { waitingSince: { thread_pane: armedAt } } } });
    expect(await alone.next()).toBeNull();
  });

  test("never set, no environment variable: next at day 4; the claim stamps it and turns nothing on; Not now holds the next offer", async () => {
    const w = await world(offer);
    expect(await w.next()).toBe("thread_pane");
    expect((await w.claim("thread_pane", "wd-key-0001")).show).toBe(true);
    expect(w.saved().inboxReveals.thread_pane.shownAt).toBeString();
    expect(w.saved().experimental).toBeUndefined();
    expect((await w.settings()).experimental.thread_pane).toEqual({ on: false, env: null });
    expect((await w.claim("thread_pane", "other-tab-key")).show).toBe(false);
    expect((await w.post("/api/inbox/reveal", { id: "thread_pane", answer: "not_now" })).ok).toBe(true);
    expect(w.saved().inboxReveals.notNowAt).toBeString();
    expect(w.saved().experimental).toBeUndefined();
  });

  for (const [name, saved] of [
    ["the person turned it on", true],
    ["the person turned it off", false],
  ] as const) {
    test(`closed once ${name} (config.json, as Settings or a linked computer's flip writes it)`, async () => {
      const w = await world({ ...offer, config: { experimental: { threadPane: saved } } });
      expect(await w.next()).toBeNull();
      expect((await w.settings()).reveal.ahead ?? []).not.toContain("thread_pane");
      expect((await w.claim("thread_pane")).show).toBe(false);
      expect(w.saved().inboxReveals?.thread_pane).toBeUndefined();
    });
  }

  test("closed as soon as the switch is set in Settings, before its moment came", async () => {
    const w = await world(offer);
    expect(await w.next()).toBe("thread_pane");
    expect((await w.post("/api/inbox/settings", { experimental: { thread_pane: false } })).ok).toBe(true);
    expect(await w.next()).toBeNull();
    expect((await w.claim("thread_pane")).show).toBe(false);
  });

  for (const value of ["thread-pane", "-thread-pane"]) {
    test(`closed while PLANNOTATOR_EXPERIMENTAL=${value} decides it`, async () => {
      const w = await world(offer);
      setEnv("PLANNOTATOR_EXPERIMENTAL", value);
      expect(await w.next()).toBeNull();
      expect((await w.claim("thread_pane")).show).toBe(false);
      expect(w.saved().inboxReveals?.thread_pane).toBeUndefined();
    });
  }
});

describe("over the tailnet", () => {
  test("the owner's phone is armed and claims", async () => {
    const w = await world({ tailnet: "owner" });
    expect(w.saved().inboxBoard).toBeUndefined();
    const ownerSettings = (await (await w.viaTailnet(OWNER, "/api/inbox/settings?store=0")).json()) as Json;
    expect(ownerSettings.reveal.next).toBe("board");
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "board" })).json()) as Json).show).toBe(true);
    expect(w.saved().inboxReveals.board.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxBoard).toBeUndefined();
  });

  test("the Board's first-visit dialog: the owner's phone claims it, once", async () => {
    const w = await world({ tailnet: "owner", config: { inboxBoard: true } });
    const intro = async (who: string) => ((await (await w.viaTailnet(who, "/api/inbox/board/intro", {})).json()) as Json).show;
    expect(w.saved().inboxBoardIntro).toBeUndefined();
    expect(await intro(OWNER)).toBe(true);
    expect(w.saved().inboxBoardIntro.shownAt).toMatch(/^\d{4}-/);
    expect(await intro(OWNER)).toBe(false);
    expect(await (await w.post("/api/inbox/board/intro")).json()).toEqual({ show: false });
  });

  test("a tagged machine: an allowed login claims the Board's first-visit dialog", async () => {
    const tagged = await world({ tailnet: "tagged", config: { inboxBoard: true } });
    expect(((await (await tagged.viaTailnet(OWNER, "/api/inbox/board/intro", {})).json()) as Json).show).toBe(true);
  });

  test("a tagged machine: the login the owner allowed counts as the owner for the reveal", async () => {
    const w = await world({ tailnet: "tagged" });
    const settings = (await (await w.viaTailnet(OWNER, "/api/inbox/settings?store=0")).json()) as Json;
    expect(settings.reveal.next).toBe("board");
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "board" })).json()) as Json).show).toBe(true);
    expect(w.saved().inboxReveals.board.shownAt).toMatch(/^\d{4}-/);
    expect(w.saved().inboxBoard).toBeUndefined();
  });
});

describe("the queue with Snooze", () => {
  test("Snooze first at day 4 when it was never shown; its claim stamps the spacing clock, and the Board waits out the gap", async () => {
    const w = await world({ config: { inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - 4 * DAY).toISOString() } } });
    expect(await w.next()).toBe("snooze");
    // A tab that armed the Board (loaded earlier) is refused while Snooze is next.
    expect((await w.claim("board")).show).toBe(false);
    expect((await (await w.post("/api/inbox/snooze-intro")).json()) as Json).toMatchObject({ show: true });
    const config = w.saved();
    expect(config.inboxReveals.lastShownAt).toBe(config.inboxSnoozeIntro.shownAt);
    expect(await w.next()).toBeNull();
    expect((await w.claim("board")).show).toBe(false);
  });

  test("Snooze gains the spacing: another announcement under 40 minutes ago holds it back", async () => {
    const w = await world({ config: { inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - 4 * DAY).toISOString() }, inboxReveals: { lastShownAt: new Date(Date.now() - 30 * 60_000).toISOString() } } });
    expect((await w.settings()).snooze_intro).toEqual({ due: false });
    expect(((await (await w.post("/api/inbox/snooze-intro")).json()) as Json).show).toBe(false);
    expect(w.saved().inboxSnoozeIntro.shownAt).toBeUndefined();
  });

  test("a Snooze next for 3 days without its moment lets the Board go first; the first time it was next is kept", async () => {
    const snoozeOnly = { inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - 10 * DAY).toISOString() } };
    const fresh = await world({ config: snoozeOnly });
    expect(await fresh.next()).toBe("snooze");
    const since = fresh.saved().inboxReveals.waitingSince.snooze;
    expect(Date.now() - Date.parse(since)).toBeLessThan(60_000);
    // Asked again later: the first time stands.
    await fresh.next();
    expect(fresh.saved().inboxReveals.waitingSince.snooze).toBe(since);

    const stuck = await world({ config: { ...snoozeOnly, inboxReveals: { waitingSince: { snooze: new Date(Date.now() - 3 * DAY).toISOString() } } } });
    expect(await stuck.next()).toBe("board");
    expect((await stuck.settings()).snooze_intro).toEqual({ due: false });
    expect((await stuck.claim()).show).toBe(true);
  });

  test("the gap is 40 minutes, with no one-a-day rule (the owner, 2026-11-09): a dialog 41 minutes ago today, the agent note's stamp included, holds nothing back", async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const held = await world({ config: { inboxReveals: { lastShownAt: minutesAgo(39), dayShownAt: minutesAgo(39) } } });
    expect(await held.next()).toBeNull();
    expect((await held.claim()).show).toBe(false);
    const free = await world({ config: { inboxReveals: { lastShownAt: minutesAgo(41), dayShownAt: minutesAgo(41) } } });
    expect(await free.next()).toBe("board");
    expect((await free.claim()).show).toBe(true);
    // The agent note (it stamps only `dayShownAt`) and a card that stands aside (the star ask) start the gap too.
    expect(await (await world({ config: { inboxReveals: { dayShownAt: minutesAgo(39) } } })).next()).toBeNull();
    expect(await (await world({ config: { inboxReveals: { star: { shownAt: minutesAgo(39) } } } })).next()).toBeNull();
    expect(await (await world({ config: { inboxReveals: { star: { shownAt: minutesAgo(41) } } } })).next()).toBe("board");
  });

  test("list options is skipped for someone who already picked a look (the owner, 2026-11-09): never due, never claimed, and the dialogs behind it go", async () => {
    const due = { inboxListIntro: { dueAt: new Date(Date.now() - DAY).toISOString() } };
    // Picked before the dialog became due (a save from Settings → Rows or the ⋮ menu: the list and its save count).
    const picked = await world({ config: { ...due, inboxRows: ["smallNames"], inboxRowsRev: 3, inboxRowsDefaults: 2 } });
    expect((await picked.settings()).list_intro).toEqual({ due: false });
    expect(await picked.next()).toBe("board");
    expect(((await (await picked.post("/api/inbox/list-intro")).json()) as Json).show).toBe(false);
    expect(picked.saved().inboxListIntro.shownAt).toBeUndefined();
    expect(picked.saved().inboxReveals?.lastShownAt).toBeUndefined();
    // Picked while it waits for its moment: it drops then, as the tab icon dialog does once a favicon is chosen.
    const later = await world({ config: due });
    expect(await later.next()).toBe("list_intro");
    expect((await later.post("/api/inbox/settings", { rows: ["roomy"] })).ok).toBe(true);
    expect((await later.settings()).list_intro).toEqual({ due: false });
    expect(await later.next()).toBe("board");
  });

  test("the list options dialog's claim counts toward the spacing", async () => {
    const w = await world({ config: { inboxListIntro: { dueAt: new Date(Date.now() - DAY).toISOString() } } });
    // An update-day dialog: before the offers in the line.
    expect(await w.next()).toBe("list_intro");
    expect(((await (await w.post("/api/inbox/list-intro")).json()) as Json).show).toBe(true);
    expect(w.saved().inboxReveals.lastShownAt).toBe(w.saved().inboxListIntro.shownAt);
    expect(await w.next()).toBeNull();
  });
});

describe("the tab icon dialog (\"Which favicon do you prefer?\", an update-day dialog)", () => {
  const KEY = "page-key-tab-icon";
  /** Someone who used an earlier Inbox and never chose a favicon, on the version that ships the dialog. */
  const unchosen = (over: Options = {}) => world({ ...over, config: { favicon: undefined, ...over.config } });

  test("due for an earlier Inbox's user who never chose a favicon: next, claimed once, the line stamped, no favicon written", async () => {
    const w = await unchosen();
    expect(typeof w.saved().inboxReveals.tab_icon.dueAt).toBe("string");
    expect(await w.next()).toBe("tab_icon");
    expect((await w.claim("tab_icon", KEY)).show).toBe(true);
    const config = w.saved();
    // The claim only stamps it: the dialog's own button saves the favicon, as Settings does.
    expect(config.favicon).toBeUndefined();
    expect(config.inboxReveals.tab_icon.shownAt).toBe(config.inboxReveals.lastShownAt);
    expect(config.inboxReveals.dayShownAt).toBe(config.inboxReveals.lastShownAt);
    expect(await w.next()).toBeNull();
    // The same page's retry after a lost answer is shown it again; another tab, window or device never.
    expect((await w.claim("tab_icon", KEY)).show).toBe(true);
    expect((await w.claim("tab_icon", "page-key-other")).show).toBe(false);
    expect((await w.claim("tab_icon")).show).toBe(false);
    // An update-day dialog has no Not now: the line refuses it and writes nothing.
    const before = savedBytes(w.dataDir);
    expect((await w.post("/api/inbox/reveal", { id: "tab_icon", answer: "not_now" })).ok).toBe(false);
    expect(savedBytes(w.dataDir)).toBe(before);
  });

  test("a favicon chosen in Settings before its moment: no longer next, and the claim is refused", async () => {
    const w = await unchosen();
    expect(await w.next()).toBe("tab_icon");
    expect((await w.post("/api/inbox/settings", { favicon: "totman" })).ok).toBe(true);
    // The line moves on to what is behind it (the Board, at day 4).
    expect(await w.next()).toBe("board");
    expect((await w.claim("tab_icon", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.tab_icon.shownAt).toBeUndefined();
    // Glass chosen counts as chosen too.
    const glass = await unchosen();
    expect((await glass.post("/api/inbox/settings", { favicon: "glass" })).ok).toBe(true);
    expect(await glass.next()).toBe("board");
  });

  test("a 'classic' left by 0.28.57 (the removed P icon) counts as never chosen: due, and the file keeps it", async () => {
    const w = await unchosen({ config: { favicon: "classic" as never } });
    expect(typeof w.saved().inboxReveals.tab_icon.dueAt).toBe("string");
    expect(await w.next()).toBe("tab_icon");
    expect(w.saved().favicon).toBe("classic");
  });

  test("a favicon chosen before the update: nothing written, never asked", async () => {
    const w = await world({ config: { favicon: "totman" } });
    expect(w.saved().inboxReveals?.tab_icon).toBeUndefined();
    expect(await w.next()).toBe("board");
    expect((await w.claim("tab_icon", KEY)).show).toBe(false);
  });

  test("a fresh install is marked at its first start and never asked, also once it has been used", async () => {
    const w = await world({ fresh: true, config: { favicon: undefined } });
    const mark = w.saved().inboxReveals.tab_icon;
    expect(mark.dueAt).toBeUndefined();
    expect(typeof mark.freshAt).toBe("string");
    expect(await w.next()).toBeNull();
    expect((await w.claim("tab_icon", KEY)).show).toBe(false);
  });

  test("a dev build decides nothing; the owner's phone claims", async () => {
    const dev = await unchosen({ version: "dev" });
    expect(dev.saved().inboxReveals?.tab_icon).toBeUndefined();
    const w = await unchosen({ tailnet: "owner" });
    expect(w.saved().inboxReveals.tab_icon.shownAt).toBeUndefined();
    const ownerSettings = (await (await w.viaTailnet(OWNER, "/api/inbox/settings?store=0")).json()) as Json;
    expect(ownerSettings.reveal.next).toBe("tab_icon");
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "tab_icon" })).json()) as Json).show).toBe(true);
  });
});

describe("the \"themes\" dialog (approval inbox-theme-chooser): after the tab icon dialog, only on the default theme", () => {
  const KEY = "page-key-themes";
  /** Someone still on the default theme, on the version that ships the dialog (the world's own mark taken away). */
  const onDefault = (over: Options = {}) => world({ ...over, config: { inboxThemeChooser: undefined, ...over.config } });

  test("the tab icon dialog done: due at the first start, next ahead of the offers, claimed once, the theme untouched", async () => {
    // A favicon was chosen (the world's own), and the Board is due too (day 4): this one is ahead of it.
    const w = await onDefault();
    expect(typeof w.saved().inboxThemeChooser.dueAt).toBe("string");
    expect(w.saved().inboxThemeChooser.notNeededAt).toBeUndefined();
    expect(await w.next()).toBe("theme_chooser");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(true);
    const config = w.saved();
    // The claim only stamps it: the dialog's own button saves the theme, as Settings does.
    expect(config.theme).toBeUndefined();
    expect(config.inboxReveals.theme_chooser.shownAt).toBe(config.inboxReveals.lastShownAt);
    // The gap: nothing follows it at once.
    expect(await w.next()).toBeNull();
    // The same page's retry after a lost answer is shown it again; another tab, window or device never.
    expect((await w.claim("theme_chooser", KEY)).show).toBe(true);
    expect((await w.claim("theme_chooser", "page-key-other")).show).toBe(false);
    expect((await w.claim("theme_chooser")).show).toBe(false);
    // Every way out is final: no Not now.
    expect((await w.post("/api/inbox/reveal", { id: "theme_chooser", answer: "not_now" })).ok).toBe(false);
  });

  test("never while the tab icon dialog is still due (the owner: \"The favicon one should come first\"), not even once that one has waited out its patience", async () => {
    const w = await onDefault({ config: { favicon: undefined } });
    expect(typeof w.saved().inboxThemeChooser.dueAt).toBe("string");
    expect(await w.next()).toBe("tab_icon");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.theme_chooser).toBeUndefined();
    // The tab icon dialog shows: the gap starts, so the themes dialog is not offered on its heels.
    expect((await w.claim("tab_icon", "page-key-tab-icon")).show).toBe(true);
    expect(await w.next()).toBeNull();
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);

    // A tab icon dialog that never found its moment in 3 days lets the offers pass it, but never this one.
    const stuck = await onDefault({ config: { favicon: undefined, inboxReveals: { tab_icon: { dueAt: new Date(Date.now() - 4 * DAY).toISOString() }, waitingSince: { tab_icon: new Date(Date.now() - 3 * DAY).toISOString() } } } });
    expect(await stuck.next()).not.toBe("theme_chooser");
    expect((await stuck.claim("theme_chooser", KEY)).show).toBe(false);
    // A favicon chosen in Settings: the tab icon dialog is settled, and this one is next.
    expect((await stuck.post("/api/inbox/settings", { favicon: "glass" })).ok).toBe(true);
    expect(await stuck.next()).toBe("theme_chooser");
  });

  test("the line's gap after the tab icon dialog showed (40 minutes, the line's own; the owner: \"like thirty minutes after\"): then next, and claimed", async () => {
    const shown = new Date(Date.now() - 40 * 60_000 - 1_000).toISOString();
    const w = await onDefault({ config: { favicon: undefined, inboxReveals: { lastShownAt: shown, dayShownAt: shown, tab_icon: { dueAt: new Date(Date.now() - DAY).toISOString(), shownAt: shown } } } });
    expect(await w.next()).toBe("theme_chooser");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(true);
    // A minute short of it: not yet, and the page is told when to ask again.
    const early = new Date(Date.now() - 39 * 60_000).toISOString();
    const soon = await onDefault({ config: { favicon: undefined, inboxReveals: { lastShownAt: early, dayShownAt: early, tab_icon: { dueAt: new Date(Date.now() - DAY).toISOString(), shownAt: early } } } });
    const settings = await soon.settings();
    expect(settings.reveal.next).toBeNull();
    expect(settings.reveal.again_in).toBeGreaterThan(0);
    expect(settings.reveal.again_in).toBeLessThanOrEqual(60_000);
  });

  test("on another theme at the first start: marked as not needed, never next, and going back to the default theme changes nothing", async () => {
    const w = await onDefault({ config: { theme: { mode: "dark", light: "plannotator", dark: "tokyo-night" } } });
    expect(typeof w.saved().inboxThemeChooser.notNeededAt).toBe("string");
    expect(w.saved().inboxThemeChooser.dueAt).toBeUndefined();
    expect(await w.next()).toBe("board");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);
    expect((await w.post("/api/inbox/settings", { theme: { dark: "plannotator" } })).ok).toBe(true);
    expect(await w.next()).toBe("board");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);
  });

  test("a palette picked in the Inbox before its moment: marked as not needed and no longer next; a mode alone keeps it", async () => {
    const w = await onDefault();
    expect(await w.next()).toBe("theme_chooser");
    // Light or dark alone is not a theme: still the default one.
    expect((await w.post("/api/inbox/settings", { theme: { mode: "light" } })).ok).toBe(true);
    expect(await w.next()).toBe("theme_chooser");
    expect((await w.post("/api/inbox/settings", { theme: { light: "plannotator-modern" } })).ok).toBe(true);
    expect(typeof w.saved().inboxThemeChooser.notNeededAt).toBe("string");
    // The line moves on to what is behind it (the Board, at day 4).
    expect(await w.next()).toBe("board");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.theme_chooser).toBeUndefined();
  });

  test("a palette picked elsewhere (plan review writes config.json itself): the claim is refused and marks it", async () => {
    const w = await onDefault();
    expect(await w.next()).toBe("theme_chooser");
    writeFileSync(join(w.dataDir, "config.json"), JSON.stringify({ ...w.saved(), theme: { mode: "system", light: "nord", dark: "nord" } }));
    expect((await w.claim("theme_chooser", KEY)).show).toBe(false);
    expect(typeof w.saved().inboxThemeChooser.notNeededAt).toBe("string");
    expect(w.saved().inboxReveals.theme_chooser).toBeUndefined();
  });

  test("a fresh install: due from day one, with first use not known yet", async () => {
    const w = await world({ fresh: true, days: 0, threads: 0, config: { inboxSnoozeIntro: {}, inboxThemeChooser: undefined } });
    expect(typeof w.saved().inboxThemeChooser.dueAt).toBe("string");
    expect(await w.next()).toBe("theme_chooser");
    expect((await w.claim("theme_chooser", KEY)).show).toBe(true);
  });

  test("a dev build decides nothing; the owner's phone claims", async () => {
    const dev = await onDefault({ version: "dev" });
    expect(dev.saved().inboxThemeChooser).toBeUndefined();
    const w = await onDefault({ tailnet: "owner" });
    expect(w.saved().inboxReveals?.theme_chooser).toBeUndefined();
    const ownerSettings = (await (await w.viaTailnet(OWNER, "/api/inbox/settings?store=0")).json()) as Json;
    expect(ownerSettings.reveal.next).toBe("theme_chooser");
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "theme_chooser" })).json()) as Json).show).toBe(true);
  });
});

describe("Code review's day-0 offer (approval code-review-offer-card)", () => {
  const KEY = "page-key-aaaa";
  /** A fresh install on day 0 (no Inbox ran here before): first use not known yet, nothing in the store, Code review never decided. */
  const freshDay0 = (config: Record<string, unknown> = {}) => world({ fresh: true, days: 0, threads: 0, codeReviewOffer: true, config: { inboxSnoozeIntro: {}, inboxCodeReview: undefined, ...config } });
  /** Someone who already uses the Inbox (day 4, six threads, Snooze seen 3 days ago), Code review never decided. */
  const existing = (config: Record<string, unknown> = {}, version?: string) => world({ ...(version ? { version } : {}), codeReviewOffer: true, config: { inboxCodeReview: undefined, ...config } });

  // While shown (`CODE_REVIEW_OFFER_SHOWN`, approval "inbox-code-review-offer"; off since 0.29.6): these cases show it
  // with the `codeReviewOffer` option, so they test it whichever way the release has it.
  test("someone who already uses the Inbox, Code review never decided: next, ahead of the offers that are due; the claim stamps it once, turns nothing on and starts the gap", async () => {
    const w = await existing({ inboxBoard: undefined });
    const before = await w.settings();
    expect(before.reveal.next).toBe("code_review");
    expect(before.code_review).toEqual({ on: false });
    const agentsBefore = await w.agentText();
    expect((await w.claim("code_review", KEY)).show).toBe(true);
    const saved = w.saved();
    expect(saved.inboxReveals.code_review).toMatchObject({ shownAt: saved.inboxReveals.lastShownAt, key: KEY });
    // Showing it turns nothing on: the switch is still unset and agents read what they read before.
    expect(saved.inboxCodeReview).toBeUndefined();
    expect(await w.agentText()).toBe(agentsBefore);
    // Once: another tab's claim is refused, and the Board (due here) waits out the gap, so no dialog stacks on it.
    expect((await w.claim("code_review", "another-key-22")).show).toBe(false);
    expect(await w.next()).toBeNull();
    expect((await w.claim("board")).show).toBe(false);
  });

  test("Not now: Code review stays off, agents read what they read before, it is never next again, and the next offer waits three days", async () => {
    const w = await existing({ inboxBoard: undefined });
    const agentsBefore = await w.agentText();
    expect((await w.claim("code_review", KEY)).show).toBe(true);
    const answered = (await (await w.post("/api/inbox/reveal", { id: "code_review", answer: "not_now" })).json()) as Json;
    expect(answered.show).toBe(false);
    const saved = w.saved();
    expect(saved.inboxCodeReview).toBeUndefined();
    expect(saved.inboxReveals.notNowAt).toMatch(/^\d{4}-/);
    expect(await w.agentText()).toBe(agentsBefore);
    expect(await w.next()).toBeNull();
    expect((await w.claim("code_review", "another-key-22")).show).toBe(false);
  });

  test("Turn on code review (Settings' own save after the claim): on, as Settings → Capabilities turns it on, and never offered again", async () => {
    const w = await existing();
    expect((await w.claim("code_review", KEY)).show).toBe(true);
    const saved = (await (await w.post("/api/inbox/settings", { code_review: { on: true } })).json()) as Json;
    expect(saved.code_review).toEqual({ on: true });
    expect(w.saved().inboxCodeReview).toBe(true);
    expect((await w.settings()).code_review).toEqual({ on: true });
    expect((await w.claim("code_review", "another-key-22")).show).toBe(false);
  });

  test("someone who used an earlier Inbox is marked due at the release start; a dev build decides nothing", async () => {
    const w = await existing();
    expect(typeof w.saved().inboxReveals.code_review.dueAt).toBe("string");
    expect(w.saved().inboxReveals.code_review.freshAt).toBeUndefined();
    const dev = await existing({}, "dev");
    expect(dev.saved().inboxReveals?.code_review).toBeUndefined();
    expect((await dev.claim("code_review", KEY)).show).toBe(false);
  });

  // A later start keeping the first start's mark: inbox-code-review-offer.test.ts.
  test("a new user (a fresh install) on day 0: marked fresh at the release start and never offered", async () => {
    const w = await freshDay0();
    expect(w.saved().inboxReveals.code_review).toEqual({ freshAt: expect.any(String) });
    expect((await w.settings()).reveal.next).not.toBe("code_review");
    expect((await w.claim("code_review", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.code_review.shownAt).toBeUndefined();
    expect(w.saved().inboxCodeReview).toBeUndefined();
  });

  test("decided by the person (switched off, or on): never asked, and the switch is never touched", async () => {
    for (const decided of [false, true]) {
      const w = await freshDay0({ inboxCodeReview: decided });
      expect(await w.next()).toBeNull();
      expect((await w.claim("code_review", KEY)).show).toBe(false);
      expect(w.saved().inboxCodeReview).toBe(decided);
      expect(w.saved().inboxReveals?.code_review).toBeUndefined();
    }
  });
});

describe("Code review's offer switched off (as from 0.29.6: the owner, \"I will eventually, just not yet\")", () => {
  const KEY = "page-key-aaaa";
  /** Someone who already uses the Inbox (day 4, six threads), Code review never decided, the Board due, the offer off. */
  const existingOff = (config: Record<string, unknown> = {}) => world({ codeReviewOffer: false, config: { inboxCodeReview: undefined, inboxBoard: undefined, ...config } });

  test("someone who already uses the Inbox, Code review never decided: never offered, nothing written for it, and the Board (next behind it) is next at once", async () => {
    const w = await existingOff();
    const read = await w.settings();
    expect(read.reveal.next).toBe("board");
    expect(read.code_review).toEqual({ on: false });
    // No mark at the release start: switched on again later, it is still asked of them once.
    expect(w.saved().inboxReveals?.code_review).toBeUndefined();
    expect((await w.claim("code_review", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals?.code_review).toBeUndefined();
    expect(w.saved().inboxCodeReview).toBeUndefined();
    // The Board is claimed at once: nothing waits for an offer that never comes.
    expect((await w.claim("board")).show).toBe(true);
  });

  test("a fresh install on day 0: nothing written for it either", async () => {
    const w = await world({ fresh: true, days: 0, threads: 0, codeReviewOffer: false, config: { inboxSnoozeIntro: {}, inboxCodeReview: undefined } });
    expect(await w.next()).not.toBe("code_review");
    expect(w.saved().inboxReveals?.code_review).toBeUndefined();
  });

  test("someone it was already marked for, shown or not: the record stays as it is, and it is never next", async () => {
    const records = [{ dueAt: "2026-11-24T09:00:00.000Z" }, { dueAt: "2026-11-24T09:00:00.000Z", shownAt: "2026-11-24T09:00:05.000Z", key: KEY }];
    for (const record of records) {
      const w = await existingOff({ inboxReveals: { code_review: record } });
      expect(await w.next()).toBe("board");
      expect((await w.claim("code_review", KEY)).show).toBe(false);
      expect(w.saved().inboxReveals.code_review).toEqual(record);
    }
  });

  test("Code review is still turned on as Settings → Capabilities turns it on", async () => {
    const w = await existingOff();
    const saved = (await (await w.post("/api/inbox/settings", { code_review: { on: true } })).json()) as Json;
    expect(saved.code_review).toEqual({ on: true });
    expect(w.saved().inboxCodeReview).toBe(true);
    expect((await w.settings()).code_review).toEqual({ on: true });
  });
});

describe("Grid's removal notice (reveals.ts `GRID_REMOVAL_NOTICE_ON`, held back)", () => {
  const GRID_ON = { experimental: { grid: true } };

  test("off: never next and never claimed, even with Grid on; nothing written for it, and the Board goes as before", async () => {
    const w = await world({ gridNotice: false, config: GRID_ON });
    expect(await w.next()).toBe("board");
    expect((await w.claim("grid_notice")).show).toBe(false);
    expect(w.saved().inboxReveals?.grid_notice).toBeUndefined();
    expect((await w.claim("board")).show).toBe(true);
  });

  test("on, Grid on: next ahead of the offers; one claim shows it and the server stamps it; never again", async () => {
    const w = await world({ gridNotice: true, config: GRID_ON });
    expect(await w.next()).toBe("grid_notice");
    expect((await w.claim("grid_notice")).show).toBe(true);
    expect(typeof w.saved().inboxReveals?.grid_notice?.shownAt).toBe("string");
    expect(await w.next()).not.toBe("grid_notice");
    expect((await w.claim("grid_notice")).show).toBe(false);
    // Grid itself is untouched.
    expect((await w.settings()).experimental.grid.on).toBe(true);
  });

  test("on, Grid on, shown long ago: never again, well past the gap; the line goes on to the Board", async () => {
    const longAgo = new Date(Date.now() - 10 * DAY).toISOString();
    const w = await world({ gridNotice: true, config: { ...GRID_ON, inboxReveals: { lastShownAt: longAgo, grid_notice: { shownAt: longAgo } } } });
    expect(await w.next()).toBe("board");
    expect((await w.claim("grid_notice")).show).toBe(false);
    expect(w.saved().inboxReveals?.grid_notice?.shownAt).toBe(longAgo);
    expect(w.saved().inboxReveals?.lastShownAt).toBe(longAgo);
  });

  test("on, Grid off: never next and never claimed; the Board goes as before", async () => {
    const w = await world({ gridNotice: true });
    expect(await w.next()).toBe("board");
    expect((await w.claim("grid_notice")).show).toBe(false);
    expect(w.saved().inboxReveals?.grid_notice).toBeUndefined();
  });
});

describe("the schedule's wiring (approval inbox-one-time-dialogs)", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const asLoad = (load: string) => ({ "X-Plannotator-Load": load });
  const settingsAs = async (w: Awaited<ReturnType<typeof world>>, load: string) =>
    (await (await fetch(`${w.base}/api/inbox/settings?store=0`, { headers: asLoad(load) })).json()) as Json;
  const claimAs = async (w: Awaited<ReturnType<typeof world>>, load: string, body: Record<string, unknown>) =>
    (await (
      await fetch(`${w.base}/api/inbox/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: w.base, ...asLoad(load) },
        body: JSON.stringify({ serverSession: w.server.serverSession, ...body }),
      })
    ).json()) as Json;

  test("no page-load rule (the owner, 2026-11-09: after 40 minutes, the same tab or a fresh load can show the next one): the load that showed the last dialog, and the load right after it, are armed and may claim once the gap is over", async () => {
    // Load A showed the last dialog three days ago (its stamp); the Board is next.
    const w = await world({ config: { inboxReveals: { lastShownAt: ago(3 * DAY), dayShownAt: ago(3 * DAY), shownLoad: "load-aaaaaaaa" } } });
    expect((await settingsAs(w, "load-aaaaaaaa")).reveal.next).toBe("board");
    // B opens right after A: armed too.
    expect((await settingsAs(w, "load-bbbbbbbb")).reveal.next).toBe("board");
    // The same tab that showed the last one claims the next.
    expect((await claimAs(w, "load-aaaaaaaa", { id: "board" })).show).toBe(true);
    expect(w.saved().inboxReveals.shownLoad).toBe("load-aaaaaaaa");
    // Inside the gap nothing more, on any load, and the Inbox says when to ask again: 40 minutes on.
    const after = (await settingsAs(w, "load-cccccccc")).reveal;
    expect(after.next).toBeNull();
    expect(after.again_in).toBeGreaterThan(39 * 60_000);
    expect(after.again_in).toBeLessThanOrEqual(40 * 60_000);
  });

  test("when to ask again (`reveal.again_in`): null when no date can change the line, and never for a dev build", async () => {
    // Day 6 (every tenure behind), the Board next and waiting for its moment: the next date is the end of its patience.
    const w = await world({ days: 6 });
    expect((await w.settings()).reveal.next).toBe("board");
    const patience = (await w.settings()).reveal.again_in;
    expect(patience).toBeGreaterThan(3 * DAY - 60_000);
    expect(patience).toBeLessThanOrEqual(3 * DAY);
    // Everything decided and nothing shown lately: no date ahead, so a page schedules nothing.
    const quiet = await world({ config: { inboxBoard: true, inboxSteps: true, inboxBro: true, inboxCodeReview: true, starAsk: { answer: "already", at: ago(DAY) }, inboxReveals: { grill_me_tip: { shownAt: ago(DAY) }, view_choice: { shownAt: ago(DAY) } } } });
    expect((await quiet.settings()).reveal).toMatchObject({ next: null, again_in: null });
    const dev = await world({ version: "0.0.0-dev", config: { inboxReveals: { lastShownAt: ago(60_000) } } });
    expect((await dev.settings()).reveal.again_in).toBeNull();
  });

  test("Not now stamps the four days only for an offer: an update-day dialog's Not now is refused and writes nothing", async () => {
    const w = await world();
    const voice = await w.post("/api/inbox/reveal", { id: "voice", answer: "not_now" });
    expect(((await voice.json()) as Json).code).toBe("validation_error");
    expect(w.saved().inboxReveals?.notNowAt).toBeUndefined();
    expect(await w.next()).toBe("board");
    expect((await w.post("/api/inbox/reveal", { id: "board", answer: "not_now" })).status).toBe(200);
    expect(w.saved().inboxReveals.notNowAt).toMatch(/^\d{4}-/);
    // The next offer waits four days from that Not now.
    expect(await w.next()).toBeNull();
  });

  test("the agent note shows once for each agent: left unanswered it never takes another day; a new agent is asked; bad agents refused", async () => {
    const w = await world({ config: { inboxReveals: { agentNote: { shownFor: ["codex"] } } } });
    // Shown for Codex before and left unanswered: refused, nothing stamped, so the Board keeps its day.
    expect(((await (await w.post("/api/inbox/reveal", { id: "agent_note", agents: ["codex"] })).json()) as Json).show).toBe(false);
    expect(w.saved().inboxReveals.dayShownAt).toBeUndefined();
    expect(await w.next()).toBe("board");
    // A newly connected agent: shown, the day stamped (nothing else today) and both agents kept.
    expect(((await (await w.post("/api/inbox/reveal", { id: "agent_note", agents: ["codex", "claude-code"] })).json()) as Json).show).toBe(true);
    expect(w.saved().inboxReveals.agentNote.shownFor.sort()).toEqual(["claude-code", "codex"]);
    expect(w.saved().inboxReveals.dayShownAt).toMatch(/^\d{4}-/);
    expect(await w.next()).toBeNull();
    const bad = await w.post("/api/inbox/reveal", { id: "agent_note", agents: "codex" });
    expect(((await bad.json()) as Json).code).toBe("validation_error");
  });

  test("the agent note: a dev build keeps no line and always shows it; the owner over the tailnet is shown it as on this computer", async () => {
    const dev = await world({ version: "0.0.0-dev", config: { inboxReveals: { agentNote: { shownFor: ["codex"] } } } });
    expect(((await (await dev.post("/api/inbox/reveal", { id: "agent_note", agents: ["codex"] })).json()) as Json).show).toBe(true);
    const phone = await world({ tailnet: "owner" });
    const answer = await phone.viaTailnet(OWNER, "/api/inbox/reveal", { id: "agent_note", agents: ["pi"] });
    expect(((await answer.json()) as Json).show).toBe(true);
    expect(phone.saved().inboxReveals?.dayShownAt).toMatch(/^\d{4}-/);
  });
});

describe("the Launch tip (approval \"launch-tip\"): outside the line, stamped once when shown", () => {
  const LAUNCH_ON = { inboxLaunch: { enabled: true } };
  const KEY = "launch-tip-key-1";

  test("due for the owner while Launch is on; the claim stamps only inboxReveals.launch_tip; a second window gets no; the same key is shown it again", async () => {
    const w = await world({ config: LAUNCH_ON });
    expect((await w.settings()).reveal.launch_tip).toBe(true);
    const lineBefore = (await w.settings()).reveal.next;
    expect((await w.claim("launch_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.launch_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    // Not a dialog of the line: none of the line's own stamps move. It starts the 40-minute gap all the same, so
    // nothing follows it at once: the line has nothing next, and says when to ask again.
    expect(saved.dayShownAt).toBeUndefined();
    expect(saved.lastShownAt).toBeUndefined();
    expect(saved.shownLoad).toBeUndefined();
    expect(lineBefore).toBe("board");
    const after = (await w.settings()).reveal;
    expect(after.next).toBeNull();
    expect(after.again_in).toBeGreaterThan(39 * 60_000);
    expect(after.launch_tip).toBe(false);
    // Another window or the phone: no. The same page's retry after a lost answer: yes, with no second write.
    expect((await w.claim("launch_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("launch_tip")).show).toBe(false);
    expect((await w.claim("launch_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.launch_tip.shownAt).toBe(saved.launch_tip.shownAt);
  });

  test("never once an agent was started here, even after its thread is deleted; never as a Not now; the owner's phone claims it", async () => {
    // Launch off here: still due (a linked machine may start agents; compose claims only when To can start one).
    const off = await world();
    expect((await off.settings()).reveal.launch_tip).toBe(true);

    const launched = await world({ config: LAUNCH_ON, launched: true });
    expect((await launched.settings()).reveal.launch_tip).toBe(false);
    expect(launched.saved().inboxReveals.launch_tip.launchedAt).toMatch(/^\d{4}-/);
    expect((await launched.claim("launch_tip", KEY)).show).toBe(false);
    // The only launched thread deleted: the mark keeps the tip from coming back.
    expect((await launched.post(`/api/inbox/threads/${launched.launchedThread}/delete`)).status).toBe(200);
    expect((await launched.settings()).reveal.launch_tip).toBe(false);
    expect((await launched.claim("launch_tip", KEY)).show).toBe(false);

    const tailnet = await world({ config: LAUNCH_ON, tailnet: "owner" });
    expect(tailnet.saved().inboxReveals?.launch_tip).toBeUndefined();
    // The owner's phone: shown, and stamped for every window.
    expect(((await (await tailnet.viaTailnet(OWNER, "/api/inbox/reveal", { id: "launch_tip", key: KEY })).json()) as Json).show).toBe(true);
    expect(tailnet.saved().inboxReveals.launch_tip.shownAt).toMatch(/^\d{4}-/);

    expect((await off.post("/api/inbox/reveal", { id: "launch_tip", answer: "not_now" })).status).toBe(422);
  });
});

describe("the Sidebar tip: outside the line, stamped once when shown, never for someone who customized the sidebar", () => {
  const KEY = "sidebar-tip-key-1";

  test("the tips and the line keep one 40-minute gap, both ways, and never stack (the owner, 2026-11-09)", async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const LAUNCH = { inboxLaunch: { enabled: true } };
    // A tip, then a line dialog: not within 40 minutes of it, and 40 minutes on the Board is next again.
    const tipFirst = await world();
    expect((await tipFirst.claim("sidebar_tip", KEY)).show).toBe(true);
    expect((await tipFirst.claim("board")).show).toBe(false);
    expect(tipFirst.saved().inboxReveals.board).toBeUndefined();
    const tipThen = await world({ config: { inboxReveals: { sidebar_tip: { shownAt: minutesAgo(41), key: KEY } } } });
    expect(await tipThen.next()).toBe("board");
    expect((await tipThen.claim("board")).show).toBe(true);
    // A line dialog, then the tips: neither due nor claimable within 40 minutes of it; unspent, and due again after.
    const dialogFirst = await world({ config: LAUNCH });
    expect((await dialogFirst.claim("board")).show).toBe(true);
    expect((await dialogFirst.settings()).reveal).toMatchObject({ sidebar_tip: false, launch_tip: false });
    expect((await dialogFirst.claim("sidebar_tip", KEY)).show).toBe(false);
    expect((await dialogFirst.claim("launch_tip", KEY)).show).toBe(false);
    expect(dialogFirst.saved().inboxReveals.sidebar_tip).toBeUndefined();
    expect(dialogFirst.saved().inboxReveals.launch_tip?.shownAt).toBeUndefined();
    const dialogThen = await world({ config: { ...LAUNCH, inboxReveals: { lastShownAt: minutesAgo(41), dayShownAt: minutesAgo(41), board: { shownAt: minutesAgo(41) } }, inboxBoard: true } });
    expect((await dialogThen.settings()).reveal).toMatchObject({ sidebar_tip: true, launch_tip: true });
    // One tip, then the other: the same gap.
    expect((await dialogThen.claim("launch_tip", KEY)).show).toBe(true);
    expect((await dialogThen.settings()).reveal.sidebar_tip).toBe(false);
    expect((await dialogThen.claim("sidebar_tip", "sidebar-key-2")).show).toBe(false);
    // A dev build keeps no line and no gap: the tip goes by its own rule.
    const dev = await world({ version: "0.0.0-dev", config: { inboxReveals: { lastShownAt: minutesAgo(1) } } });
    expect((await dev.settings()).reveal.sidebar_tip).toBe(true);
  });

  test("due a day or more after first use; the claim stamps only inboxReveals.sidebar_tip; a second window gets no; the same key is shown it again", async () => {
    const w = await world();
    expect((await w.settings()).reveal.sidebar_tip).toBe(true);
    const lineBefore = (await w.settings()).reveal.next;
    expect((await w.claim("sidebar_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.sidebar_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    // Not a dialog of the line: none of the line's own stamps move. It starts the 40-minute gap all the same, so
    // nothing follows it at once: the line has nothing next, and says when to ask again.
    expect(saved.dayShownAt).toBeUndefined();
    expect(saved.lastShownAt).toBeUndefined();
    expect(saved.shownLoad).toBeUndefined();
    expect(lineBefore).toBe("board");
    const after = (await w.settings()).reveal;
    expect(after.next).toBeNull();
    expect(after.again_in).toBeGreaterThan(39 * 60_000);
    expect(after.sidebar_tip).toBe(false);
    // Another window: no. The same page's retry after a lost answer: yes, with no second write.
    expect((await w.claim("sidebar_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("sidebar_tip")).show).toBe(false);
    expect((await w.claim("sidebar_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.sidebar_tip.shownAt).toBe(saved.sidebar_tip.shownAt);
    // The Launch tip is its own stamp.
    expect(saved.launch_tip).toBeUndefined();
  });

  test("shown means seen: a held claim leaves it due; another window waits; seen stamps it and starts the gap", async () => {
    const w = await world();
    const step = async (key: string, s: "hold" | "keep" | "seen") => ((await (await w.post("/api/inbox/reveal", { id: "sidebar_tip", key, step: s })).json()) as { show: boolean }).show;
    expect(await step(KEY, "hold")).toBe(true);
    expect(w.saved().inboxReveals.sidebar_tip).toEqual({ holds: 1, heldKey: KEY, heldAt: expect.stringMatching(/^\d{4}-/) });
    expect((await w.settings()).reveal.sidebar_tip).toBe(true);
    expect(await step("another-key-22", "hold")).toBe(false);
    expect(await step("another-key-22", "seen")).toBe(false);
    expect(await step(KEY, "keep")).toBe(true);
    expect(await step(KEY, "seen")).toBe(true);
    expect(w.saved().inboxReveals.sidebar_tip).toEqual({ holds: 1, shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect((await w.settings()).reveal).toMatchObject({ sidebar_tip: false, ticks_tip: false, search_tip: false });
    expect(await step(KEY, "hold")).toBe(false);
  });

  test("another window holds the message rail tip's card unseen: the Sidebar tip is not drawn meanwhile (the gap holds across windows)", async () => {
    const w = await world({ config: { inboxReveals: { ticks_tip: { holds: 1, heldKey: "rail-window-1", heldAt: new Date().toISOString() } } } });
    expect((await (await w.post("/api/inbox/reveal", { id: "sidebar_tip", key: KEY, step: "hold" })).json()).show).toBe(false);
    expect(w.saved().inboxReveals.sidebar_tip).toBeUndefined();
  });

  test("never once a sidebar layout was saved, also one set back to the default; a save between the read and the claim refuses it unstamped", async () => {
    const customized = await world({ config: { inboxSidebar: { ...INBOX_SIDEBAR_DEFAULT, hidden: ["feedback"] }, inboxSidebarRev: 1 } });
    expect((await customized.settings()).reveal.sidebar_tip).toBe(false);
    expect((await customized.claim("sidebar_tip", KEY)).show).toBe(false);
    expect(customized.saved().inboxReveals?.sidebar_tip).toBeUndefined();

    const w = await world();
    expect((await w.settings()).reveal.sidebar_tip).toBe(true);
    // The person finds Customize by themselves and ends on the default again: they know it.
    expect((await w.post("/api/inbox/settings", { sidebar: INBOX_SIDEBAR_DEFAULT })).status).toBe(200);
    expect((await w.settings()).reveal.sidebar_tip).toBe(false);
    expect((await w.claim("sidebar_tip", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals?.sidebar_tip).toBeUndefined();
  });

  test("the Connect agent pill's own switch-off (agents wrote 4 days ago) is no customizing: the pill is off, the tip still due", async () => {
    const w = await world();
    // Switched off at start, through its sidebar switch: the windows read the saved layout.
    const read = await w.settings();
    expect(read.sidebar).toEqual({ ...INBOX_SIDEBAR_DEFAULT, hidden: ["copy-prompt"] });
    expect(read.sidebar_rev).toBe(1);
    expect(w.saved().inboxSidebarConnectOff).toEqual({ at: expect.stringMatching(/^\d{4}-/), rev: 1, first: true });
    expect(read.reveal.sidebar_tip).toBe(true);
    // The person turns it back on: their save, so the sidebar is customized now; the pill stays on.
    expect((await w.post("/api/inbox/settings", { sidebar: INBOX_SIDEBAR_DEFAULT })).status).toBe(200);
    const after = await w.settings();
    expect(after.sidebar).toEqual(INBOX_SIDEBAR_DEFAULT);
    expect(after.reveal.sidebar_tip).toBe(false);
    // A day-zero Inbox (its agents wrote today): the pill stays.
    const dayZero = await world({ days: 0 });
    expect((await dayZero.settings()).sidebar).toBeNull();
  });

  test("never on the first day, or as a Not now; the owner's phone claims it", async () => {
    const dayZero = await world({ days: 0 });
    expect((await dayZero.settings()).reveal.sidebar_tip).toBe(false);
    expect((await dayZero.claim("sidebar_tip", KEY)).show).toBe(false);
    expect(dayZero.saved().inboxReveals?.sidebar_tip).toBeUndefined();

    const tailnet = await world({ tailnet: "owner" });
    expect(tailnet.saved().inboxReveals?.sidebar_tip).toBeUndefined();
    expect(((await (await tailnet.viaTailnet(OWNER, "/api/inbox/reveal", { id: "sidebar_tip", key: KEY })).json()) as Json).show).toBe(true);
    expect(tailnet.saved().inboxReveals.sidebar_tip.shownAt).toMatch(/^\d{4}-/);

    expect((await tailnet.post("/api/inbox/reveal", { id: "sidebar_tip", answer: "not_now" })).status).toBe(422);
  });
});

describe("the Group tip: a band's one-time tooltip, outside the line, stamped once, never on a first-run day", () => {
  const KEY = "band-tip-key-1";

  test("due a day or more after first use; the claim stamps only inboxReveals.band_tip and starts no gap; another window gets no; the same key again yes", async () => {
    const w = await world();
    expect((await w.settings()).reveal.band_tip).toBe(true);
    const lineBefore = (await w.settings()).reveal.next;
    expect((await w.claim("band_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.band_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    // A tooltip the person's own pointer called up: none of the line's stamps move and the line's next stays next.
    expect(saved.lastShownAt).toBeUndefined();
    expect(saved.dayShownAt).toBeUndefined();
    expect((await w.settings()).reveal.next).toBe(lineBefore);
    expect((await w.settings()).reveal.band_tip).toBe(false);
    expect((await w.claim("band_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("band_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.band_tip.shownAt).toBe(saved.band_tip.shownAt);
  });

  test("not on a first-run day; not reported due within a dialog's gap", async () => {
    const fresh = await world({ days: 0 });
    expect((await fresh.settings()).reveal.band_tip).toBe(false);
    expect((await fresh.claim("band_tip", KEY)).show).toBe(false);
    const dialogFirst = await world();
    expect((await dialogFirst.claim("board")).show).toBe(true);
    expect((await dialogFirst.settings()).reveal.band_tip).toBe(false);
  });

  test("a band's menu opened (`used`) retires it on a first-run day and inside a dialog's gap: stamped, never shown, the next day too", async () => {
    const fresh = await world({ days: 0 });
    const used = await fresh.post("/api/inbox/reveal", { id: "band_tip", used: true });
    expect(((await used.json()) as Json).show).toBe(false);
    expect(fresh.saved().inboxReveals.band_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), usedAt: expect.stringMatching(/^\d{4}-/) });
    expect((await fresh.claim("band_tip", KEY)).show).toBe(false);
    const inGap = await world();
    expect((await inGap.claim("board")).show).toBe(true);
    expect(((await (await inGap.post("/api/inbox/reveal", { id: "band_tip", used: true })).json()) as Json).show).toBe(false);
    expect(inGap.saved().inboxReveals.band_tip.usedAt).toMatch(/^\d{4}-/);
    // Stamped already (shown once): nothing moves.
    const shown = await world();
    expect((await shown.claim("band_tip", KEY)).show).toBe(true);
    const stamp = shown.saved().inboxReveals.band_tip;
    await shown.post("/api/inbox/reveal", { id: "band_tip", used: true });
    expect(shown.saved().inboxReveals.band_tip).toEqual(stamp);
    // `used` is the Group tip's alone.
    expect((await shown.post("/api/inbox/reveal", { id: "sidebar_tip", used: true })).status).toBe(422);
  });
});

describe("the Swarm tip: New message's Swarm badge's first-time card, outside the line, stamped once, only while Swarm is on", () => {
  const KEY = "swarm-tip-key-1";

  test("shown on a first-run day too; the claim stamps only inboxReveals.swarm_tip; another window gets no, the same key again yes", async () => {
    const w = await world({ days: 0, config: { experimental: { swarm: true } } });
    const lineBefore = (await w.settings()).reveal.next;
    expect((await w.claim("swarm_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.swarm_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect(saved.lastShownAt).toBeUndefined();
    expect(saved.dayShownAt).toBeUndefined();
    expect((await w.settings()).reveal.next).toBe(lineBefore);
    expect((await w.claim("swarm_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("swarm_tip")).show).toBe(false);
    expect((await w.claim("swarm_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.swarm_tip.shownAt).toBe(saved.swarm_tip.shownAt);
  });

  test("with Swarm off it is refused and nothing is stamped", async () => {
    const w = await world({ days: 0 });
    expect((await w.post("/api/inbox/reveal", { id: "swarm_tip", key: KEY })).status).toBe(422);
    expect(w.saved().inboxReveals?.swarm_tip).toBeUndefined();
  });
});

describe("the Search tip: outside the line, stamped once when shown, never for someone who already searched with quotes", () => {
  const KEY = "search-tip-key-1";

  test("due a day or more after first use; the claim stamps only inboxReveals.search_tip and starts the gap; another window gets no; the same key again yes", async () => {
    const w = await world();
    expect((await w.settings()).reveal.search_tip).toBe(true);
    expect((await w.claim("search_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.search_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect(saved.lastShownAt).toBeUndefined();
    // It starts the 40-minute gap, as the Sidebar tip does: nothing of the line, and no other tip, follows it at once.
    const after = (await w.settings()).reveal;
    expect(after).toMatchObject({ next: null, search_tip: false, sidebar_tip: false });
    expect((await w.claim("board")).show).toBe(false);
    expect((await w.claim("sidebar_tip", "sidebar-key-2")).show).toBe(false);
    expect((await w.claim("search_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("search_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.search_tip.shownAt).toBe(saved.search_tip.shownAt);
  });

  test("not on a first-run day, nor within a dialog's gap (unspent); never once a recent search holds a quote", async () => {
    const fresh = await world({ days: 0 });
    expect((await fresh.settings()).reveal.search_tip).toBe(false);
    expect((await fresh.claim("search_tip", KEY)).show).toBe(false);
    expect(fresh.saved().inboxReveals?.search_tip).toBeUndefined();

    const dialogFirst = await world();
    expect((await dialogFirst.claim("board")).show).toBe(true);
    expect((await dialogFirst.settings()).reveal.search_tip).toBe(false);
    expect((await dialogFirst.claim("search_tip", KEY)).show).toBe(false);
    expect(dialogFirst.saved().inboxReveals?.search_tip).toBeUndefined();

    const quoted = await world();
    expect((await quoted.settings()).reveal.search_tip).toBe(true);
    expect((await quoted.post("/api/inbox/search/recent", { q: "“rate limit” totals" })).status).toBe(200);
    expect((await quoted.settings()).reveal.search_tip).toBe(false);
    expect((await quoted.claim("search_tip", KEY)).show).toBe(false);
    expect(quoted.saved().inboxReveals?.search_tip).toBeUndefined();
  });
});

describe("the message rail tip: outside the line, stamped once when shown, never for someone who hid the rail", () => {
  const KEY = "ticks-tip-key-1";

  test("due a day or more after first use; the claim stamps only inboxReveals.ticks_tip and starts the gap; another window gets no; the same key again yes", async () => {
    const w = await world();
    expect((await w.settings()).reveal.ticks_tip).toBe(true);
    expect((await w.claim("ticks_tip", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.ticks_tip).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect(saved.lastShownAt).toBeUndefined();
    const after = (await w.settings()).reveal;
    expect(after).toMatchObject({ next: null, ticks_tip: false, sidebar_tip: false, search_tip: false });
    expect((await w.claim("board")).show).toBe(false);
    expect((await w.claim("ticks_tip", "another-key-22")).show).toBe(false);
    expect((await w.claim("ticks_tip", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip.shownAt).toBe(saved.ticks_tip.shownAt);
  });

  test("shown means seen: a held claim leaves it due (a reload before the card was seen); seen stamps it and starts the gap; another window waits", async () => {
    const w = await world();
    const step = async (key: string, s: "hold" | "keep" | "seen") => ((await (await w.post("/api/inbox/reveal", { id: "ticks_tip", key, step: s })).json()) as { show: boolean }).show;
    expect(await step(KEY, "hold")).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip).toEqual({ holds: 1, heldKey: KEY, heldAt: expect.stringMatching(/^\d{4}-/) });
    // The window reloads before the card was seen: still due, the same tab's key is shown it again, another window not.
    expect((await w.settings()).reveal.ticks_tip).toBe(true);
    expect(await step(KEY, "hold")).toBe(true);
    expect(await step("another-key-22", "hold")).toBe(false);
    expect(await step("another-key-22", "keep")).toBe(false);
    expect(await step("another-key-22", "seen")).toBe(false);
    // The card still up, its hold renewed: not another drawing.
    expect(await step(KEY, "keep")).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip.holds).toBe(2);
    // Seen: shown for good, and the other tips wait out the gap.
    expect(await step(KEY, "seen")).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip).toEqual({ holds: 2, shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect((await w.settings()).reveal).toMatchObject({ ticks_tip: false, sidebar_tip: false, search_tip: false });
    expect(await step(KEY, "hold")).toBe(false);
    // `step` belongs to the rail and Sidebar tips, with a key.
    expect((await w.post("/api/inbox/reveal", { id: "ticks_tip", step: "hold" })).status).toBe(422);
    expect((await w.post("/api/inbox/reveal", { id: "ticks_tip", key: KEY, step: "again" })).status).toBe(422);
    expect((await w.post("/api/inbox/reveal", { id: "search_tip", key: KEY, step: "seen" })).status).toBe(422);
  });

  test("left unseen again and again: the third drawing is stamped as shown at its claim and starts the gap", async () => {
    const w = await world();
    const hold = async () => ((await (await w.post("/api/inbox/reveal", { id: "ticks_tip", key: KEY, step: "hold" })).json()) as { show: boolean }).show;
    expect(await hold()).toBe(true);
    expect(await hold()).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip.shownAt).toBeUndefined();
    expect(await hold()).toBe(true);
    expect(w.saved().inboxReveals.ticks_tip).toEqual({ holds: 3, shownAt: expect.stringMatching(/^\d{4}-/), key: KEY });
    expect((await w.settings()).reveal).toMatchObject({ ticks_tip: false, sidebar_tip: false });
    expect(await hold()).toBe(false);
  });

  test("not on a first-run day, nor within a dialog's gap (unspent), nor once the person hid the rail", async () => {
    const fresh = await world({ days: 0 });
    expect((await fresh.settings()).reveal.ticks_tip).toBe(false);
    expect((await fresh.claim("ticks_tip", KEY)).show).toBe(false);
    expect(fresh.saved().inboxReveals?.ticks_tip).toBeUndefined();

    const dialogFirst = await world();
    expect((await dialogFirst.claim("board")).show).toBe(true);
    expect((await dialogFirst.settings()).reveal.ticks_tip).toBe(false);
    expect((await dialogFirst.claim("ticks_tip", KEY)).show).toBe(false);
    expect(dialogFirst.saved().inboxReveals?.ticks_tip).toBeUndefined();

    const hid = await world();
    const before = (await hid.settings()).reveal;
    expect(before.ticks_tip).toBe(true);
    expect((await hid.post("/api/inbox/settings", { thread_ticks: { on: false } })).status).toBe(200);
    expect((await hid.settings()).reveal.ticks_tip).toBe(false);
    expect((await hid.claim("ticks_tip", KEY)).show).toBe(false);
    // The hide is kept as its own mark, never as a show (a show would start every other tip's gap).
    expect(hid.saved().inboxReveals?.ticks_tip).toEqual({ hiddenAt: expect.stringMatching(/^\d{4}-/) });
  });

  test("a rail hidden before the tip came, then shown again, never brings the tip; the other tips keep their turn", async () => {
    const w = await world();
    const before = (await w.settings()).reveal;
    expect(before.ticks_tip).toBe(true);
    expect((await w.post("/api/inbox/settings", { thread_ticks: { on: false } })).status).toBe(200);
    expect((await w.post("/api/inbox/settings", { thread_ticks: { on: true } })).status).toBe(200);
    expect(w.saved().inboxThreadTicks).toBe(true);
    const after = (await w.settings()).reveal;
    expect(after.ticks_tip).toBe(false);
    expect(after.search_tip).toBe(before.search_tip);
    expect(after.sidebar_tip).toBe(before.sidebar_tip);
    expect((await w.claim("ticks_tip", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.ticks_tip.shownAt).toBeUndefined();
  });
});

describe('"Update Claude Code to use the Inbox" (old_claude_code): an alert outside the line, once, only in this computer\'s window', () => {
  // Below the mod's floor (CLAUDE_CODE_MOD_MIN_VERSION, 2.1.287).
  const OLD = "2.1.280 (Claude Code)";
  const KEY = "old-claude-code-key-1";
  const TICKS = { shownAt: new Date(Date.now() - 3 * DAY).toISOString(), key: "ticks-tip-key-1" };
  const agents = async (w: Awaited<ReturnType<typeof world>>) => (await (await fetch(`${w.base}/api/inbox/agents`)).json()) as Json;

  test("past the start grace: due here; the claim stamps it once and keeps the other stamps; a second window and the owner's phone get no, and the phone is never told", async () => {
    const w = await world({ tailnet: "owner", claudeCode: OLD, upMs: OLD_CLAUDE_CODE_GRACE_MS + 60_000, config: { inboxReveals: { ticks_tip: TICKS } } });
    // The owner's phone (another device, over the tailnet): never told, and its claim spends nothing.
    const phone = (await (await w.viaTailnet(OWNER, "/api/inbox/agents")).json()) as Json;
    expect(phone.old_claude_code).toBeNull();
    expect(phone.old_claude_code_in_ms).toBeNull();
    expect(((await (await w.viaTailnet(OWNER, "/api/inbox/reveal", { id: "old_claude_code", key: "phone-key-1234" })).json()) as Json).show).toBe(false);
    expect(w.saved().inboxReveals.old_claude_code).toBeUndefined();
    // This computer's window: due, with the version found.
    const here = await agents(w);
    expect(here.old_claude_code).toEqual({ version: "2.1.280" });
    expect(here.old_claude_code_in_ms).toBeNull();
    const lineBefore = (await w.settings()).reveal.next;
    expect((await w.claim("old_claude_code", KEY)).show).toBe(true);
    const saved = w.saved().inboxReveals;
    expect(saved.old_claude_code).toEqual({ shownAt: expect.stringMatching(/^\d{4}-/), key: KEY, version: "2.1.280" });
    expect(saved.ticks_tip).toEqual(TICKS);
    expect(saved.view_choice.shownAt).toMatch(/^\d{4}-/);
    // Not a dialog of the line: none of the line's own stamps move, but it starts the 40-minute gap.
    expect(saved.dayShownAt).toBeUndefined();
    expect(saved.lastShownAt).toBeUndefined();
    expect(lineBefore).toBe("board");
    const after = (await w.settings()).reveal;
    expect(after.next).toBeNull();
    expect(after.again_in).toBeGreaterThan(39 * 60_000);
    // Another window (its own key, or none): no. The same page's retry after a lost answer: yes, with no second write.
    expect((await w.claim("old_claude_code", "another-key-22")).show).toBe(false);
    expect((await w.claim("old_claude_code")).show).toBe(false);
    expect((await w.claim("old_claude_code", KEY)).show).toBe(true);
    expect(w.saved().inboxReveals.old_claude_code).toEqual(saved.old_claude_code);
    expect((await agents(w)).old_claude_code).toBeNull();
  });

  test("inside the start grace (just after an update or a restart): not due, the read says when it ends, and a claim spends nothing", async () => {
    const w = await world({ claudeCode: OLD });
    const here = await agents(w);
    expect(here.old_claude_code).toBeNull();
    expect(here.old_claude_code_in_ms).toBeGreaterThan(0);
    expect(here.old_claude_code_in_ms).toBeLessThanOrEqual(OLD_CLAUDE_CODE_GRACE_MS);
    expect((await w.claim("old_claude_code", KEY)).show).toBe(false);
    expect(w.saved().inboxReveals.old_claude_code).toBeUndefined();
  });
});

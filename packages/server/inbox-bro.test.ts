/**
 * How agents write to you (it replaced Bro mode, the owner, 2026-12-08) on a real Inbox in a temp data dir: the text in
 * the tool list, Bro mode's old switch migrated, and its one-time offer gone.
 *
 * What regresses: someone who never touched it losing the default; Bro mode turned off coming back on; off changing a
 * byte of what an agent reads; the text reaching anything but send_message's `body` (and its `_meta`); a change needing
 * a restart; the old `bro` switch or its offer coming back.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxAgentTool, inboxBodyWithStyle, INBOX_BRO_LINE, INBOX_WRITING_STYLE_META_KEY, parseInboxToolList } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { SEND_BODY_DESCRIPTION } from "./inbox-mcp";
import { savedConfig } from "../../tests/helpers/saved-config";

const DAY = 24 * 3_600_000;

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

type Json = Record<string, any>;

interface WorldOptions {
  config?: Record<string, unknown>;
  version?: string;
  /** Days since first use (default 3: past the offer's two days). */
  firstUseDays?: number;
  /** Threads the person read, each with an agent message on one of the last two days (default 0). */
  read?: number;
  /** The reads all on one day (heavy use needs two or more). */
  oneDay?: boolean;
}

/** An Inbox with Snooze and the rest of the line behind the person, so only Bro mode can be next. */
async function world(options: WorldOptions = {}) {
  // The view choice (reveals.ts `view_choice`: five threads, no tenure, `ahead`) shown 3 days ago, merged into any
  // `inboxReveals` a case brings: with these worlds' threads it would otherwise be next where Bro mode is not.
  const { inboxReveals, ...config } = options.config ?? {};
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-bro-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  for (const name of ["PLANNOTATOR_INBOX_TAILSCALE", "PLANNOTATOR_URL_HOST", "PLANNOTATOR_UPDATE_CHECK"]) setEnv(name, undefined);
  writeFileSync(
    join(dataDir, "config.json"),
    JSON.stringify({
      updateCheck: false,
      inboxBoard: false,
      inboxSteps: false,
      inboxCodeReview: false,
      inboxSnoozeIntro: { firstUseAt: new Date(Date.now() - (options.firstUseDays ?? 3) * DAY).toISOString(), snoozedAt: new Date(Date.now() - 3 * DAY).toISOString() },
      // The update-day dialogs (sound, list options, voice) come first in the line: settled here (a fresh install's marks).
      inboxSound: { dialogShownFor: options.version ?? "0.30.0" },
      inboxListIntro: { shownAt: new Date(Date.now() - 3 * DAY).toISOString(), version: 2 },
      inboxVoiceIntro: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() },
      // The "themes" dialog (after the tab icon dialog, ahead of the offers): settled, as for someone on another theme.
      inboxThemeChooser: { notNeededAt: "2026-10-01T10:00:00.000Z" },
      prompts: { inbox: { rules: "Keep messages short." } },
      // Personal agents (after Snooze in the line): settled by OpenClaw's Inbox tool turned on.
      inboxTool: { openclaw: true },
      // Priority (after Snooze in the line): settled by a thread once added to Priority.
      inboxPriorityIntro: { usedAt: new Date(Date.now() - 3 * DAY).toISOString() },
      // Work and decisions' offer (`thread_pane`, two days' tenure, `ahead`): shown 3 days ago too, as the view choice.
      inboxReveals: { inboxes: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, list_default: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, view_choice: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, thread_pane: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, simple_intro: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, smart_suggest: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, deep_inbox: { shownAt: new Date(Date.now() - 3 * DAY).toISOString() }, ...(inboxReveals as Record<string, unknown> | undefined) },
      ...config,
    }),
  );
  // What the person read: heavy use counts the dates of the agent messages they looked at.
  let clock = new Date();
  const store = InboxStore.open(dataDir, { now: () => clock });
  const project = store.ensureProject({ name: "docs", root: join(root, "docs") });
  for (let i = 0; i < (options.read ?? 0); i++) {
    clock = new Date(Date.now() - (options.oneDay || i % 2 === 0 ? 1 : 2) * DAY);
    const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: `ses_${i}`, name: "Claude Code" }, body: `Update ${i}.` }).message;
    store.markSeen(thread.id);
  }
  const home = join(root, "home");
  mkdirSync(home);
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    version: options.version ?? "0.30.0",
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: {} }),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const settings = async () => (await (await fetch(`${base}/api/inbox/settings?store=0`)).json()) as Json;
  const next = async () => (await settings()).reveal.next as string | null;
  const claim = async (key?: string) => (await (await post("/api/inbox/reveal", { id: "bro", ...(key ? { key } : {}) })).json()) as Json;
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
    return (JSON.parse(data ? data.slice(5) : text) as { result: Json }).result;
  };
  /** Every word an agent gets at session start, and the raw `body` fields of the Inbox's list and of the agent tool. */
  const agent = async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const list = await rpc("tools/list", {});
    const tool = inboxAgentTool(parseInboxToolList(list))!;
    const send = (list.tools as Json[]).find((entry) => entry.name === "send_message")!;
    // Every word an agent reads: `_meta` (never shown to an agent) apart, as `meta`.
    const words = { ...list, tools: (list.tools as Json[]).map(({ _meta, ...rest }) => rest) };
    return {
      meta: send._meta as Json | undefined,
      text: JSON.stringify({ instructions: init.instructions, list: words, tool }),
      body: (list.tools as Json[]).find((entry) => entry.name === "send_message")!.inputSchema.properties.body.description as string,
      toolBody: (tool.inputSchema.properties as Json).body.description as string,
    };
  };
  return { post, settings, next, claim, saved, agent };
}

describe("the writing style (it replaced Bro mode)", () => {
  test("never touched: the default sentence once in send_message's body and once in the agent tool's, no `_meta`, nowhere else", async () => {
    const off = await (await world({ config: { inboxWritingStyle: "" } })).agent();
    expect(off.body).toBe(SEND_BODY_DESCRIPTION);
    expect(off.meta).toBeUndefined();
    expect(off.text).not.toContain(INBOX_BRO_LINE);

    const unset = await (await world()).agent();
    expect(unset.body).toBe(inboxBodyWithStyle(SEND_BODY_DESCRIPTION, INBOX_BRO_LINE));
    expect(unset.toolBody.split(INBOX_BRO_LINE).length - 1).toBe(1);
    // The default sentence is known by itself: a default install lists send_message as Bro mode on did, no `_meta`.
    expect(unset.meta).toBeUndefined();
    // Once in the list's `body` and once in the agent tool's; with those two taken out the text is off's.
    expect(unset.text.split(INBOX_BRO_LINE).length - 1).toBe(2);
    expect(unset.text.replaceAll(`${INBOX_BRO_LINE} `, "")).toBe(off.text);
  });

  test("Bro mode on stays on; Bro mode turned off stays off (byte-equal to the off field)", async () => {
    expect((await (await world({ config: { inboxBro: true } })).agent()).body).toBe(inboxBodyWithStyle(SEND_BODY_DESCRIPTION, INBOX_BRO_LINE));
    const broOff = await (await world({ config: { inboxBro: false } })).agent();
    expect(broOff.text).toBe((await (await world({ config: { inboxWritingStyle: "" } })).agent()).text);
  });

  test("the person's text: in the next tool list with no restart, once, cleaned, in the agent tool too; cleared, off", async () => {
    const w = await world();
    const save = (writing_style: string | null) => w.post("/api/inbox/settings", { prompts: { writing_style } });
    expect((await save("Lead with the answer.\n\n## Then the details.")).status).toBe(200);
    const custom = await w.agent();
    expect(custom.body).toBe(inboxBodyWithStyle(SEND_BODY_DESCRIPTION, "Lead with the answer. ## Then the details."));
    expect(custom.toolBody).toContain("The message, markdown. Lead with the answer. ## Then the details. ");
    expect(custom.text).not.toContain(INBOX_BRO_LINE);
    expect(custom.meta).toEqual({ [INBOX_WRITING_STYLE_META_KEY]: "Lead with the answer. ## Then the details." });
    expect((await save("")).status).toBe(200);
    const cleared = await w.agent();
    expect(cleared.body).toBe(SEND_BODY_DESCRIPTION);
    expect(cleared.meta).toBeUndefined();
    expect((await save(null)).status).toBe(200);
    const back = await w.agent();
    expect(back.body).toBe(inboxBodyWithStyle(SEND_BODY_DESCRIPTION, INBOX_BRO_LINE));
    expect(back.meta).toBeUndefined();
  });

  test("Bro mode's old switch is gone: no `bro` in the settings, a `bro` save refused, no capability", async () => {
    const w = await world();
    expect((await w.settings()).bro).toBeUndefined();
    expect((await w.post("/api/inbox/settings", { bro: { on: true } })).status).toBe(422);
    expect(w.saved().inboxBro).toBeUndefined();
  });
});

/** Heavy use (approval "inbox-one-time-dialogs"): 10 threads read in the last 7 days, on 2 days. */
const HEAVY = { read: 10 } as const;

describe("the offer", () => {
  test("a dev build never meets it", async () => {
    const dev = await world({ ...HEAVY, version: "0.0.0-dev" });
    expect(await dev.next()).toBeNull();
    expect((await dev.claim()).show).toBe(false);
  });

  // Off since the writing style replaced Bro mode (reveals.ts `BRO_OFFER_SHOWN`: the entry is off in the queue, so the
  // server never opens or claims it).
  for (const [name, options] of [
    ["heavy use, Bro mode never decided", HEAVY],
    ["heavy use, Bro mode on", { ...HEAVY, config: { inboxBro: true } }],
    ["heavy use, Bro mode off", { ...HEAVY, config: { inboxBro: false } }],
  ] as const) {
    test(`never for ${name}: not next, a claim shows nothing and stamps nothing`, async () => {
      const w = await world(options);
      expect(await w.next()).toBeNull();
      expect((await w.claim("key-one-1")).show).toBe(false);
      expect(w.saved().inboxReveals?.bro).toBeUndefined();
    });
  }
});

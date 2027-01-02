/**
 * Settings → Prompts on a running Inbox (#2194): `GET /api/inbox/settings`
 * carries `prompts`, and `POST { prompts: { inbox } }` writes only
 * config.json `prompts.inbox` (a string sets a key, null deletes it, every
 * other key kept), refuses text over the cap with 422, and answers to the
 * window's usual guards.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPromptsSettings } from "@plannotator/core/inbox-types";
import {
  INBOX_BACKGROUND_PROMPT_DEFAULT,
  INBOX_BACKGROUND_PROMPT_MAX,
  INBOX_BRO_LINE,
  INBOX_REMINDER_MAX_CHARS,
  INBOX_REMINDER_TEXT,
  INBOX_REMINDER_TEXT_NO_WAKE,
} from "@plannotator/shared/inbox/connection";
import { INBOX_WRITING_STYLE_MAX } from "@plannotator/shared/inbox/writing-style";
import { DEFAULT_PLAN_APPROVED_PROMPT, DEFAULT_REVIEW_DENIED_SUFFIX } from "@plannotator/shared/prompts";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { addInboxNote, INBOX_NOTE_BLOCK, inboxNoteBlockWith } from "./inbox-agent-notes";

const roots: string[] = [];
const servers: InboxServer[] = [];
let previousDataDir: string | undefined;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (previousDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = previousDataDir;
});

/** A scratch data dir with this config.json (none for undefined); loadConfig reads it through the env. */
async function world(config?: unknown): Promise<{ server: InboxServer; dataDir: string; onDisk: () => any }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-prompts-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  if (config !== undefined) writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  return { server, dataDir, onDisk: () => JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) };
}

async function read(server: InboxServer): Promise<InboxPromptsSettings> {
  return ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/settings`)).json()) as { prompts: InboxPromptsSettings }).prompts;
}

function post(server: InboxServer, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}/api/inbox/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("Settings → Prompts", () => {
  test("with no prompts in config.json: the defaults, nothing custom, and twelve read-only prompts", async () => {
    const { server } = await world();
    const prompts = await read(server);
    expect(prompts.reminder).toEqual({
      shared: null,
      runtimes: { "claude-code": null, pi: null, opencode: null },
      defaults: { wake: INBOX_REMINDER_TEXT, no_wake: INBOX_REMINDER_TEXT_NO_WAKE },
      max: INBOX_REMINDER_MAX_CHARS,
      on: prompts.reminder.on,
      wakes: { "claude-code": true, pi: true, opencode: true },
      over: { shared: null, runtimes: { "claude-code": null, pi: null, opencode: null } },
    });
    expect(prompts.others.map((item) => item.key)).toEqual([
      "prompts.plan.approved",
      "prompts.plan.approvedWithNotes",
      "prompts.plan.autoApproved",
      "prompts.plan.denied",
      "prompts.plan.answered",
      "prompts.review.approved",
      "prompts.review.approvedWithNotes",
      "prompts.review.denied",
      "prompts.annotate.fileFeedback",
      "prompts.annotate.messageFeedback",
      "prompts.annotate.approved",
      "prompts.annotate.approvedWithNotes",
    ]);
    expect(prompts.others.every((item) => !item.custom && item.text === item.default && item.runtimes.length === 0)).toBe(true);
    const approved = prompts.others[0]!;
    expect([approved.text, approved.note, approved.group_label]).toEqual([DEFAULT_PLAN_APPROVED_PROMPT, "OpenCode has a shorter default.", "Plan"]);
    expect(prompts.others[7]!.default).toBe(DEFAULT_REVIEW_DENIED_SUFFIX.replace(/^\n+/, ""));
  });

  test("the other prompts read config.json: shared text, and the agents with their own", async () => {
    const { server } = await world({ prompts: { review: { denied: "Check each finding.", runtimes: { pi: { approved: "Pi ok." } } } } });
    const others = (await read(server)).others;
    const denied = others.find((item) => item.key === "prompts.review.denied")!;
    expect([denied.text, denied.custom]).toEqual(["Check each finding.", true]);
    const approved = others.find((item) => item.key === "prompts.review.approved")!;
    expect([approved.custom, approved.runtimes]).toEqual([true, ["pi"]]);
  });

  test("a save writes only prompts.inbox, one key at a time; null and blank delete; every other key is kept", async () => {
    const { server, onDisk } = await world({
      displayName: "Ann",
      inboxReminder: { opencode: false },
      prompts: { review: { denied: "Keep me.", runtimes: { pi: { approved: "Pi ok." } } } },
    });
    const ok = (response: Response) => {
      expect(response.status).toBe(200);
      return response.json() as Promise<{ prompts: InboxPromptsSettings }>;
    };
    let answer = await ok(await post(server, { serverSession: server.serverSession, prompts: { inbox: { reminder: "Shared line." } } }));
    expect(answer.prompts.reminder.shared).toBe("Shared line.");
    expect(answer.prompts.reminder.on.opencode).toBe(false);
    answer = await ok(await post(server, { serverSession: server.serverSession, prompts: { inbox: { runtimes: { pi: { reminder: "Pi line." } } } } }));
    expect(answer.prompts.reminder.runtimes).toEqual({ "claude-code": null, pi: "Pi line.", opencode: null });
    expect(answer.prompts.reminder.shared).toBe("Shared line.");
    expect(onDisk()).toEqual({
      displayName: "Ann",
      inboxReminder: { opencode: false },
      prompts: {
        review: { denied: "Keep me.", runtimes: { pi: { approved: "Pi ok." } } },
        inbox: { reminder: "Shared line.", runtimes: { pi: { reminder: "Pi line." } } },
      },
    });
    // Reset to default (null) and Use shared (a blank string reads as null) delete their keys, and the emptied entries go.
    await ok(await post(server, { serverSession: server.serverSession, prompts: { inbox: { reminder: null } } }));
    expect(onDisk().prompts.inbox).toEqual({ runtimes: { pi: { reminder: "Pi line." } } });
    await ok(await post(server, { serverSession: server.serverSession, prompts: { inbox: { runtimes: { pi: { reminder: "   " } } } } }));
    expect(onDisk()).toEqual({ displayName: "Ann", inboxReminder: { opencode: false }, prompts: { review: { denied: "Keep me.", runtimes: { pi: { approved: "Pi ok." } } } } });
    expect((await read(server)).reminder.runtimes.pi).toBeNull();
  });

  test("text at the cap saves; one character over is refused with 422 and nothing is written", async () => {
    const { server, onDisk, dataDir } = await world({ theme: { mode: "dark" } });
    const atCap = "x".repeat(INBOX_REMINDER_MAX_CHARS);
    const over = await post(server, { serverSession: server.serverSession, prompts: { inbox: { reminder: `${atCap}y` } } });
    expect(over.status).toBe(422);
    expect(((await over.json()) as { field: string }).field).toBe("prompts.inbox.reminder");
    // A refused part saves nothing, the valid parts beside it included.
    const mixed = await post(server, { serverSession: server.serverSession, text_size: 13, prompts: { inbox: { runtimes: { pi: { reminder: `${atCap}y` } } } } });
    expect(mixed.status).toBe(422);
    expect(onDisk()).toEqual({ theme: { mode: "dark" } });
    const saved = await post(server, { serverSession: server.serverSession, prompts: { inbox: { reminder: atCap } } });
    expect(saved.status).toBe(200);
    expect(onDisk().prompts.inbox.reminder).toBe(atCap);
    // Text over the cap put in config.json by hand is ignored on read: the page shows the default.
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ prompts: { inbox: { reminder: `${atCap}y` } } }));
    expect((await read(server)).reminder.shared).toBeNull();
  });

  test("text over the cap written into config.json by hand: reported as `over` (its length), so the page can say it is ignored", async () => {
    const long = "y".repeat(INBOX_REMINDER_MAX_CHARS + 72);
    const { server } = await world({ prompts: { inbox: { reminder: long, runtimes: { pi: { reminder: long }, opencode: { reminder: "OC." } } } } });
    const reminder = (await read(server)).reminder;
    expect([reminder.shared, reminder.runtimes.pi, reminder.runtimes.opencode]).toEqual([null, null, "OC."]);
    expect(reminder.over).toEqual({ shared: INBOX_REMINDER_MAX_CHARS + 72, runtimes: { "claude-code": null, pi: INBOX_REMINDER_MAX_CHARS + 72, opencode: null } });
    // Reset to default deletes it like any other text.
    const reset = await post(server, { serverSession: server.serverSession, prompts: { inbox: { reminder: null, runtimes: { pi: { reminder: null } } } } });
    expect(((await reset.json()) as { prompts: InboxPromptsSettings }).prompts.reminder.over).toEqual({ shared: null, runtimes: { "claude-code": null, pi: null, opencode: null } });
  });

  test("OpenCode 1 (its config's `plugin` list): `wakes.opencode` is false, so the page shows it the no-wake default", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-prompts-oc1-")));
    roots.push(root);
    const home = join(root, "home");
    const opencodeDir = join(root, "opencode");
    mkdirSync(home, { recursive: true });
    mkdirSync(opencodeDir, { recursive: true });
    writeFileSync(join(opencodeDir, "opencode.json"), JSON.stringify({ plugin: [] }));
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    const server = await startInboxServer({
      dataDir,
      agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "", OPENCODE_CONFIG_DIR: opencodeDir } }),
    });
    servers.push(server);
    expect((await read(server)).reminder.wakes).toEqual({ "claude-code": true, pi: true, opencode: false });
    writeFileSync(join(opencodeDir, "opencode.json"), JSON.stringify({ plugins: [] }));
    expect((await read(server)).reminder.wakes).toEqual({ "claude-code": true, pi: true, opencode: true });
  });

  test("Guided reviews: the one guide-instructions.md file the review UI edits; set, read back, capped, deleted, config.json untouched", async () => {
    const { server, dataDir, onDisk } = await world({ displayName: "Ann" });
    const file = join(dataDir, "guide-instructions.md");
    expect((await read(server)).guide).toEqual({ text: null, max: 12000 });
    const saved = await post(server, { serverSession: server.serverSession, prompts: { guide: "Start with the riskiest change." } });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { prompts: InboxPromptsSettings }).prompts.guide?.text).toBe("Start with the riskiest change.");
    expect(readFileSync(file, "utf8")).toBe("Start with the riskiest change.\n");
    // Written by the review UI's route, read here.
    writeFileSync(file, "Call the tenant a workspace.\n");
    expect((await read(server)).guide?.text).toBe("Call the tenant a workspace.");
    const over = await post(server, { serverSession: server.serverSession, prompts: { guide: "x".repeat(12001) } });
    expect([over.status, ((await over.json()) as { field: string }).field]).toEqual([422, "prompts.guide"]);
    expect(readFileSync(file, "utf8")).toBe("Call the tenant a workspace.\n");
    expect((await post(server, { serverSession: server.serverSession, prompts: { guide: null } })).status).toBe(200);
    expect(existsSync(file)).toBe(false);
    expect(onDisk()).toEqual({ displayName: "Ann" });
  });

  test("a malformed change is refused before anything is written", async () => {
    const { server, onDisk } = await world({ displayName: "Ann" });
    const bodies: unknown[] = [
      null,
      "text",
      { review: { denied: "no" } },
      {},
      { guide: 5 },
      { writing_style: 5 },
      { writing_style: ["x"] },
      { inbox: {} },
      { inbox: { reminder: 5 } },
      { inbox: { other: "x" } },
      { inbox: { runtimes: { codex: { reminder: "x" } } } },
      { inbox: { runtimes: { pi: "x" } } },
      { inbox: { runtimes: { pi: { reminder: "x", extra: 1 } } } },
      { inbox: { runtimes: {} } },
    ];
    for (const prompts of bodies) {
      const response = await post(server, { serverSession: server.serverSession, prompts });
      expect([JSON.stringify(prompts), response.status]).toEqual([JSON.stringify(prompts), 422]);
    }
    expect(onDisk()).toEqual({ displayName: "Ann" });
  });

  test("another site's page and a stale tab write nothing", async () => {
    const { server, onDisk } = await world({ displayName: "Ann" });
    const change = { prompts: { inbox: { reminder: "Mine." } } };
    const cross = await post(server, change, { Origin: "https://evil.example" });
    expect([cross.status, ((await cross.json()) as { code: string }).code]).toEqual([403, "cross_origin"]);
    const crossSite = await post(server, change, { "Sec-Fetch-Site": "same-site" });
    expect(crossSite.status).toBe(403);
    const stale = await post(server, { ...change, serverSession: "not-this-one" });
    expect(stale.status).toBe(409);
    expect(onDisk()).toEqual({ displayName: "Ann" });
  });

  test("how agents write to you: the default until set, the person's text cleaned, '' off, null back to the default, over the cap refused", async () => {
    const { server, onDisk } = await world({ displayName: "Ann", inboxBro: false });
    const ok = (response: Response) => {
      expect(response.status).toBe(200);
      return response.json() as Promise<{ prompts: InboxPromptsSettings }>;
    };
    // Bro mode turned off on purpose: off, and the person's own choice.
    expect((await read(server)).writing_style).toEqual({ text: "", own: true, default: INBOX_BRO_LINE, max: INBOX_WRITING_STYLE_MAX });
    const saved = await ok(await post(server, { serverSession: server.serverSession, prompts: { writing_style: "  Short answers.\n\n# Lead with the result.  " } }));
    expect(saved.prompts.writing_style!.text).toBe("Short answers. # Lead with the result.");
    expect(onDisk().inboxWritingStyle).toBe("Short answers. # Lead with the result.");
    await ok(await post(server, { serverSession: server.serverSession, prompts: { writing_style: "" } }));
    expect([onDisk().inboxWritingStyle, (await read(server)).writing_style!.text]).toEqual(["", ""]);
    const over = await post(server, { serverSession: server.serverSession, prompts: { writing_style: "x".repeat(INBOX_WRITING_STYLE_MAX + 1) } });
    expect(over.status).toBe(422);
    expect(onDisk().inboxWritingStyle).toBe("");
    // Back to the default forgets Bro mode's old off too, so the default is on.
    await ok(await post(server, { serverSession: server.serverSession, prompts: { writing_style: null } }));
    expect(onDisk()).toEqual({ displayName: "Ann" });
    expect((await read(server)).writing_style).toEqual({ text: INBOX_BRO_LINE, own: false, default: INBOX_BRO_LINE, max: INBOX_WRITING_STYLE_MAX });
    // Another site's page writes nothing.
    const cross = await post(server, { prompts: { writing_style: "Mine." } }, { Origin: "https://evil.example" });
    expect(cross.status).toBe(403);
    expect(onDisk()).toEqual({ displayName: "Ann" });
  });

  test("rules save beside the reminder, an agent's own beside its reminder; Back to default deletes only the rules", async () => {
    const { server, onDisk } = await world({ prompts: { inbox: { reminder: "Shared line.", runtimes: { pi: { reminder: "Pi line." } } } } });
    const save = async (inbox: unknown) => {
      const response = await post(server, { serverSession: server.serverSession, prompts: { inbox } });
      expect(response.status).toBe(200);
      return ((await response.json()) as { prompts: InboxPromptsSettings }).prompts;
    };
    let prompts = await save({ rules: "Only message me when you are blocked or done." });
    prompts = await save({ runtimes: { pi: { rules: "Keep messages under 10 lines." } } });
    expect(prompts.rules?.shared).toBe("Only message me when you are blocked or done.");
    expect(prompts.rules?.runtimes).toEqual({ "claude-code": null, pi: "Keep messages under 10 lines.", opencode: null });
    expect(onDisk().prompts.inbox).toEqual({
      reminder: "Shared line.",
      rules: "Only message me when you are blocked or done.",
      runtimes: { pi: { reminder: "Pi line.", rules: "Keep messages under 10 lines." } },
    });
    await save({ rules: null });
    await save({ runtimes: { pi: { rules: null } } });
    expect(onDisk().prompts.inbox).toEqual({ reminder: "Shared line.", runtimes: { pi: { reminder: "Pi line." } } });
  });

  test("no length refuses rules: past the room they follow, and past the reminder's own cap, they are saved", async () => {
    const { server, onDisk } = await world({ displayName: "Ann" });
    const over = await post(server, { serverSession: server.serverSession, prompts: { inbox: { rules: "r".repeat(10_000) } } });
    expect(over.status).toBe(200);
    const long = await post(server, { serverSession: server.serverSession, prompts: { inbox: { runtimes: { pi: { rules: "p".repeat(20_000) } } } } });
    expect(long.status).toBe(200);
    expect(onDisk().prompts.inbox).toEqual({ rules: "r".repeat(10_000), runtimes: { pi: { rules: "p".repeat(20_000) } } });
  });

  test("rules.saved_by lists who saved the rules still there; a Settings edit that takes one out drops its record", async () => {
    const ada = { text: "Ship on Fridays.", session: "ses-ada", host: "codex", at: "2026-12-14T09:00:00.000Z" };
    const gone = { text: "Merge when green.", session: "ses-bob", host: "claude-code", at: "2026-12-14T08:00:00.000Z" };
    const { server, onDisk } = await world({ prompts: { inbox: { rules: "Be brief.\nShip on Fridays." } }, inboxRulesSavedBy: [ada, gone] });
    expect((await read(server)).rules!.saved_by).toEqual([ada]);
    await post(server, { serverSession: server.serverSession, prompts: { inbox: { remove_rule: "Ship on Fridays." } } });
    expect((await read(server)).rules!.saved_by).toEqual([]);
    expect(onDisk().inboxRulesSavedBy).toEqual([]);
  });

  test("remove_rule takes one rule out of every list that holds it, as the lists are when it lands", async () => {
    const { server, onDisk } = await world({ prompts: { inbox: { rules: "Be brief.\nMerge when green.", runtimes: { pi: { rules: "Pi only.\nMerge when green." } } } } });
    // An agent's rule saved after the window last read the lists.
    await post(server, { serverSession: server.serverSession, prompts: { inbox: { rules: "Be brief.\nMerge when green.\nShip on Fridays." } } });
    const removed = await post(server, { serverSession: server.serverSession, prompts: { inbox: { remove_rule: "Merge when green." } } });
    expect(removed.status).toBe(200);
    expect(onDisk().prompts.inbox).toEqual({ rules: "Be brief.\nShip on Fridays.", runtimes: { pi: { rules: "Pi only." } } });
    // Removed already (another window, a linked machine): 200, the lists as they are, no error for the window to show.
    const again = await post(server, { serverSession: server.serverSession, prompts: { inbox: { remove_rule: "Merge when green." } } });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { prompts: InboxPromptsSettings }).prompts.rules).toMatchObject({ shared: "Be brief.\nShip on Fridays.", runtimes: { pi: "Pi only." } });
    expect(onDisk().prompts.inbox).toEqual({ rules: "Be brief.\nShip on Fridays.", runtimes: { pi: { rules: "Pi only." } } });
  });

  test("replace_rule rewords one saved rule as one line and its answer still names who saved it; blank words are refused", async () => {
    const ada = { text: "Ship on Fridays.", session: "ses-ada", host: "codex", at: "2026-12-14T09:00:00.000Z" };
    const { server, onDisk } = await world({ prompts: { inbox: { rules: "Be brief.\nShip on Fridays." } }, inboxRulesSavedBy: [ada] });
    const put = (replace_rule: unknown) => post(server, { serverSession: server.serverSession, prompts: { inbox: { replace_rule } } });
    const saved = await put({ from: "Ship on Fridays.", to: " Ship on Mondays,\nnever late. " });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { prompts: InboxPromptsSettings }).prompts.rules).toMatchObject({ shared: "Be brief.\nShip on Mondays, never late.", saved_by: [{ ...ada, text: "Ship on Mondays, never late." }] });
    for (const bad of [{ from: "Be brief.", to: "  " }, { from: "", to: "x" }, "x"]) expect((await put(bad)).status).toBe(422);
    expect(onDisk().prompts.inbox).toEqual({ rules: "Be brief.\nShip on Mondays, never late." });
  });

  test("saving rules rewrites the note Plannotator wrote in each agent's instructions; Back to default puts today's block back", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-prompts-note-")));
    roots.push(root);
    const home = join(root, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    const agentEnvironment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "", CLAUDE_CONFIG_DIR: join(home, ".claude") } });
    expect(addInboxNote("claude-code", dataDir, agentEnvironment, undefined, { config: {} }).ok).toBe(true);
    const note = join(home, ".claude", "rules", "plannotator-inbox.md");
    const server = await startInboxServer({ dataDir, agentEnvironment });
    servers.push(server);
    const save = async (inbox: unknown) => expect((await post(server, { serverSession: server.serverSession, prompts: { inbox } })).status).toBe(200);
    await save({ rules: "Ask me before you delete any file." });
    expect(readFileSync(note, "utf8")).toBe(`${inboxNoteBlockWith("Ask me before you delete any file.")}\n`);
    await save({ runtimes: { "claude-code": { rules: "Never send from reviewer sessions." } } });
    expect(readFileSync(note, "utf8")).toBe(`${inboxNoteBlockWith("Never send from reviewer sessions.")}\n`);
    await save({ rules: null, runtimes: { "claude-code": { rules: null } } });
    expect(readFileSync(note, "utf8")).toBe(`${INBOX_NOTE_BLOCK}\n`);
    // The reminder's own text is no rules change: the note is not touched.
    await save({ reminder: "Shared line." });
    expect(readFileSync(note, "utf8")).toBe(`${INBOX_NOTE_BLOCK}\n`);
    // A note that cannot be written (its folder locked): the save still succeeds and the rules are kept.
    chmodSync(join(home, ".claude", "rules"), 0o500);
    try {
      await save({ rules: "Keep messages short." });
      expect(readFileSync(note, "utf8")).toBe(`${INBOX_NOTE_BLOCK}\n`);
      expect(JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")).prompts.inbox.rules).toBe("Keep messages short.");
      expect((await read(server)).rules?.shared).toBe("Keep messages short.");
    } finally {
      chmodSync(join(home, ".claude", "rules"), 0o755);
    }
  });

  test("over /mcp: Codex gets the rules in the instructions even while its note holds them (the Inbox cannot tell which file it reads)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-prompts-mcp-")));
    roots.push(root);
    const home = join(root, "home");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    const first = { prompts: { inbox: { rules: "Ask me before you delete any file." } } };
    writeFileSync(join(dataDir, "config.json"), JSON.stringify(first));
    previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    const agentEnvironment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "", CODEX_HOME: join(home, ".codex") } });
    expect(addInboxNote("codex", dataDir, agentEnvironment, undefined, { config: first }).ok).toBe(true);
    const note = join(home, ".codex", "AGENTS.md");
    const server = await startInboxServer({ dataDir, agentEnvironment });
    servers.push(server);
    const instructions = async (name: string): Promise<string> => {
      const response = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1.0.0" } } }),
      });
      const text = await response.text();
      const body = text.trimStart().startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);
      return (JSON.parse(body) as { result: { instructions: string } }).result.instructions;
    };
    expect(readFileSync(note, "utf8")).toContain("Ask me before you delete any file.");
    expect(await instructions("codex-mcp-client")).toContain("Ask me before you delete any file.");
    expect(await instructions("gemini-cli-mcp-client")).toContain("Ask me before you delete any file.");
    expect(await instructions("some-mcp-client")).toContain("Ask me before you delete any file.");
    // New rules: the save rewrites the note, and the next Codex connection gets the new ones in the instructions too.
    expect((await post(server, { serverSession: server.serverSession, prompts: { inbox: { rules: "Keep messages short." } } })).status).toBe(200);
    expect(readFileSync(note, "utf8")).toContain("Keep messages short.");
    const next = await instructions("codex-mcp-client");
    expect(next).toContain("Keep messages short.");
    expect(next).not.toContain("Ask me before you delete any file.");
  });

  test("background sessions prompt: default until set, custom saved, blank turns it off, null resets, over cap refused", async () => {
    const { server, onDisk } = await world({ displayName: "Ann" });
    const ok = (response: Response) => {
      expect(response.status).toBe(200);
      return response.json() as Promise<{ prompts: InboxPromptsSettings }>;
    };
    expect((await read(server)).background_prompt).toEqual({
      text: INBOX_BACKGROUND_PROMPT_DEFAULT,
      own: false,
      default: INBOX_BACKGROUND_PROMPT_DEFAULT,
      max: INBOX_BACKGROUND_PROMPT_MAX,
    });
    const custom = "Inbox only; end with 'Sent to Inbox'.";
    const saved = await ok(await post(server, { serverSession: server.serverSession, prompts: { background_prompt: custom } }));
    expect(saved.prompts.background_prompt).toEqual({
      text: custom,
      own: true,
      default: INBOX_BACKGROUND_PROMPT_DEFAULT,
      max: INBOX_BACKGROUND_PROMPT_MAX,
    });
    expect(onDisk().inboxBackgroundPrompt).toBe(custom);
    await ok(await post(server, { serverSession: server.serverSession, prompts: { background_prompt: "   " } }));
    expect([onDisk().inboxBackgroundPrompt, (await read(server)).background_prompt!.text]).toEqual(["", ""]);
    const over = await post(server, {
      serverSession: server.serverSession,
      prompts: { background_prompt: "x".repeat(INBOX_BACKGROUND_PROMPT_MAX + 1) },
    });
    expect(over.status).toBe(422);
    expect(onDisk().inboxBackgroundPrompt).toBe("");
    await ok(await post(server, { serverSession: server.serverSession, prompts: { background_prompt: null } }));
    expect("inboxBackgroundPrompt" in onDisk()).toBe(false);
    expect((await read(server)).background_prompt).toEqual({
      text: INBOX_BACKGROUND_PROMPT_DEFAULT,
      own: false,
      default: INBOX_BACKGROUND_PROMPT_DEFAULT,
      max: INBOX_BACKGROUND_PROMPT_MAX,
    });
  });
});

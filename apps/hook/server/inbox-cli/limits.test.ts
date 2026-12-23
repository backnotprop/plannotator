/**
 * Settings, rules and a thread's PRs by command, against real Inboxes (sandboxed; CI runs it). What can regress:
 * a setting that is the person's (permissions, what is sent or shared, hidden switches…) changed by command under
 * another spelling; a rule written wider than `add_rule` allows (no session, only for coordinators, a cloud agent);
 * an undo that does not undo; and a PR added or removed by command recorded as the person's, here or on a linked
 * computer, either way.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../../../tests/helpers/inbox-world";
import { startInboxServer } from "../../../../packages/server/inbox";
import { inboxSettingsSources } from "../../../../packages/server/inbox-settings-sources";
import { runInboxTableCommand } from "../inbox-projects-command";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";
import { inboxToolCall } from "./tool";
import { realProcessTimeout } from "../../../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;
type By = Record<string, string | true>;

const tailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });
const AGENT: By = { host: "codex", session: "ses-cli-1", name: "Codex" };

describe("settings, rules and PRs by command on real Inboxes", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  // No forge is ever asked: gh and glab are "not found".
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale, refRunner: async () => ({ stdout: "", stderr: "not found", exitCode: 127 }), readProjectRepo: async () => null });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const settingsOf = async (port: number) => (await (await fetch(`${at(port)}/api/inbox/settings?store=0`)).json()) as Json;

  const command = async (port: number, noun: string, argv: string[], by: By | null = AGENT) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, {
      json: true,
      self: "plannotator",
      route: async () => localRouteFetch(port, 30_000),
      caller: () => ({ ok: true, by }),
      tool: (action, args, who) => inboxToolCall(port, 30_000, { cwd: tmpdir(), env: {} }, action, args, who),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
    });
    const text = code === 0 ? out.join("") : err.join("");
    return { code, stdout: out.join(""), answer: (JSON.parse(text) ?? {}) as Json };
  };
  const words = (line: string) => line.replace(/^plannotator inbox \w+ /, "").match(/'(?:[^']|'\\'')*'|\S+/g)!.map((w) => w.replace(/^'|'$/g, "").replace(/'\\''/g, "'"));

  test("settings: the person's are refused under any spelling and stay as they were; a look-and-feel one changes and its undo puts it back", async () => {
    const s = await start(scratch("plannotator-cli-settings-"));
    try {
      const before = await settingsOf(s.port);
      const theirs = ["launch", "inbox_tool", "notifications", "decision_mode", "tailscale", "cookie_host", "experimental", "prompts", "board", "code_review", "sound", "mark_read_warning", "show_archived", "agent_status"];
      const attacks = [
        ["full-permissions", "on"],
        ["FULL_PERMISSIONS", "on"],
        ["Full-Permissions", "off"],
        ["start-agents", "off"],
        ["sound", "off"], ["mark-read-warning", "off"], ["show-archived", "on"], ["agent-status", "on"],
        ["inbox-tool", "off"],
        ["notifications", "off"],
        ["decision-mode", "off"],
        ["tailnet", "on"],
        ["plannotator-localhost", "on"],
        ["experimental", "on"],
        ["prompts", "x"],
        ["writing-style", "on"],
        ["capabilities", "on"],
        ["launch.full_permissions", "true"],
        ["text-size", '15", "launch": {"enabled": false}'],
        ["theme", "dark", "--computer", "Mini"],
      ];
      for (const [key, ...rest] of attacks) {
        const refused = await command(s.port, "settings", ["set", key!, ...rest]);
        expect([key, refused.code, refused.stdout]).toEqual([key, refused.answer.error.code === "usage" ? 2 : 1, ""]);
        expect(["person_only", "capability", "setting_not_found", "usage", "computer_not_found"]).toContain(refused.answer.error.code);
      }
      const after = await settingsOf(s.port);
      for (const key of theirs) expect(after[key]).toEqual(before[key]);
      // The config file's key names, only to this computer's own pages, and no linked computer's id among them.
      expect((await fetch(`${at(s.port)}/api/inbox/settings/sources`, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(403);
      expect(inboxSettingsSources({ inboxRulesBases: { ibx_01abc: {} }, theme: { mode: "dark" } }).set).toEqual(["inboxRulesBases", "theme", "theme.mode"]);

      // The list says which are the person's, and where each value comes from.
      const listed = (await command(s.port, "settings", ["list"])).answer.settings as Json[];
      expect(listed.find((x) => x.key === "full-permissions")).toMatchObject({ who: "person" });
      expect(listed.find((x) => x.key === "text-size")).toMatchObject({ who: "agent", value: 14, source: "default" });

      const changed = await command(s.port, "settings", ["set", "text-size", "15"]);
      expect(changed.answer).toMatchObject({ ok: true, value: 15, before: 14, by: AGENT });
      expect((await settingsOf(s.port)).text_size).toBe(15);
      expect((await command(s.port, "settings", ["show", "text-size"])).answer.setting).toMatchObject({ value: 15, source: "config file" });
      await command(s.port, "settings", words(changed.answer.undo));
      expect((await settingsOf(s.port)).text_size).toBe(14);
      // The same value again changes nothing and has no undo.
      expect((await command(s.port, "settings", ["set", "text-size", "14"])).answer).toMatchObject({ changed: false, undo: null });
    } finally {
      s.stop();
    }
  }, 120_000);

  test("rules: only as add_rule allows, recorded as the agent's, each change saying what was before and undoing", async () => {
    const s = await start(scratch("plannotator-cli-rules-"));
    try {
      const rules = async () => ((await settingsOf(s.port)).prompts.rules.shared as string | null) ?? "";
      // No session, a rule only for coordinators from an agent that is none, a cloud agent: nothing written.
      const refusals = [
        [["add", "Run the tests first."], { terminal: true } as By, "session_unknown"],
        [["add", "Only for coordinators: Check in hourly."], AGENT, null],
        [["add", "Check in hourly.", "--for", "coordinators"], AGENT, null],
        [["add", "Run the tests first."], { host: "cloud-claude", session: "ses-cloud", name: "Cloud" } as By, null],
        [["add", "Run the tests first.", "--computer", "Mini"], AGENT, "computer_not_found"],
      ] as const;
      for (const [argv, by, code] of refusals) {
        const refused = await command(s.port, "rules", [...argv], by);
        expect([argv.join(" "), refused.code === 0]).toEqual([argv.join(" "), false]);
        if (code) expect(refused.answer.error.code).toBe(code);
      }
      expect(await rules()).toBe("");
      // A paired cloud agent: rules and settings are not carried through a pairing at all.
      for (const noun of ["rules", "settings"]) {
        const err: string[] = [];
        const code = await runInboxTableCommand(noun, noun === "rules" ? ["add", "Run the tests first."] : ["set", "theme", "dark"], { json: false, ensureRunning: async () => { throw new Error("no Inbox here"); }, fetchRoute: () => { throw new Error("never asked"); }, err: (t) => void err.push(t), out: () => {} });
        expect([code, err.join("")]).toEqual([1, `not_paired: plannotator inbox ${noun} runs on the person's own computers, not through a pairing.\n`]);
      }

      const added = await command(s.port, "rules", ["add", "Run the tests first."]);
      expect(added.answer).toMatchObject({ ok: true, rule: "Run the tests first.", before: null });
      expect(await rules()).toBe("Run the tests first.");
      const listed = (await command(s.port, "rules", ["list"])).answer.rules as Json[];
      expect(listed).toEqual([{ n: 1, text: "Run the tests first.", applies: "everyone", saved_by: "codex (ses-cli-1)" }]);

      const reworded = await command(s.port, "rules", ["change", "1", "Run the whole test file first."]);
      expect(reworded.answer).toMatchObject({ rule: "Run the whole test file first.", before: "Run the tests first." });
      expect(await rules()).toBe("Run the whole test file first.");
      await command(s.port, "rules", words(reworded.answer.undo));
      expect(await rules()).toBe("Run the tests first.");

      const removed = await command(s.port, "rules", ["remove", "1"]);
      expect(removed.answer).toMatchObject({ rule: null, before: "Run the tests first." });
      expect(await rules()).toBe("");
      await command(s.port, "rules", words(removed.answer.undo));
      expect(await rules()).toBe("Run the tests first.");
      await command(s.port, "rules", words(added.answer.undo));
      expect(await rules()).toBe("");
      expect((await command(s.port, "rules", ["remove", "7"])).answer.error.code).toBe("rule_not_found");
      // A rule only for coordinators: refused to an agent that is none, saying what to do instead.
      await fetch(`${at(s.port)}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompts: { inbox: { rules: "Only for coordinators: Check in hourly." } } }) });
      expect((await command(s.port, "rules", ["remove", "1"])).answer.error).toMatchObject({ code: "coordinators_only", message: expect.stringContaining("add it again as a rule for everyone") });
    } finally {
      s.stop();
    }
  }, 120_000);

  test("rules restore: exactly add_rule, back to the list it was in, never a rule the person removed", async () => {
    const dir = scratch("plannotator-cli-restore-");
    // A coordinator took out a rule only for coordinators (a coordinator session is not made here).
    mkdirSync(join(dir, "inbox"), { recursive: true });
    writeFileSync(join(dir, "inbox", "rule-changes.json"), JSON.stringify({ changes: [{ id: "c00rd", before: "Only for coordinators: Check in hourly.", after: null, slots: ["shared"], session: "ses-coord", host: "claude-code", at: "2026-12-01T00:00:00.000Z" }] }));
    const s = await start(dir);
    try {
      const prompts = async () => (await settingsOf(s.port)).prompts.rules as Json;
      const post = (inbox: Json) => fetch(`${at(s.port)}/api/inbox/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompts: { inbox } }) });
      const removed = async () => (await command(s.port, "rules", ["list", "--removed"])).answer.removed as Json[];
      await post({ rules: "" }); // config.json is the test process's own: the test before left a rule there.
      // 1. Only as add_rule: an agent that is no coordinator, a shell with no session, a cloud agent; no way around it.
      for (const by of [AGENT, { terminal: true } as By, { host: "cloud-claude", session: "ses-cloud", name: "Cloud" } as By]) {
        expect((await command(s.port, "rules", ["restore", "c00rd"], by)).code).not.toBe(0);
      }
      expect((await post({ put_back: "c00rd" })).status).toBeGreaterThanOrEqual(400);
      expect((await prompts()).shared || "").toBe("");

      // 2. A rule only Pi's own list held, taken out as that list's last: never into the rules for every agent.
      await post({ runtimes: { pi: { rules: "Use made-up names." } } });
      expect((await command(s.port, "rules", ["remove", "1"])).code).toBe(0);
      const pi = (await removed()).find((r) => r.before === "Use made-up names.")!;
      expect((await command(s.port, "rules", ["restore", pi.id], { host: "pi", session: "ses-pi", name: "Pi" })).answer.error.code).toBe("rule_elsewhere");
      const after = await prompts();
      expect([after.shared || "", after.runtimes?.pi || ""]).toEqual(["", ""]);

      // 3. Reworded twice: an earlier wording goes back in place of the current one, recorded as who put it back.
      await post({ rules: "Run the tests first." });
      await command(s.port, "rules", ["change", "1", "Run the whole test file first."]);
      await command(s.port, "rules", ["change", "1", "Run every test file first."]);
      const first = (await removed()).find((r) => r.before === "Run the tests first.")!;
      expect(first.now).toBe("Run every test file first.");
      const back = await command(s.port, "rules", ["restore", first.id.slice(0, 8)], { host: "claude-code", session: "ses-cli-2", name: "Claude Code" });
      expect(back.answer).toMatchObject({ rule: "Run the tests first.", before: "Run every test file first." });
      expect((await prompts()).shared).toBe("Run the tests first.");
      expect((await command(s.port, "rules", ["list"])).answer.rules).toEqual([{ n: 1, text: "Run the tests first.", applies: "everyone", saved_by: "claude-code (ses-cli-2)" }]);
      // The person takes it out in Settings: none of its wordings is offered or put back any more.
      const left = (await removed()).find((r) => r.before === "Run the whole test file first.")!;
      await post({ rules: "" });
      expect((await removed()).filter((r) => r.before.startsWith("Run "))).toEqual([]);
      expect((await command(s.port, "rules", ["restore", left.id])).answer.error.code).toBe("rule_not_found");
      expect((await prompts()).shared || "").toBe("");
    } finally {
      s.stop();
    }
  }, 120_000);

  test("a thread's PRs by command on two linked computers, either way: the agent's, never the person's, and the undo undoes", async () => {
    const dataA = scratch("plannotator-cli-pulls-a-");
    const dataB = scratch("plannotator-cli-pulls-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const thread = (store: InboxStore, label: string) => {
        const made = store.ensureProject({ name: label, root: `/work/${label}` });
        return store.sendMessage({ project_id: made.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: label, body: "Hello" }).message.thread_id;
      };
      const onA = thread(a.store, "a-api");
      const onB = thread(b.store, "b-api");
      const seen = async (port: number, id: string) => ((await command(port, "threads", ["list", "--all"])).answer.threads as Json[]).some((t) => t.id === id);
      await waitFor("B's thread on A", () => seen(a.port, onB), 20_000);
      await waitFor("A's thread on B", () => seen(b.port, onA), 20_000);
      expect(JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")).links).toHaveLength(1);

      for (const [here, far, id] of [[a, b, onB], [b, a, onA]] as const) {
        const added = await command(here.port, "pulls", ["add", id, "northwind/api#7"]);
        expect(added.answer.ok).toBe(true);
        await waitFor("the PR there", () => far.store.threadPulls(id).length === 1, 20_000);
        expect(far.store.threadPulls(id)[0]!.added_by).toMatchObject({ kind: "agent", host: "codex", session: "ses-cli-1" });
        const listed = await command(here.port, "pulls", ["list", id]);
        expect(listed.answer.pulls).toEqual([expect.objectContaining({ ref: "northwind/api#7", added_by: "Codex" })]);
        await command(here.port, "pulls", words(added.answer.undo));
        await waitFor("the PR off there", () => far.store.threadPulls(id).length === 0, 20_000);
      }
    } finally {
      a.stop();
      b.stop();
    }
  }, 240_000);
});

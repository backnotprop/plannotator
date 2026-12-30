/**
 * `coordinator usage`'s answer from the readers' kept answers. What regresses if one fails: a figure from before a
 * reset read as room or as a full account; "not read" read as 0%; an old reading not marked; the account a new agent
 * runs on not told from the others; an address passed on.
 */
import { describe, expect, test } from "bun:test";
import type { InboxAccount, InboxAgent } from "@plannotator/core/inbox-types";
import { cloudAgentsLine, computerAgents, coordinatorUsage, coordinatorUsageText, type CoordinatorUsageReads } from "./coordinator-usage";

const NOW = Date.parse("2026-12-14T12:00:00Z");
const MIN = 60_000;
const inMinutes = (n: number) => new Date(NOW + n * MIN).toISOString();
const win = (pct: number, resets: number) => ({ pct, resetsAt: inMinutes(resets), countdown: null, clock: null });
const account = (over: Partial<InboxAccount>): InboxAccount => ({ number: 1, alias: "Main", email: null, organizationName: null, isOrganization: false, active: true, usageStatus: "ok", usageError: null, usageRetryAt: null, usage: null, usageAgeSeconds: 240, ...over });
const none: CoordinatorUsageReads = { claude: null, codex: null, opencode: null, antigravity: null };
const claude = (...accounts: InboxAccount[]): CoordinatorUsageReads => ({ ...none, claude: { at: NOW, read: { state: "accounts", accounts } } });
const read = (reads: CoordinatorUsageReads) => coordinatorUsage(reads, null, [], NOW);
/** Always the last line: the kinds a coordinator starts whose plans the Inbox has no reader for. */
const NO_READER = "No plan figures for Pi, Oh My Pi, Mistral Vibe: the Inbox can't read them.";
const text = (reads: CoordinatorUsageReads) => coordinatorUsageText(read(reads), NOW);

describe("coordinator usage", () => {
  test("each account's 5-hour and weekly figures, resets and age", () => {
    const reads: CoordinatorUsageReads = {
      claude: { at: NOW, read: { state: "accounts", accounts: [account({ plan: "max", usage: { fiveHour: win(90.4, 70), sevenDay: win(62, 3 * 24 * 60), scoped: [{ name: "Opus", ...win(30, 600) }] } })] } },
      codex: { at: NOW - 4 * MIN, read: { state: "signed_in", kind: "chatgpt", plan: "ChatGPT Pro", limits: [{ used_percent: 7, window_mins: 300, resets_at: inMinutes(200) }, { used_percent: 11, window_mins: 10_080, resets_at: null }] } },
      opencode: { at: NOW, read: { state: "signed_in", go: true, budgets: [{ shared: true, covers: null, per_model: false, limit: 50, spent: 32, resets_at: null }], read_at: inMinutes(-1), limits: [{ window: "5h", used_percent: 40, limited: true, resets_at: inMinutes(30) }, { window: "month", used_percent: 5, limited: false, resets_at: null }] } },
      antigravity: {
        at: NOW,
        read: {
          state: "read",
          groups: [
            { name: "Gemini models", limits: [{ window: "5h", name: null, used_percent: 20, left: null, resets_at: inMinutes(60) }, { window: "week", name: null, used_percent: 80, left: null, resets_at: null }] },
            { name: "Claude and GPT models", limits: [{ window: "week", name: null, used_percent: null, left: 12, resets_at: null }] },
          ],
        },
      },
    };
    expect(text(reads).split("\n")).toEqual([
      "Claude Code · Main (max) · 5 hours 90% used, resets in 1 h (2026-12-14T13:10Z) · week 62% used, resets in 3 d (2026-12-17T12:00Z) · Opus week 30% used, resets in 10 h (2026-12-14T22:00Z) · read 4 min ago",
      "Codex · Main (ChatGPT Pro) · 5 hours 7% used, resets in 3 h (2026-12-14T15:20Z) · week 11% used · read 4 min ago",
      "OpenCode · Main (Go) · 5 hours 40% used, at its limit now, resets in 30 min (2026-12-14T12:30Z) · week not reported · month 5% used · Workspace budget 64% used ($32 of $50) · read 1 min ago",
      "Antigravity · Gemini models · 5 hours 20% used, resets in 1 h (2026-12-14T13:00Z) · week 80% used · read 1 min ago",
      "Antigravity · Claude and GPT models · 5 hours not reported · week 12 left · read 1 min ago",
      NO_READER,
    ]);
    expect(read(reads).accounts[0]).toMatchObject({ agent: "claude-code", five_hour: { used_percent: 90, resets_at: inMinutes(70), reset_since_read: false }, read_at: inMinutes(-4), old: false, in_use: true });
  });

  test("a limit that reset after the reading has no figure, and a reading over 15 minutes old says so", () => {
    const reads = claude(account({ usageAgeSeconds: 3 * 3600, usage: { fiveHour: win(95, -5), sevenDay: win(20, 600), scoped: [] } }));
    expect(read(reads).accounts[0]).toMatchObject({ five_hour: { used_percent: null, reset_since_read: true }, week: { used_percent: 20 }, old: true });
    expect(text(reads)).toContain("5 hours reset since this reading");
    expect(text(reads)).toContain("read 3 h ago (old");
  });

  test("not read is said, never a figure", () => {
    expect(read(none)).toEqual({ computer: null, cloud: [], accounts: [], not_read: ["claude-code", "codex", "opencode", "antigravity"], no_reader: ["Pi", "Oh My Pi", "Mistral Vibe"] });
    expect(text(none)).toBe(`Plan usage not read: Claude Code, Codex, OpenCode, Antigravity.\n${NO_READER}`);
    // The reader's own tool missing: nothing is known of Claude Code.
    expect(read({ ...none, claude: { at: NOW, read: { state: "not_installed" } } }).not_read).toContain("claude-code");
    const failed = read({ ...none, claude: { at: NOW, read: { state: "failed", reason: "timed_out" } }, codex: { at: NOW, read: { state: "unknown" } } });
    expect(failed.accounts.map((a) => [a.agent, a.five_hour, a.no_figures])).toEqual([["claude-code", null, "could not be read"], ["codex", null, "could not be read"]]);
    expect(read({ ...none, codex: { at: NOW, read: { state: "signed_in", kind: "api_key", plan: null, limits: null } } }).accounts[0]!.no_figures).toBe("API key, no plan limits");
  });

  test("Antigravity with no figures says why, so its silence is not taken for room; not installed, it is left out", () => {
    const said = (state: "signed_out" | "old" | "unknown" | "missing") => read({ ...none, antigravity: { at: NOW, read: { state } } }).accounts.map((a) => a.no_figures);
    expect([said("signed_out"), said("old"), said("unknown"), said("missing")]).toEqual([["not signed in with Google, no plan limits"], ["update Antigravity to see its limits"], ["could not be read"], []]);
    expect(read({ ...none, antigravity: { at: NOW, read: { state: "read", groups: [] } } }).accounts.map((a) => a.no_figures)).toEqual(["this plan reports no limits"]);
  });

  test("OpenCode without Go: its budgets alone, or that no limit is set; a spent budget is at its limit", () => {
    const console = (budgets: object[]) => text({ ...none, opencode: { at: NOW, read: { state: "signed_in", go: false, limits: [], budgets: budgets as never, read_at: inMinutes(0) } } }).split("\n")[0];
    expect(console([])).toBe("OpenCode · Main · pay as you go, no limit set · read 1 min ago");
    expect(console([{ shared: false, covers: "Anthropic", per_model: false, limit: 20, spent: 20, resets_at: inMinutes(60) }])).toBe("OpenCode · Main · Your budget for Anthropic 100% used ($20 of $20), at its limit now, resets in 1 h (2026-12-14T13:00Z) · read 1 min ago");
  });

  test("Codex's banked resets are said, with who uses one; none banked says nothing", () => {
    const said = (resets?: { available: number; use_by: string | null }) => coordinatorUsageText(coordinatorUsage({ ...none, codex: { at: NOW, read: { state: "signed_in", kind: "chatgpt", plan: null, limits: [{ used_percent: 97, window_mins: 300, resets_at: null }], ...(resets ? { resets } : {}) } } }, null, [], NOW), NOW);
    expect(said({ available: 2, use_by: "2027-01-04T10:00:00.000Z" })).toContain("2 limit resets banked, first expires 2027-01-04 (only the person can use one");
    expect(said()).not.toContain("banked");
  });

  test("Pi says whose limit its sessions use up, never a figure; with none running it stays among the kinds with no figures", () => {
    const usage = coordinatorUsage(none, null, [], NOW, [{ provider: "openai-codex", name: "ChatGPT Codex", signed_in: true }, { provider: "groq", name: "Groq", signed_in: false }]);
    expect(coordinatorUsageText(usage, NOW).split("\n")).toEqual([
      "Pi · Codex · counts toward your Codex limits",
      "Pi · Groq API key · billed per use",
      "Plan usage not read: Claude Code, Codex, OpenCode, Antigravity.",
      "No plan figures for Oh My Pi, Mistral Vibe: the Inbox can't read them.",
    ]);
  });

  test("this computer first; what could not be read is said, never 0", () => {
    const line = (computer: Parameters<typeof coordinatorUsage>[1]) => coordinatorUsageText(coordinatorUsage(none, computer, [], NOW), NOW).split("\n")[0];
    expect(line({ memory_free_percent: 8, memory_pressure: "critical", swap_used_gb: 19.2, processor: { load: 31.2, cores: 18 }, agents: { open: 16, working: 9, waiting: 2, not_known: 3 } })).toBe("This computer · memory 8% free, pressure critical · swap 19.2 GB used · processor load 31.2 on 18 cores · 16 agents open: 9 working, 2 waiting on the person, 3 may be working (their app does not say)");
    expect(line({ memory_free_percent: null, memory_pressure: null, swap_used_gb: null, processor: null, agents: { open: 1, working: 1, waiting: 0, not_known: 0 } })).toBe("This computer · memory not read · processor load not read · 1 agent open: 1 working");
  });

  test("agents here: a stopped launch and a cloud agent are not open; one whose app says nothing of its turns may be working", () => {
    const agent = (over: object) => ({ session: "ses_a", state: "idle", live: true, waiting: 0, ...over }) as unknown as InboxAgent;
    const launch = (run: string | null, more: object = {}) => ({ id: "lch_1", thread_id: "msg_1", run, ...more });
    expect(
      computerAgents([
        agent({ state: "working" }),
        agent({ state: "waiting" }),
        agent({ state: "waiting", launch: launch("working") }),
        agent({ turns_unknown: true }),
        agent({}),
        agent({ launch: launch("failed", { turn_error: true }) }),
        agent({ launch: launch("stopped") }),
        agent({ launch: launch("failed") }),
        agent({ session: "cloud.3f9a1c2b7d4e", state: "working" }),
        agent({ state: "ended", live: false }),
      ]),
    ).toEqual({ open: 6, working: 2, waiting: 1, not_known: 1 });
  });

  test("connected cloud agents are named as ones that can be given work; an ended one is not", () => {
    const cloud = (state: string, live = true) => ({ session: "cloud.3f9a1c2b7d4e", state, live, waiting: 0 }) as unknown as InboxAgent;
    expect(cloudAgentsLine([cloud("ended", false), { session: "ses_a", state: "idle", live: true } as unknown as InboxAgent])).toBeNull();
    expect(cloudAgentsLine([cloud("idle"), cloud("working"), cloud("ended", false)])).toStartWith("2 cloud agents connected");
  });

  test("two accounts of one name are told apart", () => {
    const rows = read(claude(account({ alias: null, organizationName: "Acme" }), account({ number: 2, alias: null, organizationName: "Acme" }))).accounts;
    expect(rows.map((a) => a.account)).toEqual(["Acme #1", "Acme #2"]);
  });

  test("an expired login's kept figures are not shown as room; a login that can't be read is not 'not read yet'", () => {
    const usage = { fiveHour: win(2, 60), sevenDay: win(3, 600), scoped: [] };
    const rows = read(claude(account({ usageStatus: "relogin_required", usage }), account({ number: 2, alias: "Work", usageStatus: "keychain_unavailable" }))).accounts;
    expect(rows.map((a) => [a.five_hour, a.no_figures])).toEqual([[null, "not signed in"], [null, "could not be read"]]);
  });

  test("several accounts: the one new agents use is marked; one added since the read is not read yet; no address", () => {
    const reads = claude(
      account({ usage: { fiveHour: win(90, 60), sevenDay: null, scoped: [] } }),
      account({ number: 2, alias: "Work", active: false, usageStatus: null, usageAgeSeconds: null }),
      account({ number: 3, alias: null, email: "someone@example.test", organizationName: "someone@example.test's Organization", active: false, usage: { fiveHour: win(1, 60), sevenDay: null, scoped: [] } }),
    );
    const lines = text(reads).split("\n");
    expect(lines[0]).toStartWith("Claude Code · Main [new agents use this one] · 5 hours 90% used");
    expect(lines[1]).toBe("Claude Code · Work · not read yet");
    expect(lines[2]).toStartWith("Claude Code · Account 3 · 5 hours 1% used");
    expect(JSON.stringify(read(reads)) + lines.join()).not.toContain("example.test");
  });
});

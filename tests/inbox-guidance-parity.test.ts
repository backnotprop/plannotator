/**
 * Every harness gets the same Inbox guidance unless its harness truly differs
 * (the owner, 2026-10-27: "all agents should basically have same instructions
 * unless their harnesses call for different behavior"). Each surface an agent
 * reads is built here from its real source, and the core sentences are checked
 * on it verbatim. A surface that is allowed to differ is listed in EXCEPTIONS
 * with its reason, so a new difference fails until someone decides it is one.
 *
 * Surfaces and who reads them:
 *  - the `plannotator_inbox` tool: Claude Code (the mod's contract copy and
 *    bundled tool list), Pi and OpenCode 2 (the shared contract, wake form),
 *    OpenCode 1 (no wake);
 *  - the Inbox's MCP server instructions: Codex, Gemini CLI, Cursor, Grok
 *    Build run by the Inbox, the Claude app, any MCP client;
 *  - the session reminder (Claude Code's session start and compaction hook,
 *    Pi, OpenCode 2; the no-wake form on OpenCode 1);
 *  - the opt-in note (Claude Code, Codex, OpenCode, Pi, Gemini CLI, Cursor);
 *  - `plannotator inbox --help` and the `plannotator` skill (everyone);
 *  - `/plannotator-inbox`'s Inbox briefing: the copies an agent reads itself
 *    (the Claude skill without the mod, the core skill for Codex, Kiro, Vibe
 *    and the rest, OpenCode's stub without the plugin, Gemini's command,
 *    Droid's script output, run here against a stand-in CLI), and the shared
 *    INBOX_COMMAND_BRIEFING the hosts that answer the command themselves give
 *    the model unseen (the Claude Code mod, Pi, OpenCode 2; OpenCode 1 in the
 *    command's turn). Amp gives none: its plugin has no way to add context
 *    without starting a turn.
 *
 * Nothing here starts an Inbox, reads the real home or opens a browser: the
 * help is formatted against a scratch home.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  INBOX_AGENT_RULES,
  INBOX_BODY_GUIDE,
  INBOX_ATTACHMENTS_PICTURES_LINE,
  INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE,
  INBOX_BRIEFING_FROM_NOW_ON,
  INBOX_CHANGE_RULE,
  INBOX_CHANNEL_RULE,
  INBOX_COMMAND_BRIEFING,
  INBOX_DELEGATED_OPTIONS_RULE,
  INBOX_DETAILS_RULE,
  INBOX_FOLLOW_THROUGH_RULE,
  INBOX_TOOL_FOLLOW_THROUGH_RULE,
  INBOX_GOAL_ASSUMES_RULE,
  INBOX_OPTION_LINES_RULE,
  INBOX_PICTURES_RULE,
  INBOX_PREFERENCES_RULE,
  INBOX_REMINDER_TEXT,
  INBOX_REMINDER_TEXT_NO_WAKE,
  INBOX_REPLY_TO_CHECK,
  INBOX_SCENARIO_TABLE_RULE,
  INBOX_SCREEN_REMINDER_RULE,
  INBOX_SCREEN_RULE,
  INBOX_SHOWS_CLAUSE,
  INBOX_SUBAGENT_RULE,
  INBOX_THREAD_RULE,
  INBOX_TOOL_WAKE_NOTE,
  INBOX_DECIDE_RULE,
  INBOX_USE_RULE,
  inboxAgentTool,
  inboxReminderText,
} from "../packages/shared/inbox/connection";
import { inboxAgentTool as modAgentTool, inboxReminderText as modReminderText } from "../apps/hook/hooks/mod/inbox-contract";
import { INBOX_DEFAULT_TOOLS } from "../apps/hook/hooks/mod/inbox-default-tools";
import { QUESTION_AUTHORING_GUIDE } from "../packages/core/question-block";
import { INBOX_MCP_INSTRUCTIONS } from "../packages/server/inbox-mcp";
import { INBOX_NOTE_BODY } from "../packages/server/inbox-agent-notes";
import { createAgentEnvironmentFor } from "../packages/server/inbox-agents";
import { formatInboxHelp } from "../apps/hook/server/inbox-help";
import { INBOX_QUESTIONS_HELP } from "../apps/hook/server/inbox-help-questions";
import { inboxHelpTopic } from "../apps/hook/server/inbox-help-before-after";
import { buildLlmsInbox } from "../apps/marketing/src/lib/llms";
import { inboxCommandTurnText } from "../apps/opencode-plugin/cli-bridge";
import { runDroidInboxCommand } from "./helpers/droid-inbox-command";

const root = resolve(import.meta.dir, "..");
const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-guidance-parity-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** A tool entry as the model reads it: the description and every field's description. */
const entryText = (tool: { description: string; inputSchema: Record<string, unknown> } | null): string => {
  expect(tool).not.toBeNull();
  return `${tool!.description}\n${JSON.stringify(tool!.inputSchema)}`;
};

const CLAUDE_CODE_TOOL = "mcp__plannotator__plannotator_inbox";

/**
 * People type `/plannotator-inbox` expecting it to teach their agent the
 * Inbox (the owner, 2026-10-28), so every copy the agent reads carries the
 * briefing beside the address, and the hosts that answer the command
 * themselves give the model the shared one.
 */
const COMMAND_FILES = [
  "apps/skills/claude/plannotator-inbox/SKILL.md",
  "apps/skills/core/plannotator-inbox/SKILL.md",
  "apps/opencode-plugin/commands/plannotator-inbox.md",
  "apps/gemini/commands/plannotator-inbox.toml",
] as const;
const DROID_OUTPUT = "/plannotator-inbox: Droid's script output";
const INBOX_COMMANDS: Record<string, string> = {
  ...Object.fromEntries(COMMAND_FILES.map((path) => [`/plannotator-inbox: ${path}`, readFileSync(join(root, path), "utf8")])),
  [DROID_OUTPUT]: process.platform === "win32" ? "" : runDroidInboxCommand("echo 'http://127.0.0.1:61234/'").stdout,
  "/plannotator-inbox briefing: Claude Code mod, Pi, OpenCode 2": INBOX_COMMAND_BRIEFING,
  "/plannotator-inbox: OpenCode 1's command turn": inboxCommandTurnText("Plannotator Inbox: http://127.0.0.1:61234/"),
};
const inboxCommands = Object.keys(INBOX_COMMANDS);
/** The copies the person's command answers in the agent's own turn: they end by passing the address on. */
const inboxCommandTurns = inboxCommands.filter((name) => name !== "/plannotator-inbox briefing: Claude Code mod, Pi, OpenCode 2");
/** Where the agent may have no `plannotator_inbox` tool at all, so the send line names the MCP server alone. */
const MCP_ONLY_SEND = ["/plannotator-inbox: apps/gemini/commands/plannotator-inbox.toml", DROID_OUTPUT];

const SURFACES: Record<string, string> = {
  "tool: Claude Code (mod copy, bundled list)": entryText(modAgentTool(INBOX_DEFAULT_TOOLS)),
  "tool: Pi, OpenCode 2 (wake)": entryText(inboxAgentTool(INBOX_DEFAULT_TOOLS)),
  "tool: OpenCode 1 (no wake)": entryText(inboxAgentTool(INBOX_DEFAULT_TOOLS, { wakes: false })),
  "MCP instructions: Codex, Gemini, Cursor, Grok, MCP clients": INBOX_MCP_INSTRUCTIONS,
  "reminder: Claude Code (session start, compaction hook)": modReminderText(CLAUDE_CODE_TOOL),
  "reminder: Pi, OpenCode 2": inboxReminderText(),
  "reminder: OpenCode 1 (no wake)": inboxReminderText(undefined, { wakes: false }),
  "note (opt-in)": INBOX_NOTE_BODY,
  "plannotator inbox --help": formatInboxHelp({
    command: ["plannotator"],
    dataDir: join(home, ".plannotator"),
    platform: "linux",
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "" } }),
  }),
  "plannotator skill": readFileSync(join(root, "apps/skills/core/plannotator/SKILL.md"), "utf8"),
  ...INBOX_COMMANDS,
};

const SENTENCES = {
  "follow through": INBOX_FOLLOW_THROUGH_RULE,
  "when to use it": INBOX_USE_RULE,
  "one thread per work stream": INBOX_THREAD_RULE,
  "chat or Inbox": INBOX_CHANNEL_RULE,
  "subagent reports to its agent": INBOX_SUBAGENT_RULE,
  "reply_to check": INBOX_REPLY_TO_CHECK,
  "save their preferences as rules": INBOX_PREFERENCES_RULE,
} as const;

type Sentence = keyof typeof SENTENCES;
const reminders = ["reminder: Claude Code (session start, compaction hook)", "reminder: Pi, OpenCode 2", "reminder: OpenCode 1 (no wake)"];
const prose = ["note (opt-in)", "plannotator inbox --help", "plannotator skill"];

/** Where a core sentence may be missing or reworded, and why. Anything else must carry it verbatim. */
const EXCEPTIONS: Record<Sentence, Record<string, string>> = {
  // Capped at 2,048 characters: these carry INBOX_TOOL_FOLLOW_THROUGH_RULE (checked below), and the `asks` field beside them says the rest.
  "follow through": {
    "tool: Claude Code (mod copy, bundled list)": "the shorter form",
    "tool: Pi, OpenCode 2 (wake)": "the shorter form",
    "tool: OpenCode 1 (no wake)": "the shorter form",
    "MCP instructions: Codex, Gemini, Cursor, Grok, MCP clients": "the shorter form",
  },
  // The owner's sentence word for word (2026-10-29): every surface, no exceptions.
  "one thread per work stream": {},
  "when to use it": Object.fromEntries([
    ...reminders.map((s) => [s, "one line in the chat: words it as 'when you finish long work, or need a decision'"]),
    ...prose.map((s) => [s, "prose guide: expands it"]),
  ]),
  "chat or Inbox": Object.fromEntries([
    ...reminders.map((s) => [s, "one line in the chat: the shortened 'when the person writes here' form (checked below)"]),
    ...prose.map((s) => [s, "prose guide: expands it ('Chat or Inbox')"]),
  ]),
  "subagent reports to its agent": {
    ...Object.fromEntries(reminders.map((s) => [s, "main sessions only: no subagent gets the reminder"])),
    "note (opt-in)": "the note is read by the main agent; every tool and MCP surface carries the line",
    "plannotator skill": "agents no longer load the skill to send: the tool and MCP surfaces they send with carry the line",
    ...Object.fromEntries(inboxCommands.map((s) => [s, "the person types it in their own session, never a subagent"])),
  },
  "reply_to check": {
    ...Object.fromEntries(reminders.map((s) => [s, "the post-compaction thread list carries it instead"])),
    "MCP instructions: Codex, Gemini, Cursor, Grok, MCP clients": "MCP clients read it on the reply_to and read_thread descriptions (inbox-mcp.ts)",
    "plannotator skill": "the skill defers the reply_to rules to --help",
    ...Object.fromEntries(inboxCommands.map((s) => [s, "the briefing defers the reply_to rules to --help"])),
  },
  // The owner's sentence (2026-12-14) goes where a session starts (the reminder, the note, the skill), never into the
  // tool's lead ("do not grow the main description"); the add_rule tool's own description says the rest.
  "save their preferences as rules": {
    "tool: Claude Code (mod copy, bundled list)": "not in the tool's lead: add_rule's description carries it",
    "tool: Pi, OpenCode 2 (wake)": "not in the tool's lead: add_rule's description carries it",
    "tool: OpenCode 1 (no wake)": "not in the tool's lead: add_rule's description carries it",
    "MCP instructions: Codex, Gemini, Cursor, Grok, MCP clients": "the add_rule tool's description carries it",
    "plannotator inbox --help": "the add_rule entry carries the tool's description",
    ...Object.fromEntries(inboxCommands.map((s) => [s, "the briefing teaches sending; the reminder and the note carry it"])),
  },
};

describe("Inbox guidance parity across harnesses", () => {
  for (const [name, sentence] of Object.entries(SENTENCES) as [Sentence, string][]) {
    test(`"${name}": verbatim on every surface but its documented exceptions`, () => {
      const missing = Object.entries(SURFACES)
        .filter(([surface, text]) => !(surface in EXCEPTIONS[name]) && !text.includes(sentence))
        .map(([surface]) => surface);
      expect(missing).toEqual([]);
      // An exception for a surface that does not exist is a stale table.
      for (const surface of Object.keys(EXCEPTIONS[name])) expect(Object.keys(SURFACES)).toContain(surface);
    });
  }

  test("the follow-through and work-stream rules appear once per surface (never stated twice)", () => {
    for (const rule of [INBOX_FOLLOW_THROUGH_RULE, INBOX_THREAD_RULE]) {
      for (const [surface, text] of Object.entries(SURFACES)) expect([surface, text.split(rule).length - 1]).toEqual([surface, rule === INBOX_FOLLOW_THROUGH_RULE && surface in EXCEPTIONS["follow through"] ? 0 : 1]);
    }
  });

  test("the agent tool and the MCP instructions carry the same rules in the same order", () => {
    const rules = `${INBOX_USE_RULE} ${INBOX_THREAD_RULE} ${INBOX_CHANNEL_RULE} ${INBOX_TOOL_FOLLOW_THROUGH_RULE} ${INBOX_SUBAGENT_RULE}`;
    expect(SURFACES["tool: Pi, OpenCode 2 (wake)"]).toContain(rules);
    expect(SURFACES["MCP instructions: Codex, Gemini, Cursor, Grok, MCP clients"]).toContain(rules);
  });

  test("Claude Code's tool is the one Pi and OpenCode 2 get: the mod's contract copy builds the same entry", () => {
    expect(SURFACES["tool: Claude Code (mod copy, bundled list)"]).toBe(SURFACES["tool: Pi, OpenCode 2 (wake)"]);
    expect(modReminderText(CLAUDE_CODE_TOOL)).toBe(INBOX_REMINDER_TEXT.replace("plannotator_inbox", CLAUDE_CODE_TOOL));
  });

  test("the wake and no-wake forms differ only where the harness does: how the reply comes back", () => {
    // The tool: OpenCode 1 lacks only the wake note.
    expect(SURFACES["tool: OpenCode 1 (no wake)"]).toBe(SURFACES["tool: Pi, OpenCode 2 (wake)"].replace(`\n\n${INBOX_TOOL_WAKE_NOTE}`, ""));
    // The reminder: one sentence each.
    expect(INBOX_REMINDER_TEXT_NO_WAKE).toBe(INBOX_REMINDER_TEXT.replace("Their reply comes back here.", "Their reply does not come back here by itself: do what the send result says."));
  });

  test("the reminder's shortened chat-or-Inbox sentence is the channel rule's first sentence, said in the chat", () => {
    const first = INBOX_CHANNEL_RULE.slice(0, INBOX_CHANNEL_RULE.indexOf(".") + 1);
    for (const surface of reminders) expect(SURFACES[surface]).toContain(first.replace("writes in the chat", "writes here"));
  });

  test("in the reminder, the follow-through rule follows the send, before anything about the chat", () => {
    for (const surface of reminders) {
      const text = SURFACES[surface]!;
      expect(text).toContain(`and keep going. ${INBOX_DECIDE_RULE} ${INBOX_FOLLOW_THROUGH_RULE}`);
      // Decisions reach the Inbox as question blocks, so every surface's reminder names the block.
      expect(text.slice(0, text.indexOf("and keep going."))).toContain("`:::question` block");
      expect(text.indexOf(INBOX_FOLLOW_THROUGH_RULE)).toBeLessThan(text.indexOf("when the person writes here"));
    }
  });

  test("the texts Claude Code cuts at 2,048 characters fit whole with every rule in them", () => {
    // Fitting by dropping a rule would pass a bare length check: each must carry INBOX_AGENT_RULES and still fit.
    const capped = {
      "tool: Claude Code (mod copy, bundled list)": modAgentTool(INBOX_DEFAULT_TOOLS)!.description,
      "tool: Pi, OpenCode 2 (wake)": inboxAgentTool(INBOX_DEFAULT_TOOLS)!.description,
      "tool: OpenCode 1 (no wake)": inboxAgentTool(INBOX_DEFAULT_TOOLS, { wakes: false })!.description,
      "MCP instructions": INBOX_MCP_INSTRUCTIONS,
    };
    for (const [surface, text] of Object.entries(capped)) {
      expect([surface, text.includes(INBOX_AGENT_RULES)]).toEqual([surface, true]);
      expect([surface, text.length < 2048]).toEqual([surface, true]);
    }
  });

  test("snooze_thread adds no word to the tool's description: its name in `action` and its field carry it", () => {
    const tool = inboxAgentTool(INBOX_DEFAULT_TOOLS)!;
    expect(tool.description).not.toMatch(/snooz/i);
    const properties = tool.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>;
    expect(properties.action!.enum).toContain("snooze_thread");
    expect(properties.until!.description).toStartWith("(snooze_thread) Only if the person asks");
    expect(properties.thread_id!.description).toContain("snooze_thread");
  });

  test("no surface bans progress: the follow-through rule asks for updates the person would want", () => {
    for (const [surface, text] of Object.entries(SURFACES)) expect([surface, /routine progress/i.test(text)]).toEqual([surface, false]);
  });

  test("the docs that quote the reminder quote it as agents get it", () => {
    const docs = (path: string) => readFileSync(join(root, path), "utf8");
    expect(docs("apps/marketing/src/content/docs/reference/inbox.md")).toContain(`> ${INBOX_REMINDER_TEXT}\n`);
    // The inboxReminder entry under config-only settings.
    expect(docs("docs/agent-guides/environment.md")).toContain(`("${INBOX_REMINDER_TEXT}"`);
  });

  test("MCP clients are still told to pass an idempotency_key, in its field (moved there from the server instructions)", () => {
    const field = (INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!.inputSchema.properties as Record<string, { description?: string }>).idempotency_key!;
    expect(field.description).toContain("Pass an idempotency_key so a retry never posts twice.");
  });

  test("every /plannotator-inbox copy carries the shared briefing's lines word for word (Gemini and Droid name the MCP server alone)", () => {
    const bullets = INBOX_COMMAND_BRIEFING.split("\n").filter((line) => line.startsWith("- "));
    const send = bullets.find((line) => line.startsWith("- Send with"))!;
    expect(bullets.length).toBeGreaterThan(5);
    for (const [surface, text] of Object.entries(INBOX_COMMANDS)) {
      const missing = bullets.filter((line) => !(line === send && MCP_ONLY_SEND.includes(surface)) && !text.includes(line));
      expect([surface, missing]).toEqual([surface, []]);
      expect([surface, text.includes(INBOX_BRIEFING_FROM_NOW_ON)]).toEqual([surface, true]);
    }
    for (const surface of MCP_ONLY_SEND) expect(INBOX_COMMANDS[surface]).toContain("`send_message` tool of the Inbox's MCP server");
  });

  test("the command copies still open the Inbox, and their ending starts and resumes no work", () => {
    for (const path of COMMAND_FILES) expect([path, INBOX_COMMANDS[`/plannotator-inbox: ${path}`]!.includes("plannotator inbox --open")]).toEqual([path, true]);
    expect(readFileSync(join(root, "apps/droid-plugin/commands/plannotator-inbox.js"), "utf8")).toContain('runPlannotator(["inbox", "--open"]');
    for (const surface of inboxCommandTurns) {
      expect([surface, INBOX_COMMANDS[surface]!.includes("This command starts no new work and resumes none: do anything else the person asked in the same message, otherwise stop there.")]).toEqual([surface, true]);
    }
  });

  test("pictures sit where they are discussed: every body and attachments description says so, and none still sends pictures to attachments", () => {
    // The owner, 2026-11-02: option pictures sent as attachments sat at the bottom, away from the words about them.
    const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
    const mcpFields = send.inputSchema.properties as Record<string, { description?: string }>;
    const fields: Record<string, { body: string; attachments: string }> = {
      "tool: Claude Code, Pi, OpenCode": (() => {
        const fields = (inboxAgentTool(INBOX_DEFAULT_TOOLS)!.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
        return { body: fields.body!.description!, attachments: fields.attachments!.description! };
      })(),
      "MCP send_message (Codex, Gemini, Cursor, MCP clients)": { body: mcpFields.body!.description!, attachments: mcpFields.attachments!.description! },
      "plannotator inbox --help": { body: SURFACES["plannotator inbox --help"]!, attachments: SURFACES["plannotator inbox --help"]! },
    };
    for (const [surface, { body, attachments }] of Object.entries(fields)) {
      // Each body shows a picture's place inside the block; the whole rule is in --help and its questions topic.
      expect([surface, body.includes("Shows: ![")]).toEqual([surface, true]);
      expect([surface, attachments.includes(INBOX_ATTACHMENTS_PICTURES_LINE)]).toEqual([surface, true]);
      expect([surface, attachments.includes(INBOX_ATTACHMENTS_PROTOTYPE_CLAUSE)]).toEqual([surface, true]);
    }
    // 2026-11-11 (the eval of picture choices): options another agent designs.
    for (const text of [SURFACES["plannotator inbox --help"]!, INBOX_QUESTIONS_HELP]) {
      expect(text).toContain(INBOX_PICTURES_RULE);
      expect(text).toContain(INBOX_DELEGATED_OPTIONS_RULE);
    }
    // The skill has no body field: it carries the rule's sentence on looks (the rule's second) and the delegation line.
    const looks = INBOX_PICTURES_RULE.slice(INBOX_PICTURES_RULE.indexOf("When the person picks between looks"), INBOX_PICTURES_RULE.indexOf(" Above the question"));
    expect(looks).toStartWith("When the person picks between looks");
    expect(SURFACES["plannotator skill"]).toContain(`${looks} ${INBOX_DELEGATED_OPTIONS_RULE}`);
    for (const [surface, text] of Object.entries(SURFACES)) {
      expect([surface, /screenshot or image usually reads fastest|short summary, files in `attachments`|put the files to read in `attachments`/.test(text)]).toEqual([surface, false]);
    }
  });

  test("a question that proposes a change shows it: every body description, --help, the skill and llms.txt carry the change rule word for word", () => {
    // Approval "before-after" (2026-11-18): the person could not tell where a proposed change sits or what surrounds it.
    const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
    const mcpBody = (send.inputSchema.properties as Record<string, { description?: string }>).body!.description!;
    const toolBody = ((inboxAgentTool(INBOX_DEFAULT_TOOLS)!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).body!.description!;
    const modBody = ((modAgentTool(INBOX_DEFAULT_TOOLS)!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).body!.description!;
    const surfaces: Record<string, string> = {
      "plannotator inbox --help questions": INBOX_QUESTIONS_HELP,
      "plannotator inbox --help": SURFACES["plannotator inbox --help"]!,
      "plannotator skill": SURFACES["plannotator skill"]!,
      // The page as served, so the bullet itself is checked (an import line alone would not count).
      "llms.txt": buildLlmsInbox(),
    };
    for (const [surface, text] of Object.entries(surfaces)) {
      expect([surface, text.includes(INBOX_CHANGE_RULE)]).toEqual([surface, true]);
    }
    // Every body is the one guide, which names the topic.
    for (const body of [toolBody, modBody, mcpBody]) expect(body).toContain(INBOX_BODY_GUIDE.slice(INBOX_BODY_GUIDE.indexOf("\n\n")));
  });

  test("the screen rule: every body carries the picture choice's syntax; the question guide holds the same words; the reminder and the note say it in a line", () => {
    const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
    const bodyOf = (tool: { inputSchema: Record<string, unknown> } | null) =>
      ((tool!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).body!.description!;
    const bodies: Record<string, string> = {
      "tool: Claude Code, Pi, OpenCode": bodyOf(inboxAgentTool(INBOX_DEFAULT_TOOLS)),
      "tool: OpenCode 1 (no wake)": bodyOf(inboxAgentTool(INBOX_DEFAULT_TOOLS, { wakes: false })),
      "tool: the Claude Code mod": bodyOf(modAgentTool(INBOX_DEFAULT_TOOLS)),
      "MCP send_message (Codex, Gemini, Cursor, MCP clients)": bodyOf(send),
    };
    // The body carries the picture choice's syntax; the whole rule is in the questions topic.
    for (const [surface, body] of Object.entries(bodies)) {
      expect([surface, /- \[ \] [^`\n]*!\[[^\]]*\]\(path\)/.test(body)]).toEqual([surface, true]);
    }
    expect(INBOX_QUESTIONS_HELP.split(INBOX_SCREEN_RULE)).toHaveLength(2);
    // core cannot import the constant, so its copy is held here; --help prints the guide.
    expect(QUESTION_AUTHORING_GUIDE.split(INBOX_SCREEN_RULE)).toHaveLength(2);
    expect(SURFACES["plannotator inbox --help"]!.split(INBOX_SCREEN_RULE)).toHaveLength(2);
    for (const text of [INBOX_REMINDER_TEXT, INBOX_REMINDER_TEXT_NO_WAKE, INBOX_NOTE_BODY]) expect(text.split(INBOX_SCREEN_REMINDER_RULE)).toHaveLength(2);
  });

  test("the scenario table rule: in the questions topic once, right after the option lines, and every body names the topic", () => {
    // Approval "question-scenario-table" (2026-11-23): the owner's sentence word for word.
    const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
    const bodyOf = (tool: { inputSchema: Record<string, unknown> } | null) =>
      ((tool!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).body!.description!;
    const bodies: Record<string, string> = {
      "tool: Claude Code, Pi, OpenCode": bodyOf(inboxAgentTool(INBOX_DEFAULT_TOOLS)),
      "tool: OpenCode 1 (no wake)": bodyOf(inboxAgentTool(INBOX_DEFAULT_TOOLS, { wakes: false })),
      "tool: the Claude Code mod": bodyOf(modAgentTool(INBOX_DEFAULT_TOOLS)),
      "MCP send_message (Codex, Gemini, Cursor, MCP clients)": bodyOf(send),
    };
    // Moved to the questions topic (2026-12-17), right after the option lines; every body names the topic.
    for (const [surface, body] of Object.entries(bodies)) expect([surface, body.includes("`plannotator inbox --help questions`")]).toEqual([surface, true]);
    expect(INBOX_QUESTIONS_HELP.split(INBOX_SCENARIO_TABLE_RULE)).toHaveLength(2);
    expect(INBOX_QUESTIONS_HELP).toContain(`${INBOX_OPTION_LINES_RULE}\n\n${INBOX_SCENARIO_TABLE_RULE}`);
  });

  test("Goal/Assumes, Details and several Shows (owner-approved 2026-12-09): every body and --help carry each once, Details right after Goal, no old one-picture or long-detail-in-the-file words", () => {
    const send = INBOX_DEFAULT_TOOLS.find((tool) => tool.name === "send_message")!;
    const bodyOf = (tool: { inputSchema: Record<string, unknown> } | null) =>
      ((tool!.inputSchema.properties ?? {}) as Record<string, { description?: string }>).body!.description!;
    const surfaces: Record<string, string> = {
      "plannotator inbox --help questions": INBOX_QUESTIONS_HELP,
      "plannotator inbox --help": SURFACES["plannotator inbox --help"]!,
    };
    for (const body of [bodyOf(inboxAgentTool(INBOX_DEFAULT_TOOLS)), bodyOf(modAgentTool(INBOX_DEFAULT_TOOLS)), bodyOf(send)]) {
      expect(body).toContain("`plannotator inbox --help questions`");
    }
    // The topic the bodies name is one the CLI answers.
    expect(inboxHelpTopic(["--help", "questions"])).toBe(INBOX_QUESTIONS_HELP);
    for (const [surface, text] of Object.entries(surfaces)) {
      for (const words of [INBOX_GOAL_ASSUMES_RULE, INBOX_DETAILS_RULE, INBOX_SHOWS_CLAUSE]) {
        expect([surface, words.slice(0, 40), text.split(words).length - 1]).toEqual([surface, words.slice(0, 40), 1]);
      }
      expect([surface, /\n(?:- )?On a decision that stops you[^\n]*\n(?:- )?When the person needs a list/.test(text)]).toEqual([surface, true]);
      expect([surface, /one picture or file|long detail in that file/.test(text)]).toEqual([surface, false]);
    }
  });
});

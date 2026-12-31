/**
 * The person's own rules ("Rules for your agents") in the Inbox note each
 * agent's instructions file holds. The failures these catch: a note with no
 * rules that is no longer byte for byte today's; an agent given another
 * agent's rules; rules that change in Settings but not in the note; a note the
 * person edited, locked or hard-linked rewritten; removal that leaves a byte
 * behind; an agent that gets the rules twice (note and reminder) or not at
 * all; Settings saying an agent gets them when it does not. Every case runs in
 * a scratch home (tests/helpers/fake-agents.ts); no Inbox is started.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_NOTE_AGENT_IDS, type InboxNoteAgentId } from "@plannotator/core/inbox-types";
import { inboxNoteFileOf, inboxReminderRulesFor, resolveInboxReminderText } from "@plannotator/shared/config";
import { INBOX_REMINDER_MAX_CHARS, INBOX_RULES_LEAD, inboxNoteHoldsRules, inboxReminderText } from "@plannotator/shared/inbox/connection";
import { AGENT_FILE_MAX_BYTES, readAgentFile } from "./agent-files";
import { inboxReminderRulesAfterNote } from "../../apps/hook/hooks/mod/enabled";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import {
  addInboxNote,
  INBOX_NOTE_BLOCK,
  INBOX_NOTE_BODY,
  INBOX_NOTE_EARLIER_BLOCKS,
  INBOX_NOTE_END,
  INBOX_NOTE_START,
  INBOX_NOTE_VERSION,
  inboxNoteBlockFor,
  inboxNoteBlockWith,
  inboxNoteBodyWith,
  inboxNoteHoldsAgentRules,
  inboxNoteRules,
  noteRulesStates,
  noteStatus,
  noteTarget,
  planInboxNoteRemoval,
  readInboxAgentNotes,
  refreshInboxNotes,
  removeInboxNote,
  sharedNoteRules,
} from "./inbox-agent-notes";
import { noteWithoutMarkers } from "../inbox/agents";
import { createAgentEnvironmentFor, type AgentEnvironment } from "./inbox-agents";
import { inboxRulesModel } from "./inbox-rules";
import { INBOX_MCP_RULES_ROOMS, inboxMcpInstructions, inboxMcpTierOf, resolveInboxMcpReminder, type InboxMcpClient } from "./inbox-mcp-instructions";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

let fake: FakeAgents;
let dataDir: string;
let e: AgentEnvironment;

beforeEach(() => {
  fake = createFakeAgents("plannotator-note-rules-");
  dataDir = join(fake.root, "data");
  mkdirSync(dataDir, { recursive: true });
  e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env });
});
afterEach(() => fake.remove());

const file = (...parts: string[]) => join(fake.home, ...parts);
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const read = (path: string) => readFileSync(path, "utf8");
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");
const count = (text: string, part: string) => text.split(part).length - 1;

const RULES = "Ask me before you delete any file.\nKeep messages under ten lines.";
const OTHER = "Only message me when you are blocked or done.";
const CLAUDE_ONLY = "Never send from reviewer sessions.";
const shared = (rules: string | null = RULES) => (rules === null ? {} : { prompts: { inbox: { rules } } });
const withClaude = { prompts: { inbox: { rules: RULES, runtimes: { "claude-code": { rules: CLAUDE_ONLY } } } } };

const CLAUDE_FILE = () => file(".claude", "rules", "plannotator-inbox.md");
const CODEX_FILE = () => file(".codex", "AGENTS.md");
const place = () => ({ env: fake.env, homeDir: fake.home });

describe("the block", () => {
  test("with no rules it is today's block byte for byte, for every agent", () => {
    for (const config of [{}, shared("   "), { prompts: { inbox: { runtimes: { pi: { rules: "  " } } } } }]) {
      for (const agent of INBOX_NOTE_AGENT_IDS) {
        expect(inboxNoteRules(agent, config)).toBeNull();
      }
      expect(inboxNoteBlockWith(null)).toBe(INBOX_NOTE_BLOCK);
      expect(inboxNoteBodyWith(null)).toBe(INBOX_NOTE_BODY);
    }
    // v14's hash (pinned in inbox-agent-notes-refresh.test.ts too): a note with no rules is today's block.
    expect(sha(inboxNoteBlockWith(inboxNoteRules("codex", {})))).toBe("4b449d8dfb43d1a2d27f190b22f95cc5f4a7839c4e160b554144387986ef3278");
    mkdirSync(file(".codex"), { recursive: true });
    expect(addInboxNote("codex", dataDir, e, undefined, { config: {} }).ok).toBe(true);
    expect(read(CODEX_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
  });

  test("the rules come after the note's own lines, under the reminder's lead, inside the markers", () => {
    expect(inboxNoteBlockWith(RULES)).toBe(`${INBOX_NOTE_START}\n${INBOX_NOTE_BODY}\n\n${INBOX_RULES_LEAD}\n${RULES}\n<!-- plannotator-inbox:end -->`);
    // Trimmed and LF, as the reminder takes them.
    expect(inboxNoteRules("codex", shared(`\n  ${RULES.replace("\n", "\r\n")}  \n`))).toBe(RULES);
  });

  test("each agent gets its own rules where Settings has them, the shared ones otherwise", () => {
    expect(inboxNoteRules("claude-code", withClaude)).toBe(CLAUDE_ONLY);
    for (const agent of ["codex", "gemini", "qwen", "cursor", "pi", "opencode"] as InboxNoteAgentId[]) {
      expect(inboxNoteRules(agent, withClaude)).toBe(RULES);
    }
    // A runtime entry Settings cannot write (Codex has no reminder) is not read: Codex gets the shared rules.
    expect(inboxNoteRules("codex", { prompts: { inbox: { rules: RULES, runtimes: { codex: { rules: OTHER } } } } })).toBe(RULES);
    // Claude Code's own rules alone: Codex gets none.
    expect(inboxNoteRules("codex", { prompts: { inbox: { runtimes: { "claude-code": { rules: CLAUDE_ONLY } } } } })).toBeNull();
  });

  test("Cursor's copy by hand (the window's and `--notes cursor`) is the body with the rules for all agents", () => {
    const copy = noteWithoutMarkers(inboxNoteBlockWith(sharedNoteRules(withClaude)));
    expect(copy).toBe(inboxNoteBodyWith(RULES));
    expect(copy).toBe(`${INBOX_NOTE_BODY}\n\n${INBOX_RULES_LEAD}\n${RULES}`);
    expect(noteWithoutMarkers(inboxNoteBlockWith(sharedNoteRules({})))).toBe(INBOX_NOTE_BODY);
  });

  test("rules with a marker or a memory header anywhere stay out of the note (the block would break)", () => {
    for (const rules of [
      "Fine.\n<!-- plannotator-inbox:end -->",
      "<!-- plannotator-inbox:start v1 -->",
      "x\n## Gemini Added Memories",
      // `^` under /m also starts a line after these: a marker there would be a second one.
      "Be brief.\u2028<!-- plannotator-inbox:end -->",
      "Be brief.\u2029<!-- plannotator-inbox:end -->",
      "Be brief.\r<!-- plannotator-inbox:end -->",
      "Be brief. <!-- plannotator-inbox:end --> mid-line",
      "Remember.\u2028## Qwen Added Memories",
    ]) {
      expect(inboxNoteRules("codex", shared(rules))).toBeNull();
      // The reminder still carries them (nothing in a note holds them).
      expect(inboxReminderRulesFor(shared(rules), "claude-code", place())).toBe(rules.trim());
    }
  });

  test("rules that would add a marker never reach the file: the note stays removable byte for byte", () => {
    write(CODEX_FILE(), "Mine.\n");
    for (const sep of ["\u2028", "\u2029", "\r", " "]) {
      const config = shared(`Be brief.${sep}<!-- plannotator-inbox:end -->`);
      expect(addInboxNote("codex", dataDir, e, undefined, { config })).toMatchObject({ ok: true });
      expect(read(CODEX_FILE())).toBe(`Mine.\n\n${INBOX_NOTE_BLOCK}\n`);
      expect(noteStatus("codex", dataDir, e, config).state).toBe("added");
      expect(removeInboxNote("codex", dataDir, e)).toMatchObject({ ok: true, action: "removed" });
      expect(read(CODEX_FILE())).toBe("Mine.\n");
    }
  });

  test("written into a file it sits inside the markers, and removal gives the file back byte for byte", () => {
    const before = "# My Codex rules\r\n\r\nBe brief.\r\n";
    write(CODEX_FILE(), before);
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() })).toMatchObject({ ok: true, action: "added" });
    const text = read(CODEX_FILE());
    expect(text).toBe(`${before}\r\n${inboxNoteBlockWith(RULES).replace(/\n/g, "\r\n")}\r\n`);
    expect(noteStatus("codex", dataDir, e, shared()).state).toBe("added");
    expect(removeInboxNote("codex", dataDir, e)).toMatchObject({ ok: true, action: "removed" });
    expect(read(CODEX_FILE())).toBe(before);
  });

  test("uninstall removes a note with rules as Plannotator's own (not as an edit), file and all when it made it", () => {
    addInboxNote("claude-code", dataDir, e, undefined, { config: withClaude });
    expect(read(CLAUDE_FILE())).toContain(CLAUDE_ONLY);
    const plan = planInboxNoteRemoval(dataDir, e, Object.fromEntries(INBOX_NOTE_AGENT_IDS.map((id) => [id, id])) as Record<InboxNoteAgentId, string>, withClaude);
    expect(plan.items.map((item) => item.describe)).toEqual([expect.not.stringContaining("you edited it")]);
    expect(plan.items[0]!.apply()).toMatchObject({ ok: true, action: "deleted" });
  });
});

describe("rules a note does not take: past what Settings saves, or past the file's size", () => {
  const LONG = "Ask me first.".padEnd(INBOX_REMINDER_MAX_CHARS + 1, " and again");
  const noteHolds = (agent: InboxNoteAgentId, config: object) => inboxNoteHoldsAgentRules(agent, e, config);

  test("rules longer than Settings saves (a hand-edited config.json): today's block, and nothing drops them because of the note", () => {
    expect(LONG.length).toBe(INBOX_REMINDER_MAX_CHARS + 1);
    mkdirSync(file(".codex"), { recursive: true });
    for (const agent of ["codex", "claude-code"] as const) {
      expect(addInboxNote(agent, dataDir, e, undefined, { config: shared(LONG) })).toMatchObject({ ok: true });
      expect(read(noteTarget(agent, e).path!)).toBe(`${INBOX_NOTE_BLOCK}\n`);
      expect(noteHolds(agent, shared(LONG))).toBe(false);
    }
    // The reminders' own check finds no rules in the note, and the MCP instructions get them as before.
    expect(inboxReminderRulesAfterNote(LONG, read(CLAUDE_FILE()))).toBe(LONG);
    expect(inboxReminderRulesFor(shared(LONG), "claude-code", place())).toBe(LONG);
    expect(resolveInboxMcpReminder(shared(LONG))).toEqual({ custom: null, rules: LONG });
    // A refresh to such rules puts today's block back; at the limit itself the note takes them.
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() })).toMatchObject({ ok: true, action: "updated" });
    expect(refreshInboxNotes(dataDir, e, { config: shared(LONG) }).find((r) => r.agent === "codex")?.result).toBe("refreshed");
    expect(read(CODEX_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
    const atLimit = LONG.slice(0, INBOX_REMINDER_MAX_CHARS);
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared(atLimit) })).toMatchObject({ ok: true, action: "updated" });
    expect(noteHolds("codex", shared(atLimit))).toBe(true);
  });

  /** The person's own Codex file, this many bytes short of the most Plannotator reads once today's block is added to it. */
  const nearlyFull = (spare: number) => {
    const text = `${"x".repeat(AGENT_FILE_MAX_BYTES - Buffer.byteLength(INBOX_NOTE_BLOCK) - 3 - spare)}\n`;
    write(CODEX_FILE(), text);
    return text;
  };

  test("a file near 1 MiB: the note goes in without the rules, stays readable and comes out byte for byte", () => {
    const before = nearlyFull(100);
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() })).toMatchObject({ ok: true, action: "added" });
    expect(read(CODEX_FILE())).toBe(`${before}\n${INBOX_NOTE_BLOCK}\n`);
    expect(statSync(CODEX_FILE()).size).toBeLessThanOrEqual(AGENT_FILE_MAX_BYTES);
    expect(readAgentFile(CODEX_FILE()).kind).toBe("file");
    expect(noteHolds("codex", shared())).toBe(false);
    // A refresh with the rules changes nothing: they still do not fit.
    expect(refreshInboxNotes(dataDir, e, { config: shared() }).map((r) => r.result)).toEqual(["current"]);
    expect(read(CODEX_FILE())).toBe(`${before}\n${INBOX_NOTE_BLOCK}\n`);
    expect(removeInboxNote("codex", dataDir, e)).toMatchObject({ ok: true, action: "removed" });
    expect(read(CODEX_FILE())).toBe(before);
  });

  test("a note with rules in a file that has grown: the refresh writes it without them, never past 1 MiB", () => {
    write(CODEX_FILE(), "Mine.\n");
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() })).toMatchObject({ ok: true, action: "added" });
    // The person's text above the note grows (the note with these rules still fits), then longer rules come.
    const grown = nearlyFull(400);
    write(CODEX_FILE(), `${grown}\n${inboxNoteBlockWith(RULES)}\n`);
    expect(readAgentFile(CODEX_FILE()).kind).toBe("file");
    const rules = "Only message me when you are blocked or done.\n".repeat(20).trim();
    expect(refreshInboxNotes(dataDir, e, { config: shared(rules) }).map((r) => r.result)).toEqual(["refreshed"]);
    expect(read(CODEX_FILE())).toBe(`${grown}\n${INBOX_NOTE_BLOCK}\n`);
    expect(readAgentFile(CODEX_FILE()).kind).toBe("file");
    // The record follows the block written, so the note is still Plannotator's own.
    expect(readInboxAgentNotes(dataDir).notes.codex?.block_sha256).toBe(sha(INBOX_NOTE_BLOCK));
    expect(noteStatus("codex", dataDir, e, shared(rules)).state).not.toBe("edited");
    expect(refreshInboxNotes(dataDir, e, { config: shared(rules) }).map((r) => r.result)).toEqual(["current"]);
  });

  test("a file even today's block would take past 1 MiB: nothing written", () => {
    const before = nearlyFull(-10);
    expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() })).toMatchObject({ ok: false });
    expect(read(CODEX_FILE())).toBe(before);
    expect(readInboxAgentNotes(dataDir).notes.codex).toBeUndefined();
  });
});

describe("rules change: the notes follow", () => {
  test("new rules rewrite every untouched note, records follow; no rules puts today's block back", () => {
    addInboxNote("claude-code", dataDir, e, undefined, { config: shared() });
    mkdirSync(file(".codex"), { recursive: true });
    addInboxNote("codex", dataDir, e, undefined, { config: shared() });
    const around = `Mine.\n\n${read(CODEX_FILE())}`;
    write(CODEX_FILE(), around);
    // Settings saves other rules (the save runs this refresh).
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => `${r.agent}:${r.result}`).sort()).toEqual(["claude-code:refreshed", "codex:refreshed"]);
    expect(read(CLAUDE_FILE())).toBe(`${inboxNoteBlockWith(OTHER)}\n`);
    expect(read(CODEX_FILE())).toBe(around.replace(inboxNoteBlockWith(RULES), inboxNoteBlockWith(OTHER)));
    expect(readInboxAgentNotes(dataDir).notes.codex?.block_sha256).toBe(sha(inboxNoteBlockWith(OTHER)));
    // A second start finds nothing to do.
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["current", "current"]);
    // Back to default: the block is today's again.
    refreshInboxNotes(dataDir, e, { config: {} });
    expect(read(CLAUDE_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
    expect(noteStatus("codex", dataDir, e, {}).state).toBe("added");
  });

  test("a note turned off gets nothing written; a removed block never comes back", () => {
    addInboxNote("claude-code", dataDir, e, undefined, { config: shared() });
    removeInboxNote("claude-code", dataDir, e);
    write(CODEX_FILE(), "Mine.\n");
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) })).toEqual([]);
    expect(read(CODEX_FILE())).toBe("Mine.\n");
  });

  test("config.json that cannot be read: nothing rewritten (a failed read is not \"no rules\")", () => {
    addInboxNote("claude-code", dataDir, e, undefined, { config: shared() });
    const before = read(CLAUDE_FILE());
    expect(refreshInboxNotes(dataDir, e, { config: null })).toEqual([]);
    expect(read(CLAUDE_FILE())).toBe(before);
    // The real read: config.json there but not JSON.
    const previous = process.env.PLANNOTATOR_DATA_DIR;
    const configDir = join(fake.root, "config-data");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.json"), '{ "prompts": { "inbox": { "rules": "half a write');
    process.env.PLANNOTATOR_DATA_DIR = configDir;
    try {
      expect(refreshInboxNotes(dataDir, e)).toEqual([]);
      expect(addInboxNote("claude-code", dataDir, e)).toMatchObject({ ok: false });
      expect(read(CLAUDE_FILE())).toBe(before);
      // Readable again (here: no rules at all): the refresh runs.
      writeFileSync(join(configDir, "config.json"), "{}");
      expect(refreshInboxNotes(dataDir, e).map((r) => r.result)).toEqual(["refreshed"]);
      expect(read(CLAUDE_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
    } finally {
      if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = previous;
    }
  });

  test("an edited note is left as the person wrote it, and Settings says so", () => {
    write(join(fake.bin, "claude"), "#!/bin/sh\n");
    chmodSync(join(fake.bin, "claude"), 0o755);
    addInboxNote("claude-code", dataDir, e, undefined, { config: shared() });
    const edited = read(CLAUDE_FILE()).replace("Keep messages under ten lines.", "Keep messages under five lines.");
    write(CLAUDE_FILE(), edited);
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) })).toEqual([{ agent: "claude-code", path: realpathSync(CLAUDE_FILE()), result: "edited" }]);
    expect(read(CLAUDE_FILE())).toBe(edited);
    // Adding it again keeps it too (kept-edited), as for any edited note.
    expect(addInboxNote("claude-code", dataDir, e, undefined, { config: shared(OTHER) })).toMatchObject({ ok: true, action: "kept-edited" });
    expect(noteRulesStates(dataDir, e, shared(OTHER))?.["claude-code"]).toEqual({ why: "edited", fix: true });
  });

  test("a read-only or hard-linked file is left alone and reads as not updated", () => {
    write(join(fake.bin, "claude"), "#!/bin/sh\n");
    chmodSync(join(fake.bin, "claude"), 0o755);
    addInboxNote("claude-code", dataDir, e, undefined, { config: shared() });
    const before = read(CLAUDE_FILE());
    chmodSync(CLAUDE_FILE(), 0o444);
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["read-only"]);
    expect(read(CLAUDE_FILE())).toBe(before);
    expect(noteRulesStates(dataDir, e, shared(OTHER))?.["claude-code"]).toEqual({ why: "stale", fix: true });
    chmodSync(CLAUDE_FILE(), 0o644);
    linkSync(CLAUDE_FILE(), file("dotfiles-copy.md"));
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["hard-linked"]);
    expect(read(CLAUDE_FILE())).toBe(before);
  });

  test("the auto path still skips a file that holds the note pasted without markers", () => {
    write(CODEX_FILE(), `Mine.\n\n${inboxNoteBodyWith(RULES)}\n`);
    const before = read(CODEX_FILE());
    expect(addInboxNote("codex", dataDir, e, undefined, { auto: true, config: shared() })).toMatchObject({ ok: false, skipped: true });
    expect(read(CODEX_FILE())).toBe(before);
  });

  const recordCodexNote = (block: string, version: number) => {
    write(CODEX_FILE(), `Mine.\n\n${block}\n`);
    const codex = { path: realpathSync(CODEX_FILE()), created: false, version, block_sha256: sha(block), at: "2026-11-29T00:00:00.000Z" };
    write(join(dataDir, "inbox", "agent-notes.json"), JSON.stringify({ v: 1, notes: { codex } }));
  };

  test("an earlier version Plannotator wrote moves to this version with the rules in one write", () => {
    recordCodexNote(INBOX_NOTE_EARLIER_BLOCKS[7]!, 8);
    expect(refreshInboxNotes(dataDir, e, { config: shared() }).map((r) => r.result)).toEqual(["refreshed"]);
    expect(read(CODEX_FILE())).toBe(`Mine.\n\n${inboxNoteBlockWith(RULES)}\n`);
  });

  const v9WithRules = INBOX_NOTE_EARLIER_BLOCKS[8]!.replace(INBOX_NOTE_END, `\n${INBOX_RULES_LEAD}\n${RULES}\n${INBOX_NOTE_END}`);

  test("a recorded v9 note with rules picks up both the new guidance and an additional rule", () => {
    recordCodexNote(v9WithRules, 9);
    const rules = `${RULES}\n${OTHER}`;
    const config = shared(rules);
    expect(refreshInboxNotes(dataDir, e, { config }).map((r) => r.result)).toEqual(["refreshed"]);
    expect(read(CODEX_FILE())).toBe(`Mine.\n\n${inboxNoteBlockWith(rules)}\n`);
    expect(readInboxAgentNotes(dataDir).notes.codex).toMatchObject({ version: INBOX_NOTE_VERSION, block_sha256: sha(inboxNoteBlockWith(rules)) });
    expect(refreshInboxNotes(dataDir, e, { config }).map((r) => r.result)).toEqual(["current"]);
  });

  test("a hand edit to the rules in a v9 note keeps the whole file as edited", () => {
    recordCodexNote(v9WithRules, 9);
    const edited = read(CODEX_FILE()).replace(RULES, "My hand-written rule.");
    write(CODEX_FILE(), edited);
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["edited"]);
    expect(read(CODEX_FILE())).toBe(edited);
    expect(readInboxAgentNotes(dataDir).notes.codex?.block_sha256).toBe(sha(v9WithRules));
  });

  test("a record left ahead of its note (a crash between the two writes) still owns the block before", () => {
    addInboxNote("codex", dataDir, e, undefined, { config: shared() });
    // The refresh wrote the record for OTHER, then died before the note's rename.
    const notes = readInboxAgentNotes(dataDir).notes;
    writeFileSync(
      join(dataDir, "inbox", "agent-notes.json"),
      JSON.stringify({ v: 1, notes: { codex: { ...notes.codex, block_sha256: sha(inboxNoteBlockWith(OTHER)), prior_sha256: notes.codex!.block_sha256 } } }),
    );
    expect(noteStatus("codex", dataDir, e, shared(OTHER)).state).toBe("added");
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["refreshed"]);
    expect(read(CODEX_FILE())).toBe(`${inboxNoteBlockWith(OTHER)}\n`);
  });

  test.each(["v9x", "v0", `v${INBOX_NOTE_VERSION + 1}`])("a malformed or newer version (%s) is left alone even with a matching hash", (version) => {
    const block = v9WithRules.replace("start v9", `start ${version}`);
    recordCodexNote(block, 9);
    expect(refreshInboxNotes(dataDir, e, { config: shared(OTHER) }).map((r) => r.result)).toEqual(["edited"]);
    expect(read(CODEX_FILE())).toBe(`Mine.\n\n${block}\n`);
  });

  test("a file two agents read carries the rules they share: Pi's own rules then go by its reminder", () => {
    mkdirSync(file(".codex"), { recursive: true });
    mkdirSync(file(".pi", "agent"), { recursive: true });
    addInboxNote("codex", dataDir, e, undefined, { config: shared() });
    symlinkSync(CODEX_FILE(), file(".pi", "agent", "AGENTS.md"));
    const config = { prompts: { inbox: { rules: RULES, runtimes: { pi: { rules: OTHER } } } } };
    expect(addInboxNote("pi", dataDir, e, undefined, { config })).toMatchObject({ ok: true });
    expect(read(CODEX_FILE())).toBe(`${inboxNoteBlockWith(RULES)}\n`);
    expect(refreshInboxNotes(dataDir, e, { config }).map((r) => r.result)).toEqual(["current", "current"]);
    expect(inboxReminderRulesFor(config, "pi", place())).toBe(OTHER);
  });
});

describe("the window's preview", () => {
  test("each agent's preview is what its file gets: a file two agents read shows the rules they share", () => {
    mkdirSync(file(".codex"), { recursive: true });
    mkdirSync(file(".pi", "agent"), { recursive: true });
    const config = { prompts: { inbox: { rules: RULES, runtimes: { pi: { rules: OTHER } } } } };
    expect(inboxNoteBlockFor("pi", dataDir, e, config)).toBe(inboxNoteBlockWith(OTHER));
    addInboxNote("codex", dataDir, e, undefined, { config });
    symlinkSync(CODEX_FILE(), file(".pi", "agent", "AGENTS.md"));
    addInboxNote("pi", dataDir, e, undefined, { config });
    expect(inboxNoteBlockFor("pi", dataDir, e, config)).toBe(read(CODEX_FILE()).trimEnd());
    expect(inboxNoteBlockFor("pi", dataDir, e, config)).toBe(inboxNoteBlockWith(RULES));
  });
});

describe("each agent gets its rules exactly once", () => {
  /** What one session of `host` reads: its note file as loaded, then its reminder. */
  const session = (host: "claude-code" | "pi" | "opencode", config: object, wakes = true) => {
    const note = inboxNoteFileOf(host, fake.env, fake.home);
    let fileText = "";
    try {
      fileText = note ? read(note) : "";
    } catch {
      // No file.
    }
    const rules = host === "claude-code" ? inboxReminderRulesAfterNote(inboxReminderRulesFor(config as never, host, { env: {}, homeDir: "/nonexistent" }), fileText || null) : inboxReminderRulesFor(config as never, host, place());
    return { fileText, reminder: resolveInboxReminderText(config as never, host, { wakes, rules }) };
  };
  const hosts = ["claude-code", "pi", "opencode"] as const;
  const noteFor = (host: (typeof hosts)[number], config: object) => {
    if (host === "opencode") write(file(".config", "opencode", "AGENTS.md"), "Mine.\n");
    if (host === "pi") mkdirSync(file(".pi", "agent"), { recursive: true });
    expect(addInboxNote(host, dataDir, e, undefined, { config }).ok).toBe(true);
  };

  for (const host of hosts) {
    test(`${host}: note with the rules → the reminder leaves them out, byte for byte today's line`, () => {
      noteFor(host, shared());
      const { fileText, reminder } = session(host, shared());
      expect(count(fileText + reminder, INBOX_RULES_LEAD)).toBe(1);
      expect(count(fileText + reminder, RULES)).toBe(1);
      expect(reminder).toBe(inboxReminderText(undefined, { wakes: true }));
    });

    test(`${host}: no note (never added, or turned off) → the reminder carries them, as before`, () => {
      expect(count(session(host, shared()).reminder, RULES)).toBe(1);
      noteFor(host, shared());
      removeInboxNote(host, dataDir, e);
      const { fileText, reminder } = session(host, shared());
      expect(count(fileText, RULES)).toBe(0);
      expect(reminder).toBe(`${inboxReminderText(undefined, { wakes: true })}\n\n${INBOX_RULES_LEAD}\n${RULES}`);
    });

    test(`${host}: a note with older rules (not updated yet) → the reminder carries the current ones`, () => {
      noteFor(host, shared(OTHER));
      const { fileText, reminder } = session(host, shared());
      expect(count(fileText + reminder, RULES)).toBe(1);
      expect(reminder.endsWith(`${INBOX_RULES_LEAD}\n${RULES}`)).toBe(true);
    });

    test(`${host}: a note edited so the rules are gone → the reminder carries them`, () => {
      noteFor(host, shared());
      const path = inboxNoteFileOf(host, fake.env, fake.home)!;
      write(path, read(path).replace(`\n\n${INBOX_RULES_LEAD}\n${RULES}`, ""));
      const { fileText, reminder } = session(host, shared());
      expect(count(fileText + reminder, RULES)).toBe(1);
    });
  }

  test("an agent's own rules: the note holds them and the reminder adds nothing", () => {
    noteFor("claude-code", withClaude);
    const { fileText, reminder } = session("claude-code", withClaude);
    expect(count(fileText + reminder, CLAUDE_ONLY)).toBe(1);
    expect(count(fileText + reminder, RULES)).toBe(0);
  });

  test("no rules: nothing read, the reminder and the note are today's", () => {
    noteFor("claude-code", {});
    const { fileText, reminder } = session("claude-code", {});
    expect(fileText).toBe(`${INBOX_NOTE_BLOCK}\n`);
    expect(reminder).toBe(inboxReminderText(undefined, { wakes: true }));
  });

  test("Codex and Gemini have no reminder: the note is their one way, with the shared rules", () => {
    mkdirSync(file(".codex"), { recursive: true });
    addInboxNote("codex", dataDir, e, undefined, { config: withClaude });
    addInboxNote("gemini", dataDir, e, undefined, { config: withClaude });
    for (const path of [CODEX_FILE(), file(".gemini", "GEMINI.md")]) {
      expect(count(read(path), RULES)).toBe(1);
      expect(read(path)).not.toContain(CLAUDE_ONLY);
    }
  });

  // Codex and Gemini CLI connected through MCP: the file the agent reads, found with ITS environment, then the
  // instructions one `initialize` on `/mcp` gets (inbox.ts: `inboxReminder` is resolveInboxMcpReminder(config.json),
  // and inbox-mcp.ts builds them for the client's tier). The Inbox cannot tell which file a connecting agent reads
  // (Codex starts its MCP server with a cleared environment, so no CODEX_HOME reaches the shim), so the instructions
  // always carry the rules: twice where the note holds them too, never none.
  const MCP_CLIENTS = { codex: { name: "codex-mcp-client", version: "0.165.0" }, gemini: { name: "gemini-cli-mcp-client", version: "0.0.1" } } as const;
  const mcpSession = (agent: keyof typeof MCP_CLIENTS, config: object, client: InboxMcpClient = MCP_CLIENTS[agent], agentEnvironment: AgentEnvironment = e) => {
    let fileText = "";
    try {
      fileText = read(noteTarget(agent, agentEnvironment).path!);
    } catch {
      // No file.
    }
    return { fileText, instructions: inboxMcpInstructions(resolveInboxMcpReminder(config), inboxMcpTierOf(client)) };
  };
  const mcpNoteFor = (agent: keyof typeof MCP_CLIENTS, config: object) => {
    mkdirSync(file(agent === "codex" ? ".codex" : ".gemini"), { recursive: true });
    expect(addInboxNote(agent, dataDir, e, undefined, { config }).ok).toBe(true);
  };
  /** The agent run with its own folder, not the one the Inbox wrote the note in. */
  const elsewhere = (agent: keyof typeof MCP_CLIENTS) => {
    const env = agent === "codex" ? { ...fake.env, CODEX_HOME: file("codex-elsewhere") } : { ...fake.env, GEMINI_CLI_HOME: file("gemini-elsewhere") };
    const other = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env });
    mkdirSync(join(noteTarget(agent, other).path!, ".."), { recursive: true });
    write(noteTarget(agent, other).path!, "Mine.\n");
    return other;
  };

  for (const agent of ["codex", "gemini"] as const) {
    test(`${agent} through MCP: note with the rules → the instructions carry them too (twice, never none), the person's reminder as well`, () => {
      mcpNoteFor(agent, shared());
      const { fileText, instructions } = mcpSession(agent, shared());
      expect(count(fileText, RULES)).toBe(1);
      expect(count(instructions, `${INBOX_RULES_LEAD}\n${RULES}`)).toBe(1);
      const withReminder = { prompts: { inbox: { rules: RULES, reminder: "Write to me in French." } } };
      mcpNoteFor(agent, withReminder);
      const both = mcpSession(agent, withReminder);
      expect(count(both.fileText + both.instructions, RULES)).toBe(2);
      expect(count(both.instructions, "Write to me in French.")).toBe(1);
    });

    test(`${agent} through MCP, run with ${agent === "codex" ? "another CODEX_HOME" : "another GEMINI_CLI_HOME"} than the Inbox's → it reads a file without them, and the instructions carry them`, () => {
      mcpNoteFor(agent, shared());
      expect(count(read(noteTarget(agent, e).path!), RULES)).toBe(1);
      const other = elsewhere(agent);
      expect(noteTarget(agent, other).path).not.toBe(noteTarget(agent, e).path);
      const { fileText, instructions } = mcpSession(agent, shared(), MCP_CLIENTS[agent], other);
      expect(fileText).toBe("Mine.\n");
      expect(count(fileText + instructions, RULES)).toBe(1);
      expect(instructions).toContain(`${INBOX_RULES_LEAD}\n${RULES}`);
    });

    test(`${agent} through MCP: no note (never added, or turned off) → the instructions carry them`, () => {
      expect(count(mcpSession(agent, shared()).instructions, RULES)).toBe(1);
      mcpNoteFor(agent, shared());
      removeInboxNote(agent, dataDir, e);
      const { fileText, instructions } = mcpSession(agent, shared());
      expect(count(fileText, RULES)).toBe(0);
      expect(instructions).toContain(`${INBOX_RULES_LEAD}\n${RULES}`);
    });

    test(`${agent} through MCP: a note with older rules → the instructions carry the current ones`, () => {
      mcpNoteFor(agent, shared(OTHER));
      const { fileText, instructions } = mcpSession(agent, shared());
      expect(count(fileText + instructions, RULES)).toBe(1);
      expect(instructions).toContain(`${INBOX_RULES_LEAD}\n${RULES}`);
    });

    test(`${agent} through MCP: a note edited so the rules are gone → the instructions carry them`, () => {
      mcpNoteFor(agent, shared());
      const path = noteTarget(agent, e).path!;
      write(path, read(path).replace(`\n\n${INBOX_RULES_LEAD}\n${RULES}`, ""));
      const { fileText, instructions } = mcpSession(agent, shared());
      expect(count(fileText + instructions, RULES)).toBe(1);
    });

  }

  test("through MCP: every client gets the rules, whatever the notes hold", () => {
    mcpNoteFor("codex", shared());
    mcpNoteFor("gemini", shared());
    for (const client of [
      { name: "Codex-MCP-Client" },
      { name: " gemini-cli-mcp-client" },
      { name: "qwen-cli-mcp-client-plannotator-inbox" },
      { name: "cursor-vscode" },
      { name: "claude-code", version: "2.1.323" },
      { name: "" },
      null,
    ]) {
      expect(count(mcpSession("codex", shared(), client).instructions, RULES)).toBe(1);
    }
  });

  test("the holds check reads the block only: the rules outside the markers do not count; CRLF and a BOM do not matter", () => {
    expect(inboxNoteHoldsRules(`${INBOX_NOTE_BLOCK}\n\n${INBOX_RULES_LEAD}\n${RULES}\n`, RULES)).toBe(false);
    expect(inboxNoteHoldsRules(`﻿Mine.\r\n\r\n${inboxNoteBlockWith(RULES).replace(/\n/g, "\r\n")}\r\n`, RULES)).toBe(true);
    expect(inboxNoteHoldsRules(`${inboxNoteBlockWith(RULES)}\n${inboxNoteBlockWith(RULES)}\n`, RULES)).toBe(false);
  });

  test("the hosts look in the very file the Inbox writes", () => {
    const env = { ...fake.env, CLAUDE_CONFIG_DIR: "~/claude-elsewhere", OPENCODE_CONFIG_DIR: "" };
    const other = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env });
    mkdirSync(file(".pi", "agent"), { recursive: true });
    write(file(".pi", "agent", "CLAUDE.md"), "Mine.\n");
    for (const agent of ["claude-code", "pi", "opencode"] as const) {
      for (const environment of [e, other]) {
        expect(inboxNoteFileOf(agent, environment.env, fake.home)).toBe(noteTarget(agent, environment).path);
      }
    }
  });
});

describe("Settings says who does not get them", () => {
  const wakes = { "claude-code": true, pi: true, opencode: true };
  const install = () => {
    write(join(fake.bin, "claude"), "#!/bin/sh\n");
    chmodSync(join(fake.bin, "claude"), 0o755);
    fake.install("codex", "gemini");
    mkdirSync(file(".cursor"), { recursive: true });
  };

  test("a note with the rules counts; no note and a reminder turned off do not; Cursor is never claimed either way", () => {
    install();
    mkdirSync(file(".codex"), { recursive: true });
    addInboxNote("codex", dataDir, e, undefined, { config: shared() });
    const notes = noteRulesStates(dataDir, e, shared())!;
    expect(notes).toEqual({ "claude-code": { why: "none", fix: true }, codex: "held", gemini: { why: "none", fix: true } });
    const on = { "claude-code": true, pi: true, opencode: true };
    expect(inboxRulesModel(shared(), wakes, { notes, on }).unsent).toEqual([{ agent: "gemini", slot: "shared", why: "none", fix: true }]);
    // Claude Code's reminder off and no note: not sent there either.
    expect(inboxRulesModel(shared(), wakes, { notes, on: { ...on, "claude-code": false } }).unsent?.map((u) => u.agent)).toEqual(["claude-code", "gemini"]);
  });

  test("an agent connected through MCP reads the rules in the MCP instructions (or its first tool result): no line, unless the reminder is off", () => {
    install();
    const notes = noteRulesStates(dataDir, e, shared())!;
    const on = { "claude-code": true, pi: true, opencode: true };
    // Codex and Gemini CLI with no note: "Not sent" while not connected through MCP, nothing for the one that is.
    expect(inboxRulesModel(shared(), wakes, { notes, on }).unsent?.map((u) => u.agent)).toEqual(["codex", "gemini"]);
    expect(inboxRulesModel(shared(), wakes, { notes, on, mcp: { gemini: true } }).unsent?.map((u) => u.agent)).toEqual(["codex"]);
    // The reminder off everywhere: the MCP instructions carry nothing of the person's, so the line is back.
    const off = { ...shared(), inboxReminder: false };
    expect(inboxRulesModel(off, wakes, { notes, on: { "claude-code": false, pi: false, opencode: false }, mcp: { gemini: true } }).unsent?.map((u) => u.agent)).toEqual(["claude-code", "codex", "gemini"]);
    // Rules past the MCP room of non-Claude clients: its first tool result carries them, so still no line.
    const long = shared("r".repeat(INBOX_MCP_RULES_ROOMS.other + 1));
    expect(inboxRulesModel(long, wakes, { notes, on, mcp: { gemini: true } }).unsent?.map((u) => u.agent)).toEqual(["codex"]);
  });

  test("never a fix Settings → Agents does not have: no file to put it in, or notes turned off", () => {
    install();
    fake.install("opencode");
    // OpenCode with no AGENTS.md: Plannotator never creates one.
    expect(noteRulesStates(dataDir, e, shared())?.opencode).toEqual({ why: "none", fix: false });
    const off = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, PLANNOTATOR_INBOX_NOTES: "0" } });
    expect(noteRulesStates(dataDir, off, shared())?.gemini).toEqual({ why: "none", fix: false });
  });

  test("only the person's own no is left unsaid: a file the automatic add skipped on purpose is named", () => {
    install();
    const declined = { ...shared(), inboxAgentNotes: { asked: ["gemini"] } };
    expect(noteRulesStates(dataDir, e, declined)?.gemini).toBeUndefined();
    // The automatic add records a read-only file as asked too: the rules do not arrive, so it is said.
    write(file(".gemini", "GEMINI.md"), "Mine.\n");
    chmodSync(file(".gemini", "GEMINI.md"), 0o444);
    expect(noteRulesStates(dataDir, e, declined)?.gemini).toEqual({ why: "none", fix: true });
    chmodSync(file(".gemini", "GEMINI.md"), 0o644);
    // The note pasted by hand without markers: named, and no switch offered (it would write a second note).
    write(file(".gemini", "GEMINI.md"), "Mine.\n\n## Plannotator Inbox\n\nThe note, pasted.\n");
    expect(noteRulesStates(dataDir, e, declined)?.gemini).toEqual({ why: "none", fix: false });
  });

  test("rules the note cannot carry are named, with no fix (no switch puts them there)", () => {
    install();
    mkdirSync(file(".codex"), { recursive: true });
    const refused = shared("Be brief.\u2028<!-- plannotator-inbox:end -->");
    addInboxNote("codex", dataDir, e, undefined, { config: refused });
    expect(noteRulesStates(dataDir, e, refused)).toEqual({
      "claude-code": { why: "none", fix: false },
      codex: { why: "stale", fix: false },
      gemini: { why: "none", fix: false },
    });
  });

  test("anything that throws while looking: no lines, never a broken Settings", () => {
    const broken = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env });
    (broken as { which: unknown }).which = () => {
      throw new Error("PATH lookup failed");
    };
    expect(noteRulesStates(dataDir, broken, shared())).toBeNull();
    expect(inboxRulesModel(shared(), wakes).unsent).toBeUndefined();
  });

});


describe("the Inbox's gate: no rules through a note until the person turned the Inbox on", () => {
  // The real rule (turned-on.ts): `0` turns off the test run's "a scratch data dir counts as on".
  const off = <T>(run: () => T): T => {
    const before = process.env.PLANNOTATOR_TEST_INBOX_ON;
    process.env.PLANNOTATOR_TEST_INBOX_ON = "0";
    try {
      return run();
    } finally {
      if (before === undefined) delete process.env.PLANNOTATOR_TEST_INBOX_ON;
      else process.env.PLANNOTATOR_TEST_INBOX_ON = before;
    }
  };
  const turnOn = () => {
    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "turned-on"), `${JSON.stringify({ on: true, by: "command" })}\n`);
  };

  test("an add, a refresh and the preview carry no rules while it is off, and the rules come once it is on", () => {
    mkdirSync(file(".codex"), { recursive: true });
    off(() => {
      // `plannotator inbox --notes codex` before the Inbox was ever turned on: today's block, no rules.
      expect(addInboxNote("codex", dataDir, e, undefined, { config: shared() }).ok).toBe(true);
      expect(read(CODEX_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
      // A refresh with rules set writes nothing new, and the preview shows no rules.
      expect(refreshInboxNotes(dataDir, e, { config: shared() }).map((r) => r.result)).toEqual(["current"]);
      expect(read(CODEX_FILE())).toBe(`${INBOX_NOTE_BLOCK}\n`);
      expect(inboxNoteBlockFor("codex", dataDir, e, shared())).toBe(INBOX_NOTE_BLOCK);
    });
    expect(existsSync(join(dataDir, "inbox", "turned-on"))).toBe(false);
    // The person's own `plannotator inbox` writes the mark: from then on the note carries the rules, once.
    off(() => {
      turnOn();
      expect(refreshInboxNotes(dataDir, e, { config: shared() }).map((r) => r.result)).toEqual(["refreshed"]);
      expect(count(read(CODEX_FILE()), RULES)).toBe(1);
      expect(count(read(CODEX_FILE()), INBOX_RULES_LEAD)).toBe(1);
    });
  });
});

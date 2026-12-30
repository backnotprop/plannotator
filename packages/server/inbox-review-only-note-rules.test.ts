/**
 * The person's rules in the Inbox note (inbox-agent-notes.ts) through code review only's notes queue
 * (inbox-review-only-notes.ts): the real notes in a scratch agent home (tests/helpers/fake-agents.ts), config.json in
 * a scratch PLANNOTATOR_DATA_DIR set inside each test and put back after it. No Inbox runs; no real file is touched.
 *
 * What regresses:
 *  - code review only: a note with the rules kept as the person's edit when it comes out (then put back with the old
 *    rules, read as edited for good); any of the person's rules written into a file while code review only (an add by
 *    hand, a refresh, a save of the rules); the rules not back with the note when the person goes back to the full
 *    Inbox;
 *  - an edited section of a note with the rules not put back exactly as the person left it, or rewritten with the
 *    rules afterwards (its record naming the person's text as Plannotator's);
 *  - a save of the rules writing the notes outside the queue, while another writer is halfway;
 *  - a refresh of a CRLF file writing the new block in other line endings.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { addInboxNote, INBOX_NOTE_BLOCK, inboxNoteBlockFor, inboxNoteBlockWith, noteStatus, noteTarget, refreshInboxNotes } from "./inbox-agent-notes";
import { createAgentEnvironmentFor, type AgentEnvironment } from "./inbox-agents";
import { createReviewOnly } from "./inbox-review-only";
import { createAgentNotes } from "./inbox-review-only-notes";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const RULES = "Ask me before you delete any file.\nKeep messages under ten lines.";
const OTHER = "Only message me when you are blocked or done.";
const MINE = "# My rules\n\nAlways run the tests.\n";
const AGENTS = ["gemini", "qwen", "pi"] as const;

let fake: FakeAgents;
let dataDir: string;
let configDir: string;
let e: AgentEnvironment;
let previousDataDir: string | undefined;
const written: string[] = [];

beforeEach(() => {
  fake = createFakeAgents("plannotator-review-only-rules-");
  dataDir = join(fake.root, "data");
  configDir = join(fake.root, "config-data");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  e = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: fake.env });
  // config.json, which the notes read their rules from, in this test's scratch folder only.
  previousDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = configDir;
});
afterEach(() => {
  if (previousDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = previousDataDir;
  for (const path of written) if (existsSync(path)) chmodSync(path, 0o644);
  written.length = 0;
  fake.remove();
});

const read = (path: string) => readFileSync(path, "utf8");
const writeConfig = (config: PlannotatorConfig) => writeFileSync(join(configDir, "config.json"), JSON.stringify(config));
const rules = (text: string) => ({ prompts: { inbox: { rules: text } } }) as PlannotatorConfig;

/** Gemini, Qwen Code and Pi, each with the person's own file and the note in it, carrying the rules config.json holds. */
function withNotes(): Record<(typeof AGENTS)[number], string> {
  fake.install(...AGENTS);
  const out = {} as Record<(typeof AGENTS)[number], string>;
  for (const id of AGENTS) {
    const path = noteTarget(id, e).path!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, MINE);
    written.push(path);
    expect(addInboxNote(id, dataDir, e)).toMatchObject({ ok: true });
    out[id] = path;
  }
  return out;
}

/** One computer, as inbox-review-only.test.ts makes it, whose config is config.json itself (the notes read it there). */
function computer(start: PlannotatorConfig, options: { markAsked?: () => Promise<void> } = {}) {
  let config: PlannotatorConfig = structuredClone(start);
  writeConfig(config);
  const save = (patch: Partial<PlannotatorConfig>) => {
    config = { ...config, ...structuredClone(patch) };
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete (config as Record<string, unknown>)[key];
    writeConfig(config);
  };
  const notes = createAgentNotes({
    dataDir,
    environment: e,
    reviewOnly: () => config.inboxReviewOnly === true,
    load: () => structuredClone(config),
    save,
    markAsked: async () => options.markAsked?.(),
    autoAdd: async () => undefined,
    stopped: () => false,
    retryMs: 60 * 60_000,
  });
  const reviewOnly = createReviewOnly({
    load: () => structuredClone(config),
    save,
    syncNotes: async () => {
      await notes.sync();
      await notes.auto();
    },
    changed: () => undefined,
  });
  return { notes, reviewOnly, config: () => config, set: save };
}

describe("code review only takes the note with the rules out, and puts it back with the rules of the day", () => {
  test("out as Plannotator's own (never kept as an edit); back with the rules set meanwhile, as the plain note comes back", async () => {
    writeConfig({ inboxCodeReview: true, ...rules(RULES) });
    const files = withNotes();
    for (const id of AGENTS) expect(read(files[id])).toBe(`${MINE}\n${inboxNoteBlockWith(RULES)}\n`);
    const one = computer({ inboxCodeReview: true, ...rules(RULES) });

    await one.reviewOnly.save({ on: false });
    for (const id of AGENTS) expect(read(files[id])).toBe(MINE);
    // Nothing kept as the person's edit: the note with the rules is Plannotator's.
    expect(one.config().inboxReviewOnlyNotes).toMatchObject({ for: "review_only", out: [] });
    expect(one.config().inboxReviewOnlyNotes?.edited ?? {}).toEqual({});

    // New rules while code review only: no file gets them.
    one.set(rules(OTHER));
    await one.notes.refresh();
    for (const id of AGENTS) expect(read(files[id])).toBe(MINE);

    await one.reviewOnly.save({ on: true });
    expect(one.config().inboxReviewOnlyNotes).toBeUndefined();
    for (const id of AGENTS) {
      expect(read(files[id])).toBe(`${MINE}\n${inboxNoteBlockWith(OTHER)}\n`);
      expect(noteStatus(id, dataDir, e).state).toBe("added");
    }
    // Plannotator's own from then on: the next rules reach it.
    one.set(rules(RULES));
    await one.notes.refresh();
    for (const id of AGENTS) expect(read(files[id])).toBe(`${MINE}\n${inboxNoteBlockWith(RULES)}\n`);
  });

  test("while code review only, an add by hand, a refresh and the preview carry none of the rules; the full Inbox brings them back", () => {
    writeConfig(rules(RULES));
    fake.install("gemini", "qwen");
    const gemini = noteTarget("gemini", e).path!;
    const qwen = noteTarget("qwen", e).path!;
    for (const path of [gemini, qwen]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, MINE);
    }
    // Qwen's note was written before the mode (with the rules), and is still there (left over).
    expect(addInboxNote("qwen", dataDir, e)).toMatchObject({ ok: true });
    expect(read(qwen)).toBe(`${MINE}\n${inboxNoteBlockWith(RULES)}\n`);

    writeConfig({ inboxReviewOnly: true, ...rules(RULES) });
    expect(addInboxNote("gemini", dataDir, e)).toMatchObject({ ok: true });
    expect(read(gemini)).toBe(`${MINE}\n${INBOX_NOTE_BLOCK}\n`);
    expect(refreshInboxNotes(dataDir, e).find((r) => r.agent === "qwen")?.result).toBe("refreshed");
    expect(read(qwen)).toBe(`${MINE}\n${INBOX_NOTE_BLOCK}\n`);
    expect(inboxNoteBlockFor("gemini", dataDir, e, { inboxReviewOnly: true, ...rules(RULES) })).toBe(INBOX_NOTE_BLOCK);

    writeConfig({ inboxReviewOnly: false, ...rules(RULES) });
    refreshInboxNotes(dataDir, e);
    for (const path of [gemini, qwen]) expect(read(path)).toBe(`${MINE}\n${inboxNoteBlockWith(RULES)}\n`);
  });
});

describe("a section the person edited in a note with the rules", () => {
  test("saved, taken out, and put back exactly as they left it; never rewritten with the rules after", async () => {
    writeConfig(rules(RULES));
    fake.install("gemini");
    const path = noteTarget("gemini", e).path!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, MINE);
    written.push(path);
    expect(addInboxNote("gemini", dataDir, e)).toMatchObject({ ok: true });
    writeFileSync(path, read(path).replace("Keep messages under ten lines.", "Keep messages under five lines."));
    const edited = read(path);
    const one = computer({ inboxCodeReview: true, ...rules(RULES) });

    await one.reviewOnly.save({ on: false });
    expect(read(path)).toBe(MINE);
    expect(Object.values(one.config().inboxReviewOnlyNotes?.edited ?? {})).toEqual([edited.slice(MINE.length + 1, -1)]);
    expect(Object.keys(one.config().inboxReviewOnlyNotes?.edited ?? {})).toEqual([realpathSync(path)]);

    one.set(rules(OTHER));
    await one.reviewOnly.save({ on: true });
    expect(read(path)).toBe(edited);
    expect(noteStatus("gemini", dataDir, e).state).toBe("edited");
    // Theirs: a save of other rules leaves it as it is.
    await one.notes.refresh();
    expect(read(path)).toBe(edited);
  });
});

describe("a save of the rules writes the notes in the queue", () => {
  test("it waits for the writer before it, and runs once that is done", async () => {
    writeConfig(rules(RULES));
    const files = withNotes();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const halfway = new Promise<void>((resolve) => (reached = resolve));
    const one = computer({ inboxCodeReview: true, ...rules(RULES) }, {
      markAsked: () => {
        reached();
        return held;
      },
    });
    // The switch to code review only is halfway (its list saved, no note out yet) when the rules are saved.
    const pass = one.reviewOnly.save({ on: false });
    await halfway;
    one.set(rules(OTHER));
    const refresh = one.notes.refresh();
    await Promise.resolve();
    for (const id of AGENTS) expect(read(files[id])).toBe(`${MINE}\n${inboxNoteBlockWith(RULES)}\n`);
    release();
    await Promise.all([pass, refresh]);
    // Out, and nothing written into them after.
    for (const id of AGENTS) expect(read(files[id])).toBe(MINE);
    one.notes.stop();
  });
});

describe("a refresh with new rules", () => {
  test("a CRLF file gets the new block in CRLF, every other byte as it was", () => {
    writeConfig(rules(RULES));
    fake.install("gemini");
    const path = noteTarget("gemini", e).path!;
    mkdirSync(dirname(path), { recursive: true });
    const before = "# Mine\r\n\r\nBe brief.\r\n";
    writeFileSync(path, before);
    expect(addInboxNote("gemini", dataDir, e)).toMatchObject({ ok: true });
    expect(read(path)).toBe(`${before}\r\n${inboxNoteBlockWith(RULES).replace(/\n/g, "\r\n")}\r\n`);
    writeConfig(rules(OTHER));
    expect(refreshInboxNotes(dataDir, e).map((r) => r.result)).toEqual(["refreshed"]);
    expect(read(path)).toBe(`${before}\r\n${inboxNoteBlockWith(OTHER).replace(/\n/g, "\r\n")}\r\n`);
  });
});

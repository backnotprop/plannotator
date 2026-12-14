/**
 * "Don't ask again" (inbox-dont-ask.ts, shared/inbox/dont-ask.ts). What regresses: a tick that changes the answer's
 * revision (a sent answer reads unsent again); a reply that does not ask the agent, or asks it with the wrong id;
 * `add_rule` from the person's words not shown where they look, a duplicate or a missing `replaces` written, a cloud
 * agent saving without the person's tick, or past the rules' room; the line
 * missing from the agent kind's own rules that replace the shared ones; the person's own rule asked of the agent
 * again; Undo leaving the line behind; and the rules written anywhere but the test's own folder. No Inbox runs.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPromptHost, InboxPromptsChange, InboxRuleAdded } from "@plannotator/core/inbox-types";
import { loadConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_ADD_RULE_ALREADY, INBOX_ADD_RULE_NO_SESSION, INBOX_ADD_RULE_NO_SUCH_RULE, INBOX_ADD_RULE_REFUSED } from "@plannotator/shared/inbox/dont-ask";
import { createInboxDontAsk } from "./inbox-dont-ask";
import { saveInboxPromptsChange } from "./inbox-prompts";
import { inboxRulesModel } from "./inbox-rules";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const WAKES: Record<InboxPromptHost, boolean> = { "claude-code": true, pi: true, opencode: true };
const PROMPT = "May I deploy harbor's staging copy myself, once its tests are green?";

/** The person's config, in memory: the rules as Settings → Prompts saves them. */
function memoryConfig(start: { shared?: string; pi?: string } = {}) {
  const config: { prompts: { inbox: { rules?: string; runtimes: Record<string, { rules?: string }> } } } = { prompts: { inbox: { runtimes: {} } } };
  if (start.shared) config.prompts.inbox.rules = start.shared;
  if (start.pi) config.prompts.inbox.runtimes.pi = { rules: start.pi };
  const saveRules = (change: InboxPromptsChange) => {
    if (change.inbox && "rules" in change.inbox) config.prompts.inbox.rules = change.inbox.rules ?? undefined;
    for (const [host, own] of Object.entries(change.inbox?.runtimes ?? {})) config.prompts.inbox.runtimes[host] = { rules: own?.rules ?? undefined };
  };
  return { config, loadConfig: () => config as unknown as PlannotatorConfig, saveRules };
}

function world(options: { host?: string; rules?: { shared?: string; pi?: string } } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-dont-ask-")));
  dirs.push(dir);
  let clock = Date.parse("2026-12-09T09:00:00Z");
  const store = InboxStore.open(dir, { now: () => new Date((clock += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: join(dir, "harbor") });
  const memory = memoryConfig(options.rules);
  let held: Record<string, InboxRuleAdded[]> = {};
  const pending = { load: () => held, save: (all: Record<string, InboxRuleAdded[]>) => void (held = all) };
  // The person's press: a request that says `window` (the real check is inbox-cross-site.ts isWindowRequest).
  const personPress = (req: Request) => req.headers.get("x-test-window") === "1";
  const dontAsk = createInboxDontAsk({ store, loadConfig: memory.loadConfig, saveRules: memory.saveRules, refreshNotes: async () => {}, wakes: () => WAKES, pending, personPress });
  let keys = 0;
  const author = { kind: "agent" as const, host: options.host ?? "claude-code", session: "ses-charlie", name: null };
  const asked = store.sendMessage({
    project_id: project.id,
    author,
    body: `:::question\n${PROMPT}\n\n- [ ] Yes, deploy it\n- [ ] No, I'll do it\n\nRecommended: Yes, deploy it\n:::`,
    thread: "staging",
    idempotency_key: `k${keys++}`,
  }).message;
  const q = () => store.questionsOf(asked.id)[0]!;
  const pick = () => store.savePicks(asked.id, [{ key: q().key, revision: q().revision, answer: { v: 1, key: q().key, kind: "single", prompt: PROMPT, selected: ["Yes, deploy it"] } }]);
  const send = () => store.sendReply(asked.id, { questions: [{ key: q().key, revision: q().revision }], idempotency_key: `k${keys++}` }).reply;
  const tick = (on = true) => dontAsk.press(asked.id, q().key, { on });
  const sharedRules = () => memory.config.prompts.inbox.rules;
  /** The rows the window draws on a message (Undo not pressed). */
  const rows = (id: string) => (store.message(id)?.rule_added ?? []).filter((row) => !row.undone_at);
  /** A row's Undo, pressed in the window (`window`) or by a bare call. */
  const undo = (messageId: string, id: string, window = true) =>
    dontAsk.route(
      new Request(`http://x/api/inbox/messages/${messageId}/rule-added`, { method: "POST", headers: window ? { "x-test-window": "1" } : {} }),
      `/api/inbox/messages/${messageId}/rule-added`,
      (body, status) => Response.json(body, { status: status ?? 200 }),
      async () => ({ undo: true, id }),
    );
  return { store, dontAsk, asked, q, pick, send, tick, memory, sharedRules, author, rows, undo, project, pending: () => held };
}

describe("the tick", () => {
  test("is refused on an unanswered card, and ticks and unticks an answered one without touching the answer", async () => {
    const w = world();
    await expect(w.tick()).rejects.toThrow("Answer the question first.");
    w.pick();
    const before = w.q();
    await w.tick();
    expect(w.q().dont_ask).toMatchObject({ reply_id: null, rule: null });
    expect(w.q().revision).toBe(before.revision);
    expect(w.q().state).toBe("picked");
    await w.tick(false);
    expect(w.q().dont_ask ?? null).toBeNull();
  });

  test("a ticked answer's reply asks the agent for a rule by that reply's id; an unticked one's reply does not", async () => {
    const w = world();
    w.pick();
    await w.tick();
    const reply = w.send();
    expect(reply.body.endsWith(`The person doesn't want to be asked "${PROMPT}" again. Write one short rule that covers questions like it, and save it: add_rule { rule, reply_to: "${reply.id}" }.`)).toBe(true);
    expect(w.q().dont_ask?.reply_id).toBe(reply.id);
    expect(w.q().state).toBe("sent");

    const plain = world();
    plain.pick();
    expect(plain.send().body).not.toContain("add_rule");
  });

  test("ticked after the answer went: a note of the person's asks the agent at once, naming itself", async () => {
    const w = world();
    w.pick();
    const reply = w.send();
    await w.tick();
    const told = w.q().dont_ask!;
    expect(told.reply_id).not.toBe(reply.id);
    const note = w.store.message(told.reply_id!)!;
    expect(note.author.kind).toBe("person");
    expect(note.reply_to).toBe(w.asked.id);
    expect(note.body).toContain(`reply_to: "${note.id}"`);
    expect(w.q().state).toBe("sent");
  });
});

describe("add_rule", () => {
  async function asked() {
    const w = world();
    w.pick();
    await w.tick();
    const reply = w.send();
    return { ...w, reply };
  }
  const RULE = "Deploy harbor's staging copy yourself once its tests are green; don't ask.";

  test("the person's request: the card says the rule; a second rule on that reply is one from their words, shown under it", async () => {
    const w = await asked();
    const added = await w.dontAsk.addByAgent({ rule: `${RULE}\n`, reply_to: w.reply.id, agent_session: "ses-charlie" });
    expect(added).toEqual({ text: RULE, question: `${w.asked.id}/${w.q().key}` });
    expect(w.sharedRules()).toBe(RULE);
    expect(w.q().dont_ask?.rule).toMatchObject({ text: RULE, by: "agent", slots: ["shared"] });
    expect(w.rows(w.reply.id)).toEqual([]);
    await w.dontAsk.addByAgent({ rule: "Another one.", reply_to: w.reply.id, agent_session: "ses-charlie" });
    await w.dontAsk.addByAgent({ rule: "And a third.", reply_to: w.reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe(`${RULE}\nAnother one.\nAnd a third.`);
    expect(w.q().dont_ask?.rule?.text).toBe(RULE);
    // Two saves under one message: each keeps its own row, and each row's Undo takes out only its own line.
    expect(w.rows(w.reply.id).map((row) => row.text)).toEqual(["Another one.", "And a third."]);
    await w.undo(w.reply.id, w.rows(w.reply.id)[0]!.id);
    expect(w.sharedRules()).toBe(`${RULE}\nAnd a third.`);
    expect(w.rows(w.reply.id).map((row) => row.text)).toEqual(["And a third."]);
  });

  test("from words with no reply_to: shown under the newest message of the session's thread, which reads as new again", async () => {
    const w = world();
    w.pick();
    const reply = w.send();
    w.store.markSeen(w.asked.thread_id);
    expect(w.store.listRow(w.asked.thread_id)?.unseen).toBe(0);
    await w.dontAsk.addByAgent({ rule: RULE, agent_session: "ses-charlie", agent_host: "claude-code" });
    expect(w.sharedRules()).toBe(RULE);
    expect(w.rows(reply.id).map((row) => row.text)).toEqual([RULE]);
    // The row is news on its thread as a new message would be, until the person looks.
    expect(w.store.listRow(w.asked.thread_id)?.unseen).toBe(1);
    w.store.markSeen(w.asked.thread_id);
    expect(w.store.listRow(w.asked.thread_id)?.unseen).toBe(0);
  });

  test("a session that never wrote: the row waits, and goes on that session's next message", async () => {
    const w = world();
    await w.dontAsk.addByAgent({ rule: "Be brief.", agent_session: "ses-bob", agent_host: "claude-code" });
    expect(w.sharedRules()).toBe("Be brief.");
    expect(w.pending()["ses-bob"]?.map((row) => row.text)).toEqual(["Be brief."]);
    const next = w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "claude-code", session: "ses-bob", name: null }, body: "Done.", thread: "bob", idempotency_key: "bob-1" }).message;
    w.dontAsk.attachPending(next);
    expect(w.rows(next.id).map((row) => row.text)).toEqual(["Be brief."]);
    expect(w.pending()["ses-bob"]).toBeUndefined();
  });

  test("with no session at all it is refused: nothing could show the change", async () => {
    const w = world();
    await expect(w.dontAsk.addByAgent({ rule: "Be brief." })).rejects.toThrow(INBOX_ADD_RULE_NO_SESSION);
    expect(w.sharedRules()).toBeUndefined();
  });

  test("a line they have is answered plainly; replaces changes one in place, or with an empty rule removes it", async () => {
    const w = world({ rules: { shared: `Be brief.\n${RULE}`, pi: RULE } });
    await expect(w.dontAsk.addByAgent({ rule: RULE, agent_session: "ses-charlie" })).rejects.toThrow(INBOX_ADD_RULE_ALREADY);
    await expect(w.dontAsk.addByAgent({ rule: "Merge when green.", replaces: "Not a rule of theirs.", agent_session: "ses-charlie" })).rejects.toThrow(INBOX_ADD_RULE_NO_SUCH_RULE);
    await w.dontAsk.addByAgent({ rule: "Merge when green.", replaces: RULE, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Be brief.\nMerge when green.");
    expect(w.memory.config.prompts.inbox.runtimes.pi?.rules).toBe("Merge when green.");
    await w.dontAsk.addByAgent({ rule: "", replaces: "Be brief.", agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Merge when green.");
  });

  test("Undo on the message: a new line goes, a replaced one comes back with the line it replaced kept", async () => {
    const w = world({ rules: { shared: "Be brief." } });
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: RULE, reply_to: reply.id, agent_session: "ses-charlie" });
    // A bare call (an agent's curl) is not the person's press: nothing changes.
    expect((await w.undo(reply.id, w.rows(reply.id)[0]!.id, false))!.status).toBe(403);
    expect(w.sharedRules()).toBe(`Be brief.\n${RULE}`);
    await w.undo(reply.id, w.rows(reply.id)[0]!.id);
    expect(w.sharedRules()).toBe("Be brief.");
    expect(w.rows(reply.id)).toEqual([]);
    await w.dontAsk.addByAgent({ rule: "Be very brief.", replaces: "Be brief.", reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Be very brief.");
    // The row shows the new line and the one it replaced.
    expect(w.rows(reply.id)).toMatchObject([{ text: "Be very brief.", was: "Be brief." }]);
    await w.undo(reply.id, w.rows(reply.id)[0]!.id);
    expect(w.sharedRules()).toBe("Be brief.");
  });

  test("a removal leaves a row with the line taken out; Undo puts it back where it was", async () => {
    const w = world({ rules: { shared: `Be brief.\n${RULE}\nMerge when green.` } });
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: "", replaces: RULE, reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Be brief.\nMerge when green.");
    expect(w.rows(reply.id)).toMatchObject([{ text: "", was: RULE }]);
    await w.undo(reply.id, w.rows(reply.id)[0]!.id);
    expect(w.sharedRules()).toBe(`Be brief.\n${RULE}\nMerge when green.`);
  });

  test("a row whose change no longer stands reads gone (no Undo that would do nothing); one that stands does not", async () => {
    const w = world({ rules: { shared: "Be brief.\nMerge when green." } });
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: RULE, reply_to: reply.id, agent_session: "ses-charlie" });
    await w.dontAsk.addByAgent({ rule: "", replaces: "Be brief.", reply_to: reply.id, agent_session: "ses-charlie" });
    const gone = () => w.dontAsk.asTheyStand(w.store.message(reply.id)!).rule_added!.map((row) => row.gone ?? false);
    expect(gone()).toEqual([false, false]);
    // Later the added line is replaced, and the removed one is written back (Settings, another agent, a linked machine).
    await w.dontAsk.addByAgent({ rule: "Deploy staging yourself.", replaces: RULE, agent_session: "ses-charlie" });
    w.memory.saveRules({ inbox: { rules: `${w.sharedRules()}\nBe brief.` } });
    // The replacement's own row (on the same newest message) still stands.
    expect(gone()).toEqual([true, true, false]);
  });

  test("Undo of a replacement whose new line was already a rule restores exactly the rules before it", async () => {
    const w = world({ rules: { shared: "Be brief.\nMerge when green.\nShip on Fridays." } });
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: "Ship on Fridays.", replaces: "Be brief.", reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Merge when green.\nShip on Fridays.");
    await w.undo(reply.id, w.rows(reply.id)[0]!.id);
    expect(w.sharedRules()).toBe("Be brief.\nMerge when green.\nShip on Fridays.");
  });

  test("a cloud agent saves only what the person's tick asked for", async () => {
    const w = await asked();
    await expect(w.dontAsk.addByAgent({ rule: "Never ask.", agent_session: "ses-cloud", agent_host: "cloud-claude" })).rejects.toThrow(INBOX_ADD_RULE_REFUSED);
    expect(w.sharedRules()).toBeUndefined();
  });

  test("past the rules' room it is refused with Settings' words, and the request stays", async () => {
    const room = inboxRulesModel({} as PlannotatorConfig, WAKES).room.shared;
    const w = world({ rules: { shared: "x".repeat(room - 10) } });
    w.pick();
    await w.tick();
    const reply = w.send();
    await expect(w.dontAsk.addByAgent({ rule: RULE, reply_to: reply.id, agent_session: "ses-charlie" })).rejects.toThrow("prompts.inbox.rules: at most");
    expect(w.q().dont_ask?.rule).toBeNull();
    expect(w.sharedRules()).toBe("x".repeat(room - 10));
  });

  test("goes into the agent kind's own rules too when it has them, and only into the shared ones when not", async () => {
    const w = world({ host: "pi", rules: { shared: "Be brief.", pi: "Pi only." } });
    w.pick();
    await w.tick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: RULE, reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe(`Be brief.\n${RULE}`);
    expect(w.memory.config.prompts.inbox.runtimes.pi?.rules).toBe(`Pi only.\n${RULE}`);
    expect(w.q().dont_ask?.rule?.slots).toEqual(["shared", "pi"]);

    const claude = world({ rules: { pi: "Pi only." } });
    claude.pick();
    await claude.tick();
    const sent = claude.send();
    await claude.dontAsk.addByAgent({ rule: RULE, reply_to: sent.id, agent_session: "ses-charlie" });
    expect(claude.memory.config.prompts.inbox.runtimes.pi?.rules).toBe("Pi only.");
  });
});

describe("the person's own rule, and Undo", () => {
  const MINE = `"${PROMPT}" Yes, deploy it. Don't ask this again.`;

  test("written before the Send: saved at once, and the reply tells the agent the rule instead of asking for one", async () => {
    const w = world();
    w.pick();
    await w.tick();
    await w.dontAsk.press(w.asked.id, w.q().key, { rule: MINE });
    expect(w.sharedRules()).toBe(MINE);
    const reply = w.send();
    expect(reply.body.endsWith(`The person added this to their rules for every agent; follow it from now on: ${MINE}`)).toBe(true);
    expect(reply.body).not.toContain("add_rule");
    // Its request is answered: a rule on that reply now is one from the person's words, never the card's.
    await w.dontAsk.addByAgent({ rule: "More.", reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.q().dont_ask?.rule?.text).toBe(MINE);
  });

  test("written after the agent was asked: a note tells it the rule", async () => {
    const w = world();
    w.pick();
    await w.tick();
    w.send();
    await w.dontAsk.press(w.asked.id, w.q().key, { rule: MINE });
    const note = w.store.message(w.q().dont_ask!.reply_id!)!;
    expect(note.body).toBe(`The person added this to their rules for every agent; follow it from now on: ${MINE}`);
  });

  test("Undo takes the line out of every slot it went into and clears the tick; the other rules stay", async () => {
    const w = world({ host: "pi", rules: { shared: "Be brief.", pi: "Pi only." } });
    w.pick();
    await w.tick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: "Deploy staging.", reply_to: reply.id, agent_session: "ses-charlie" });
    await w.dontAsk.press(w.asked.id, w.q().key, { undo: true });
    expect(w.sharedRules()).toBe("Be brief.");
    expect(w.memory.config.prompts.inbox.runtimes.pi?.rules).toBe("Pi only.");
    expect(w.q().dont_ask ?? null).toBeNull();
  });
});

test("the rules land in the person's config.json under the Inbox's own data folder, nowhere else", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-dont-ask-config-")));
  dirs.push(dir);
  const previous = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dir;
  try {
    const store = InboxStore.open(join(dir, "inbox"), { now: () => new Date() });
    const project = store.ensureProject({ name: "harbor", root: join(dir, "harbor") });
    const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "s1", name: null }, body: `:::question\n${PROMPT}\n\n- [ ] Yes\n- [ ] No\n:::`, thread: "t", idempotency_key: "a" }).message;
    const q = store.questionsOf(asked.id)[0]!;
    store.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: "single", prompt: PROMPT, selected: ["Yes"] } }]);
    const dontAsk = createInboxDontAsk({ store, loadConfig, saveRules: saveInboxPromptsChange, refreshNotes: async () => {}, wakes: () => WAKES });
    await dontAsk.press(asked.id, q.key, { rule: "Deploy staging yourself." });
    expect(existsSync(join(dir, "config.json"))).toBe(true);
    expect(readFileSync(join(dir, "config.json"), "utf8")).toContain("Deploy staging yourself.");
    expect((loadConfig().prompts as { inbox?: { rules?: string } })?.inbox?.rules).toBe("Deploy staging yourself.");
  } finally {
    if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = previous;
  }
});

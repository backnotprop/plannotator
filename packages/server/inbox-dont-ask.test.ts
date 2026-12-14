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
import type { InboxPromptHost, InboxPromptsChange } from "@plannotator/core/inbox-types";
import { loadConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_ADD_RULE_ALREADY, INBOX_ADD_RULE_NO_SUCH_RULE, INBOX_ADD_RULE_REFUSED } from "@plannotator/shared/inbox/dont-ask";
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
  const dontAsk = createInboxDontAsk({ store, loadConfig: memory.loadConfig, saveRules: memory.saveRules, refreshNotes: async () => {}, wakes: () => WAKES });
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
  return { store, dontAsk, asked, q, pick, send, tick, memory, sharedRules, author };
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
    expect(w.store.message(w.reply.id)?.rule_added ?? null).toBeNull();
    await w.dontAsk.addByAgent({ rule: "Another one.", reply_to: w.reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe(`${RULE}\nAnother one.`);
    expect(w.q().dont_ask?.rule?.text).toBe(RULE);
    expect(w.store.message(w.reply.id)?.rule_added).toMatchObject({ text: "Another one.", was: null, slots: ["shared"] });
  });

  test("from words with no reply_to: saved, and shown under the newest message of the session's thread", async () => {
    const w = world();
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: RULE, agent_session: "ses-charlie", agent_host: "claude-code" });
    expect(w.sharedRules()).toBe(RULE);
    expect(w.store.message(reply.id)?.rule_added?.text).toBe(RULE);
    // A session that never wrote here: saved all the same (Settings shows it), on no message.
    await w.dontAsk.addByAgent({ rule: "Be brief.", agent_session: "ses-bob" });
    expect(w.sharedRules()).toBe(`${RULE}\nBe brief.`);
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

  test("Undo on the message: a new line goes, a changed one goes back to what it was", async () => {
    const w = world({ rules: { shared: "Be brief." } });
    w.pick();
    const reply = w.send();
    await w.dontAsk.addByAgent({ rule: RULE, reply_to: reply.id, agent_session: "ses-charlie" });
    const undo = () => w.dontAsk.route(new Request(`http://x/api/inbox/messages/${reply.id}/rule-added`, { method: "POST" }), `/api/inbox/messages/${reply.id}/rule-added`, (body) => Response.json(body), async () => ({ undo: true }));
    await undo();
    expect(w.sharedRules()).toBe("Be brief.");
    expect(w.store.message(reply.id)?.rule_added).toBeNull();
    await w.dontAsk.addByAgent({ rule: "Be very brief.", replaces: "Be brief.", reply_to: reply.id, agent_session: "ses-charlie" });
    expect(w.sharedRules()).toBe("Be very brief.");
    await undo();
    expect(w.sharedRules()).toBe("Be brief.");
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

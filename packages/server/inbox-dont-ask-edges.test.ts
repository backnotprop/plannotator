/**
 * "Don't ask again" at its edges (inbox-dont-ask.ts, shared/inbox/dont-ask.ts, take-back.ts, the store's Re-ask and
 * picks). What regresses: a card left ticked when no agent will ever be asked (a taken-back reply or note, a Re-ask, a
 * skip); a person's rule written over a Send that landed during its save;
 * one request saving two rules (parallel `add_rule` calls, or a line the rules already hold); a rule that carries
 * invisible bidi or zero-width characters, or a note marker that drops every rule from the agents' notes; Undo
 * rewriting rules the person changed in Settings; and the "Write it yourself" draft reading like a transcript.
 * No Inbox runs.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxPromptHost, InboxPromptsChange } from "@plannotator/core/inbox-types";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxDontAskDraft } from "@plannotator/shared/inbox/dont-ask";
import { createInboxDontAsk } from "./inbox-dont-ask";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const WAKES: Record<InboxPromptHost, boolean> = { "claude-code": true, pi: true, opencode: true };
const PROMPT = "May I deploy harbor's staging copy myself, once its tests are green?";
const RULE = "Deploy harbor's staging copy yourself once its tests are green.";
const SESSION = "ses-charlie";

function world(options: { shared?: string; refresh?: () => Promise<unknown> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-dont-ask-edges-")));
  dirs.push(dir);
  let clock = Date.parse("2026-12-09T09:00:00Z");
  const store = InboxStore.open(dir, { now: () => new Date((clock += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: join(dir, "harbor") });
  const config: { prompts: { inbox: { rules?: string } } } = { prompts: { inbox: options.shared ? { rules: options.shared } : {} } };
  let saves = 0;
  const saveRules = (change: InboxPromptsChange) => {
    saves++;
    if (change.inbox && "rules" in change.inbox) config.prompts.inbox.rules = change.inbox.rules ?? undefined;
  };
  const dontAsk = createInboxDontAsk({ store, loadConfig: () => config as unknown as PlannotatorConfig, saveRules, refreshNotes: options.refresh ?? (async () => {}), wakes: () => WAKES });
  let keys = 0;
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: SESSION, name: null },
    body: `:::question\n${PROMPT}\n\n- [ ] Yes, deploy it\n- [ ] No, I'll do it\n:::\n\n:::question\nWhich branch?\n\n- [ ] main\n- [ ] dev\n:::`,
    thread: "staging",
    idempotency_key: `k${keys++}`,
  }).message;
  const q = () => store.questionsOf(asked.id)[0]!;
  const answer = (selected: string[], skipped = false) =>
    store.savePicks(asked.id, [{ key: q().key, revision: q().revision, answer: { v: 1, key: q().key, kind: "single", prompt: PROMPT, selected, ...(skipped ? { skipped: true } : {}) } }]);
  const pick = () => answer(["Yes, deploy it"]);
  const send = () => store.sendReply(asked.id, { questions: [{ key: q().key, revision: q().revision }], idempotency_key: `k${keys++}` }).reply;
  const tick = () => dontAsk.press(asked.id, q().key, { on: true });
  const add = (reply: string, rule = RULE) => dontAsk.addByAgent({ rule, reply_to: reply, agent_session: SESSION });
  return { store, dontAsk, asked, q, answer, pick, send, tick, add, config, saves: () => saves, key: () => `k${keys++}` };
}

describe("a tick no agent will be asked about", () => {
  test("Take back, then Send again: the new reply asks, and add_rule takes its id", async () => {
    const w = world();
    w.pick();
    await w.tick();
    const first = w.send();
    w.store.takeBack(first.id);
    expect(w.q().dont_ask).toMatchObject({ reply_id: null, rule: null });
    const second = w.send();
    expect(second.body).toContain(`add_rule { rule, reply_to: "${second.id}" }`);
    expect(await w.add(second.id)).toEqual({ text: RULE, question: `${w.asked.id}/${w.q().key}` });
  });

  test("a Re-ask carries the ticked pick's request; redirected to another session it asks none and the tick goes", async () => {
    const w = world();
    w.pick();
    await w.tick();
    const note = w.store.sendReask(w.asked.id, { idempotency_key: w.key() }).reply;
    expect(note.body).toContain(`add_rule { rule, reply_to: "${note.id}" }`);
    expect(w.q().dont_ask?.reply_id).toBe(note.id);
    expect((await w.add(note.id)).text).toBe(RULE);

    const other = world();
    other.pick();
    await other.tick();
    const redirected = other.store.sendReask(other.asked.id, { idempotency_key: other.key(), to: { host: "codex", session: "ses-bob" } }).reply;
    expect(redirected.body).not.toContain("add_rule");
    expect(other.q().dont_ask ?? null).toBeNull();
  });

  test("Take back of the Inbox's own note on a sent answer: the tick goes; a rule the person wrote stays", async () => {
    const w = world();
    w.pick();
    w.send();
    await w.tick();
    const note = w.q().dont_ask!.reply_id!;
    expect(w.store.message(note)?.run_note).toBe(true);
    w.store.takeBack(note);
    expect(w.q().dont_ask ?? null).toBeNull();

    const own = world();
    own.pick();
    own.send();
    await own.dontAsk.press(own.asked.id, own.q().key, { rule: RULE });
    own.store.takeBack(own.q().dont_ask!.reply_id!);
    expect(own.q().dont_ask).toMatchObject({ reply_id: null, rule: { text: RULE, by: "person" } });
  });

  test("an answer turned Skip takes the tick with it", async () => {
    const w = world();
    w.pick();
    await w.tick();
    w.answer([], true);
    expect(w.q().dont_ask ?? null).toBeNull();
  });
});

describe("one request, one line", () => {
  test("two parallel add_rule calls: one answers the card's request, the other is a rule of its own; neither line is lost", async () => {
    const w = world({ refresh: () => new Promise((resolve) => setTimeout(resolve, 5)) });
    w.pick();
    await w.tick();
    const reply = w.send();
    const results = await Promise.all([w.add(reply.id), w.add(reply.id, "Another rule.")]);
    expect(results.filter((r) => r.question !== null)).toHaveLength(1);
    expect(w.config.prompts.inbox.rules).toBe(`${RULE}\nAnother rule.`);
    expect(w.q().dont_ask?.rule?.text).toBe(RULE);
  });

  test("a Send that lands while the person's own rule saves: the agent is told the rule, not left asked for one", async () => {
    let release = () => {};
    const w = world({ refresh: () => new Promise<void>((resolve) => (release = resolve)) });
    w.pick();
    await w.tick();
    const adding = w.dontAsk.press(w.asked.id, w.q().key, { rule: RULE });
    const reply = w.send();
    expect(w.q().dont_ask?.reply_id).toBe(reply.id);
    release();
    await adding;
    const told = w.q().dont_ask!;
    expect(told.rule).toMatchObject({ text: RULE, by: "person" });
    expect(told.reply_id).not.toBeNull();
    expect(w.store.message(told.reply_id!)?.body).toContain(RULE);
  });

  test("a rule the rules already hold is not added twice, and the card still says it is in", async () => {
    const w = world({ shared: `Be brief.\n${RULE}` });
    w.pick();
    await w.tick();
    const reply = w.send();
    await w.add(reply.id);
    expect(w.config.prompts.inbox.rules).toBe(`Be brief.\n${RULE}`);
    expect(w.q().dont_ask?.rule).toMatchObject({ text: RULE, slots: [] });
    // Undo takes out nothing it did not put in.
    await w.dontAsk.press(w.asked.id, w.q().key, { undo: true });
    expect(w.config.prompts.inbox.rules).toBe(`Be brief.\n${RULE}`);
  });
});

describe("what a rule may hold", () => {
  test("bidi and zero-width characters are dropped", async () => {
    const w = world();
    w.pick();
    await w.tick();
    const reply = w.send();
    expect((await w.add(reply.id, "Deploy‮ staging​ yourself.﻿")).text).toBe("Deploy staging yourself.");
  });

  test("a note marker or a memory header is refused with plain words, and the request stays", async () => {
    const w = world();
    w.pick();
    await w.tick();
    const reply = w.send();
    await expect(w.add(reply.id, "Fine <!-- plannotator-inbox:start --> here.")).rejects.toThrow('rule: it cannot hold "<!-- plannotator-inbox:". Word it another way.');
    await expect(w.add(reply.id, "## Gemini Added Memories")).rejects.toThrow("Word it another way.");
    expect(w.config.prompts.inbox.rules).toBeUndefined();
    expect((await w.add(reply.id)).text).toBe(RULE);
  });
});

test("Undo after the person changed the line in Settings: their rules are left as they are, and the tick goes", async () => {
  const w = world();
  w.pick();
  await w.tick();
  const reply = w.send();
  await w.add(reply.id);
  w.config.prompts.inbox.rules = "Deploy staging yourself, but tell me after.";
  const saves = w.saves();
  await w.dontAsk.press(w.asked.id, w.q().key, { undo: true });
  expect(w.saves()).toBe(saves);
  expect(w.config.prompts.inbox.rules).toBe("Deploy staging yourself, but tell me after.");
  expect(w.q().dont_ask ?? null).toBeNull();
});

test('"Write it yourself" starts from the question that asks and the answer, unquoted', () => {
  const yes = { v: 1, key: "q", kind: "single", prompt: PROMPT, selected: ["Yes, deploy it"] } as never;
  expect(inboxDontAskDraft(PROMPT, yes)).toBe(`${PROMPT} Yes, deploy it. Don't ask again.`);
  expect(inboxDontAskDraft(`The tests passed.\n\n${PROMPT}`, yes)).toBe(`${PROMPT} Yes, deploy it. Don't ask again.`);
  expect(inboxDontAskDraft("Pick a database", { v: 1, key: "q", kind: "single", prompt: "", selected: ["Postgres"] } as never)).toBe("Pick a database: Postgres. Don't ask again.");
});

/**
 * The usage report's version-4 facts (inbox-usage-keeping-up.ts), on hand-built
 * stores with known answers, and how they ride the report. Guards: each count
 * says what it should at its edges (the end of the day, 7 days idle, waiting on
 * the person at the end of the day, 5 minutes,
 * an hour, a day, a question answered across midnight, superseded and withdrawn,
 * a reaction that is not an answer, too few messages for a share); day and hour
 * are UTC whatever the machine's zone; with usage totals off nothing is worked
 * out; a failure in them sends exactly the version-3 report; a Worker that does
 * not know version 4 yet still gets the version-3 report; a store's words never
 * reach a report; and a store of 1,000 threads and 17,000 messages is worked out
 * well inside the time budget.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageReport, USAGE_KEEPING_UP_FACTS } from "@plannotator/core/usage-metrics";
import { usageDayInputOf } from "@plannotator/shared/inbox/usage-days";
import { buildUsageReport, checkUsageReport, flushUsage, noteUsageGroup, type UsageRawFacts } from "@plannotator/shared/usage-report";
import { inboxUsageFacts, USAGE_FACTS_BUDGET_MS, type UsageFactsStore } from "./inbox-usage-facts";
import { inboxKeepingUp, type InboxKeepingUp, keepingUpFacts } from "./inbox-usage-keeping-up";

const DAY = "2026-11-30";
const SECRET = "Charlie Dunn's ledger at /Users/someone/fern-api";
const AGENT = { kind: "agent", host: "claude-code", session: "sess-9f3e", name: SECRET };
const PERSON = { kind: "person" };

/** A small store, built by hand: messages, their questions, and the input the facts read. */
function world() {
  let n = 0;
  const messages: any[] = [];
  const questions: any[] = [];
  const add = (m: Record<string, unknown>) => {
    const id = `m${++n}`;
    const full: any = { id, reply_to: null, resolved_at: null, author: AGENT, body: SECRET, ...m };
    full.thread_id = full.reply_to ?? id;
    messages.push(full);
    return full;
  };
  const thread = (at: string, extra: Record<string, unknown> = {}) => add({ created_at: at, subject: SECRET, ...extra });
  const reply = (root: any, at: string, author: unknown = AGENT, extra: Record<string, unknown> = {}) => add({ reply_to: root.id, created_at: at, author, ...extra });
  /** A choice question on `message` (Alpha recommended), answered at `at` with `answer`, or open. */
  const ask = (message: any, opts: { at?: string; answer?: Record<string, unknown>; superseded_by?: unknown; kind?: string } = {}) => {
    const answer = opts.answer ? { v: 1, key: "k", kind: "choice", prompt: SECRET, selected: [], ...opts.answer } : null;
    const q = {
      id: `${message.id}/k${questions.length}`,
      project_id: "p",
      message_id: message.id,
      key: `k${questions.length}`,
      position: 0,
      kind: opts.kind ?? "choice",
      prompt: SECRET,
      parsed: { prompt: SECRET, choices: [{ id: "A", label: "Alpha", recommended: true }, { id: "B", label: "Beta" }] },
      stopped: null,
      holds_up: [],
      asked_by_agent_id: null,
      answer,
      revision: answer ? 1 : 0,
      sent_revision: answer ? 1 : 0,
      picked_by: null,
      picked_at: opts.at ?? null,
      sent_reply_id: null,
      superseded_by: opts.superseded_by ?? null,
    };
    questions.push(q);
    return q;
  };
  /** Question ids a still-waiting Re-ask lists, by thread. */
  const reasked = new Map<string, Set<string>>();
  const input = () =>
    usageDayInputOf({ messages, byId: new Map(messages.map((m) => [m.id, m])), questions, headOf: (id: string) => id, labelOf: () => SECRET, closedByArchive: () => false, reaskListedIds: (threadId: string) => reasked.get(threadId) ?? new Set<string>() } as any, []);
  const k = (day = DAY): InboxKeepingUp => inboxKeepingUp(day, input());
  return { thread, reply, ask, input, k, messages, reasked };
}

describe("the seven, on hand-built stores", () => {
  test("no threads: every count 0, the share too few to say; sent as the zero of each list", () => {
    const w = world();
    expect(w.k()).toEqual({ open: 0, idle7d: 0, waiting: 0, answerTime: { under5m: 0, under1h: 0, under1d: 0, longer: 0 }, how: { recommended: 0, otherChoice: 0, ownWords: 0, skipped: 0 }, withdrawn: 0, agentMessages: 0, askNothing: 0, answerHours: 0 });
    const body = buildUsageReport(DAY, ["inbox"], new Map(), keepingUpFacts(w.k())) as any;
    expect(body.v).toBe(5);
    expect(body.inbox.threads.open).toBe("0");
    expect(body.inbox.threads.waiting).toBe("0");
    expect(body.inbox.messages.ask_nothing).toBe("few");
    expect(body.inbox.answer_hours).toBe("0");
  });

  test("open at the end of the day, and idle from 7 UTC days without a message", () => {
    const w = world();
    const a = w.thread("2026-11-23T23:59:00Z"); // 7 days before: idle
    w.reply(a, "2026-12-01T08:00:00Z"); // after the day: does not count
    w.thread("2026-11-24T00:00:00Z"); // 6 days before: not idle
    const c = w.thread("2026-11-01T10:00:00Z");
    w.reply(c, "2026-11-29T10:00:00Z", PERSON); // a recent reply keeps it fresh
    w.thread("2026-11-10T10:00:00Z", { resolved_at: `${DAY}T05:00:00Z` }); // archived that day: not open
    w.thread("2026-11-10T10:00:00Z", { resolved_at: "2026-12-01T05:00:00Z" }); // archived later: open, idle
    w.thread("2026-12-01T00:00:00Z"); // started after the day
    w.thread("2026-11-20T10:00:00Z", { taken_back_at: "2026-11-20T10:01:00Z" }); // taken back: no thread
    const k = w.k();
    expect({ open: k.open, idle: k.idle7d }).toEqual({ open: 4, idle: 2 });
  });

  test("waiting: open threads with a question or action item still waiting on the person at the end of the day, each way of settling by its own moment", () => {
    const w = world();
    const END = "2026-12-01T00:00:00Z";
    const asked = (extra: Record<string, unknown> = {}, at = `${DAY}T09:00:00Z`) => {
      const t = w.thread("2026-11-20T10:00:00Z");
      return { t, q: w.ask(w.reply(t, at), extra) };
    };
    asked(); // 1: open now
    asked({ at: `${DAY}T09:30:00Z`, answer: { selected: ["Alpha"] } }); // answered and sent that day: not waiting
    asked({ at: END, answer: { selected: ["Alpha"] } }); // 2: answered at the first instant of the next day: waiting at the end of this one
    const picked = asked({ at: `${DAY}T09:30:00Z`, answer: { selected: ["Alpha"] } }).q; // 3: picked but not sent: still waits
    picked.sent_revision = 0;
    asked({ kind: "action" }); // 4: an action item, open
    asked({ kind: "action" }).q.action_result = { outcome: "done", note: null, at: `${DAY}T12:00:00Z`, by: "person" }; // done that day
    asked({ kind: "action" }).q.action_result = { outcome: "done", note: null, at: "2026-12-02T08:00:00Z", by: "agent" }; // 5: done later
    asked().q.set_aside = { at: `${DAY}T13:00:00Z` }; // Mark read that day
    asked().q.answered_in_reply = { reply_id: "x", quote: SECRET, message_id: "x", at: `${DAY}T14:00:00Z` }; // answered in words
    const by = w.reply(w.thread("2026-11-20T10:00:00Z"), `${DAY}T15:00:00Z`);
    asked({ superseded_by: { message_id: by.id, key: null } }); // replaced that day
    asked({}, "2026-12-01T00:00:01Z"); // asked after the day
    asked({}, "2026-11-25T09:00:00Z"); // 6: asked days before, still open
    const gone = asked();
    gone.t.resolved_at = `${DAY}T20:00:00Z`; // its thread archived that day: not open, not waiting
    w.ask(w.reply(gone.t, `${DAY}T09:00:00Z`));
    const two = asked(); // 7: two open questions in one thread count once
    w.ask(w.reply(two.t, `${DAY}T10:00:00Z`));
    const k = w.k();
    expect(k.waiting).toBe(7);
    expect(k.waiting).toBeLessThanOrEqual(k.open);
    // The day before, only what was asked by then waited.
    expect(w.k("2026-11-29").waiting).toBe(1);
  });

  test("waiting: a question a still-waiting Re-ask lists does not wait, as in the Inbox's own count; another open one in its thread still does", () => {
    const w = world();
    const only = w.thread("2026-11-20T10:00:00Z");
    const q1 = w.ask(w.reply(only, `${DAY}T09:00:00Z`));
    w.reasked.set(only.id, new Set([q1.id])); // the agent's to ask again
    const both = w.thread("2026-11-20T10:00:00Z");
    const q2 = w.ask(w.reply(both, `${DAY}T09:00:00Z`));
    w.ask(w.reply(both, `${DAY}T10:00:00Z`)); // still waits on the person
    w.reasked.set(both.id, new Set([q2.id]));
    w.ask(w.reply(w.thread("2026-11-20T10:00:00Z"), `${DAY}T09:00:00Z`)); // not re-asked: waits
    expect(w.k().waiting).toBe(2);
  });

  test("time to answer: under 5 minutes, under an hour, under a day, longer, each at its edge; across midnight counts on the answer's day", () => {
    const w = world();
    const t = w.thread("2026-11-01T00:00:00Z");
    const at = (asked: string, answered: string) => w.ask(w.reply(t, asked), { at: answered, answer: { selected: ["Beta"] } });
    at(`${DAY}T10:00:00Z`, `${DAY}T10:04:59Z`); // 4:59 → under 5 minutes
    at(`${DAY}T10:00:00Z`, `${DAY}T10:05:00Z`); // 5:00 → under an hour
    at(`${DAY}T10:00:00Z`, `${DAY}T10:59:59Z`); // → under an hour
    at(`${DAY}T10:00:00Z`, `${DAY}T11:00:00Z`); // 1 h → under a day
    at("2026-11-29T08:00:00Z", `${DAY}T08:00:00Z`); // 24 h → longer
    at("2026-11-29T23:58:00Z", `${DAY}T00:02:00Z`); // across midnight: 4 min, on the 30th
    at(`${DAY}T23:58:00Z`, "2026-12-01T00:01:00Z"); // answered on the 1st: not this day
    w.ask(w.reply(t, `${DAY}T09:00:00Z`)); // still open
    w.ask(w.reply(t, `${DAY}T09:00:00Z`), { at: `${DAY}T09:01:00Z`, answer: { skipped: true } }); // skipped: no time
    expect(w.k().answerTime).toEqual({ under5m: 2, under1h: 2, under1d: 1, longer: 1 });
    expect(w.k("2026-12-01").answerTime).toEqual({ under5m: 1, under1h: 0, under1d: 0, longer: 0 });
  });

  test("how a card was answered: the recommendation, another choice, own words (Other, a note, a written answer win), skipped", () => {
    const w = world();
    const t = w.thread("2026-11-01T00:00:00Z");
    const answered = (answer: Record<string, unknown>) => w.ask(w.reply(t, `${DAY}T09:00:00Z`), { at: `${DAY}T09:30:00Z`, answer });
    answered({ selected: ["Alpha"] });
    answered({ selected: ["Alpha"] });
    answered({ selected: ["Beta"] });
    answered({ selected: ["Alpha", "Beta"] }); // not exactly the recommendation
    answered({ selected: [], other: "do it my way" });
    answered({ selected: ["Alpha"], note: "and tell Ada" }); // a note on the recommendation is own words
    answered({ selected: [], text: "written out" });
    answered({ selected: ["Alpha"], note: "   " }); // blank words are none
    answered({ skipped: true });
    w.ask(w.reply(t, `${DAY}T09:00:00Z`), { at: `${DAY}T09:30:00Z`, answer: { selected: ["Alpha"] }, kind: "action" }); // an action item is no question
    expect(w.k().how).toEqual({ recommended: 3, otherChoice: 2, ownWords: 3, skipped: 1 });
  });

  test("withdrawn: replaced by a newer question and withdrawn with nothing in its place both count, on the day of the agent's message that did it", () => {
    const w = world();
    const t = w.thread("2026-11-01T00:00:00Z");
    const later = w.reply(t, `${DAY}T12:00:00Z`);
    const earlier = w.reply(t, "2026-11-29T12:00:00Z");
    w.ask(w.reply(t, "2026-11-28T09:00:00Z"), { superseded_by: { message_id: later.id, key: "k9" } }); // superseded
    w.ask(w.reply(t, "2026-11-28T09:00:00Z"), { superseded_by: { message_id: later.id, key: null } }); // withdrawn
    w.ask(w.reply(t, "2026-11-28T09:00:00Z"), { superseded_by: { message_id: earlier.id, key: null } }); // the day before
    w.ask(w.reply(t, "2026-11-28T09:00:00Z"), { superseded_by: { message_id: "gone", key: null } }); // its message is gone
    expect(w.k().withdrawn).toBe(2);
  });

  test("agents' messages that ask nothing: a question or an action item is asking; under 10 messages is too few to say; quarters at their edges", () => {
    const share = (asking: number, total: number) => {
      const w = world();
      const t = w.thread("2026-11-01T00:00:00Z");
      for (let i = 0; i < total; i++) {
        const m = w.reply(t, `${DAY}T10:00:00Z`);
        if (i < asking) w.ask(m, { kind: i % 2 ? "action" : "choice" });
      }
      w.reply(t, `${DAY}T10:00:00Z`, AGENT, { taken_back_at: `${DAY}T10:01:00Z` }); // taken back: not counted
      w.reply(t, `${DAY}T10:00:00Z`, PERSON); // the person's: not an agent's
      const k = w.k();
      return [k.agentMessages, k.askNothing, (buildUsageReport(DAY, ["inbox"], new Map(), keepingUpFacts(k)) as any).inbox.messages.ask_nothing];
    };
    expect(share(0, 9)).toEqual([9, 9, "few"]);
    expect(share(9, 12)).toEqual([12, 3, "25-50%"]); // exactly 25%
    expect(share(10, 12)).toEqual([12, 2, "0-25%"]);
    expect(share(6, 12)).toEqual([12, 6, "50-75%"]); // exactly 50%
    expect(share(3, 12)).toEqual([12, 9, "75-100%"]); // exactly 75%
    expect(share(0, 10)).toEqual([10, 10, "75-100%"]);
  });

  describe("hours with an answer from the person", () => {
    const zone = process.env.TZ;
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });

    test("different UTC hours of the day with a message or a pick; a reaction, the Inbox's notes and a Re-ask are not answers", () => {
      const w = world();
      const t = w.thread("2026-11-01T00:00:00Z");
      w.reply(t, `${DAY}T09:10:00Z`, PERSON);
      w.reply(t, `${DAY}T09:50:00Z`, PERSON); // same hour
      w.reply(t, `${DAY}T00:00:00Z`, PERSON); // the first instant of the day
      w.reply(t, `${DAY}T16:00:00Z`, PERSON, { ack_of: "m1" }); // a 👍 or tray reaction's note
      w.reply(t, `${DAY}T17:00:00Z`, PERSON, { skill_reaction: { emoji: "🦃", skill: "bro" } }); // a skill emoji: a reaction
      w.reply(t, `${DAY}T18:00:00Z`, PERSON, { reask: ["m2/k"] }); // a Re-ask press
      w.reply(t, `${DAY}T19:00:00Z`, PERSON, { taken_back_at: `${DAY}T19:01:00Z` });
      w.reply(t, "2026-11-29T23:30:00Z", PERSON); // the day before
      w.reply(t, "2026-12-01T00:00:00Z", PERSON); // the day after
      w.ask(w.reply(t, `${DAY}T19:00:00Z`), { at: `${DAY}T20:30:00Z`, answer: { selected: ["Beta"] } }); // a pick
      w.ask(w.reply(t, `${DAY}T19:00:00Z`), { at: `${DAY}T21:30:00Z`, answer: { skipped: true } }); // a skip is an answer too
      // UTC hours 0, 9, 20 and 21; the agents' messages at 19:00 are not the person's.
      expect(w.k().answerHours).toBe(4);
      // The machine's zone changes nothing: a local clock would move 00:00 and 21:30 into other days.
      process.env.TZ = "Pacific/Kiritimati";
      expect(new Date(Date.parse(`${DAY}T21:30:00Z`)).getDate()).toBe(1); // the zone did take effect
      expect(w.k().answerHours).toBe(4);
      process.env.TZ = "America/Adak";
      expect(w.k().answerHours).toBe(4);
    });

    test("only answers count: starting a thread or writing where no agent has written yet is not answering; a reply after an agent's message and a mark on an action item are", () => {
      const w = world();
      const mine = w.thread(`${DAY}T03:00:00Z`, { author: PERSON }); // the person starts a thread
      w.reply(mine, `${DAY}T04:00:00Z`, PERSON); // and adds to it before any agent wrote
      w.reply(mine, `${DAY}T06:00:00Z`); // an agent answers it
      w.reply(mine, `${DAY}T07:00:00Z`, PERSON); // the person's reply to the agent: an answer
      w.thread(`${DAY}T05:00:00Z`, { author: PERSON }); // another thread the person starts
      const t = w.thread("2026-11-01T00:00:00Z");
      w.ask(w.reply(t, `${DAY}T08:00:00Z`), { kind: "action" }).action_result = { outcome: "done", note: null, at: `${DAY}T11:15:00Z`, by: "person" }; // marked Done
      w.ask(w.reply(t, `${DAY}T08:00:00Z`), { kind: "action" }).action_result = { outcome: "done", note: null, at: `${DAY}T13:15:00Z`, by: "person", staged: true }; // staged, not sent yet
      w.ask(w.reply(t, `${DAY}T08:00:00Z`), { kind: "action" }).action_result = { outcome: "done", note: null, at: "2026-12-01T09:00:00Z", by: "agent", person: { outcome: "cant", note: null, at: `${DAY}T14:15:00Z` } }; // the person's mark an agent's done settled
      // UTC hours 7, 11 and 14.
      expect(w.k().answerHours).toBe(3);
    });
  });
});

// ── How they ride the report ──

const NOW = Date.parse("2026-12-01T15:00:00Z");
const SANDBOX = { PLANNOTATOR_TEST_SANDBOX: "1", PLANNOTATOR_TELEMETRY_URL: "http://127.0.0.1:9" } as NodeJS.ProcessEnv;
const base = (dataDir: string, extra: Record<string, unknown> = {}) => ({ version: "0.29.0", env: SANDBOX, config: () => ({}), dataDir, now: NOW, ...extra });

function storeOf(w: ReturnType<typeof world>): UsageFactsStore {
  return {
    usageDayInput: () => w.input(),
    initiatives: () => [],
    threadTagMarkList: () => [],
    scheduledThreads: () => [],
    artifactPins: () => [],
    threadIds: () => w.messages.filter((m) => m.reply_to === null).map((m) => m.id),
    replyDraft: () => null,
  };
}

function busyWorld() {
  const w = world();
  const t = w.thread("2026-11-01T00:00:00Z");
  w.ask(w.reply(t, `${DAY}T10:00:00Z`), { at: `${DAY}T10:02:00Z`, answer: { selected: ["Alpha"] } });
  w.reply(t, `${DAY}T11:00:00Z`, PERSON);
  return w;
}

const factsDeps = (w: ReturnType<typeof world>, extra: Record<string, unknown> = {}) => ({ store: storeOf(w), config: () => ({}), links: () => [], devices: () => [], ...extra });

describe("in the report", () => {
  test("inboxUsageFacts adds the keeping-up facts; the report is version 5 and holds no word of the store", () => {
    const facts = inboxUsageFacts(DAY, factsDeps(busyWorld()));
    for (const f of USAGE_KEEPING_UP_FACTS) expect(typeof facts[f.path]).toBe("number");
    const body = JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), facts));
    const parsed = parseUsageReport(body, "2026-12-01");
    expect(parsed?.v).toBe(5);
    expect(parsed?.facts).toContainEqual(["inbox.threads.open", "1-5"]);
    expect(parsed?.facts).toContainEqual(["inbox.threads.waiting", "0"]);
    expect(parsed?.facts).toContainEqual(["inbox.answer_time.under_5m", "1"]);
    expect(parsed?.facts).toContainEqual(["inbox.answered_how.recommended", "1"]);
    expect(parsed?.facts).toContainEqual(["inbox.answer_hours", "1-3"]);
    for (const word of ["Charlie", "ledger", "/Users", "sess-9f3e", "Alpha", "Beta"]) expect(body).not.toContain(word);
  });

  test("a throwing computation: the report is exactly the version-3 report (the same bytes as a release before this sends)", () => {
    const w = busyWorld();
    const failed = inboxUsageFacts(DAY, factsDeps(w, { keepingUp: () => { throw new Error("boom"); } }));
    for (const f of USAGE_KEEPING_UP_FACTS) expect(f.path in failed).toBe(false);
    const sent = buildUsageReport(DAY, ["inbox"], new Map(), failed) as any;
    expect(sent.v).toBe(3);
    // Same bytes as the version-3 builder over the same facts, and the same shape as the version-3 fixture.
    const whole = inboxUsageFacts(DAY, factsDeps(w));
    expect(JSON.stringify(sent)).toBe(JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), whole, 3)));
    const fixture = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "apps", "telemetry", "test", "fixtures", "usage-report-v3.json"), "utf-8"));
    const shape = (o: any): unknown => (typeof o === "object" && o !== null ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, shape(o[k])])) : typeof o);
    expect(shape(sent.inbox)).toEqual(shape(fixture.inbox));
    // Half-worked facts are never sent: one missing one is the same as all missing.
    const partial: UsageRawFacts = { ...whole };
    delete partial["inbox.threads.waiting"];
    expect(JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), partial))).toBe(JSON.stringify(sent));
  });

  test("usage totals off (each switch): the Inbox's facts are never worked out and nothing is sent", async () => {
    for (const extra of [{ env: { ...SANDBOX, DO_NOT_TRACK: "1" } }, { env: { ...SANDBOX, NO_ANON_PING: "1" } }, { env: { ...SANDBOX, CI: "true" } }, { config: () => ({ usageMetrics: false }) }, { env: {}, release: false }]) {
      const dataDir = mkdtempSync(join(tmpdir(), "usage-keeping-up-"));
      noteUsageGroup("inbox", base(dataDir, { now: Date.parse(`${DAY}T10:00:00Z`) }));
      await flushUsage(dataDir);
      let worked = 0;
      let posts = 0;
      const inboxFacts = () => {
        worked++;
        return {};
      };
      const fetch = (async () => {
        posts++;
        return new Response(null, { status: 204 });
      }) as unknown as typeof globalThis.fetch;
      expect(await checkUsageReport(base(dataDir, { ...extra, inboxFacts, fetch }))).not.toBe("sent");
      expect({ worked, posts }).toEqual({ worked: 0, posts: 0 });
    }
  });

  test("a Worker that does not know version 5 yet (it answers 400): the version-4 report goes in its place, once, and counts; a new Worker gets version 5; a Worker that takes neither keeps the report for the next day", async () => {
    const facts = inboxUsageFacts(DAY, factsDeps(busyWorld()));
    const run = async (knows: number[], dataDir = mkdtempSync(join(tmpdir(), "usage-keeping-up-")), now = NOW) => {
      noteUsageGroup("inbox", base(dataDir, { now: Date.parse(`${DAY}T10:00:00Z`) }));
      await flushUsage(dataDir);
      const sent: number[] = [];
      const fetch = (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        sent.push(body.v);
        // A Worker answers 400 to a version it does not know, and the version-4 body must be what it does know.
        return new Response(null, { status: knows.includes(body.v) && parseUsageReport(String(init.body), "2026-12-01") ? 204 : 400 });
      }) as unknown as typeof globalThis.fetch;
      const result = await checkUsageReport(base(dataDir, { inboxFacts: () => facts, fetch, now }));
      const state = JSON.parse(readFileSync(join(dataDir, "usage", "state.json"), "utf-8"));
      return { result, sent, done: (state.sent[DAY] ?? []).includes("inbox"), dataDir };
    };
    expect(await run([1, 2, 3, 4])).toMatchObject({ result: "sent", sent: [5, 4], done: true });
    expect(await run([1, 2, 3, 4, 5])).toMatchObject({ result: "sent", sent: [5], done: true });
    // Neither version taken (a 400 for another reason): kept, tried again at the next day's check.
    const first = await run([]);
    expect(first).toMatchObject({ result: "failed", sent: [5, 4], done: false });
    expect(await run([1, 2, 3, 4, 5], first.dataDir, NOW + 86_400_000)).toMatchObject({ result: "sent", sent: [5], done: true });
  });
});

describe("cost", () => {
  test("1,000 threads and 17,000 messages: well inside the facts budget (the measured time is printed)", () => {
    const w = world();
    for (let t = 0; t < 1000; t++) {
      const day = `2026-11-${String(1 + (t % 30)).padStart(2, "0")}`;
      const root = w.thread(`${day}T08:00:00Z`, t % 7 === 0 ? { resolved_at: `${day}T20:00:00Z` } : {});
      for (let i = 1; i < 17; i++) {
        const m = w.reply(root, `${day}T${String(8 + (i % 12)).padStart(2, "0")}:${String(i).padStart(2, "0")}:00Z`, i % 3 === 0 ? PERSON : AGENT);
        if (i % 5 === 1) w.ask(m, i % 10 === 1 ? { at: `${day}T21:00:00Z`, answer: { selected: ["Alpha"] } } : {});
      }
    }
    expect(w.messages.length).toBe(17_000);
    const input = w.input();
    const runs: number[] = [];
    let k: InboxKeepingUp | null = null;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      k = inboxKeepingUp(DAY, input);
      runs.push(performance.now() - start);
    }
    const whole: number[] = [];
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      inboxUsageFacts(DAY, factsDeps(w));
      whole.push(performance.now() - start);
    }
    console.log(`inboxKeepingUp on 1,000 threads / 17,000 messages: ${Math.min(...runs).toFixed(1)} ms (worst ${Math.max(...runs).toFixed(1)} ms); all Inbox facts: worst ${Math.max(...whole).toFixed(1)} ms (budget ${USAGE_FACTS_BUDGET_MS} ms)`);
    expect(k!.open).toBeGreaterThan(0);
    expect(Math.max(...runs)).toBeLessThan(USAGE_FACTS_BUDGET_MS / 2);
  });
});

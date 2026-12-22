/**
 * What the person sends to an agent, over anything that can happen to it: sends of words, answers and file comments,
 * picks not sent, sends that fail, may have gone or are away, take-backs, moves to another agent, the agent's own reads,
 * Inbox restarts and long waits. The real store and the real Codex wake, their clock played. Two rules, after every step:
 *  1. every word and answer the person still stands behind reached its agent, or is still owed to one;
 *  2. nothing is delivered twice: not a reply that already arrived (unless the person sent it on to another agent themselves),
 *     nor one of answers only that its agent has, or that the person has changed since.
 * More runs: INBOX_MODEL_RUNS=5000 INBOX_MODEL_SEED=7 bun test packages/server/inbox-earlier-reply.model.test.ts
 */
import { afterAll, expect, test } from "bun:test";
import fc from "fast-check";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { AgentEnvironment } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";

const RUNS = Number(process.env.INBOX_MODEL_RUNS ?? 150);
const SEED = Number(process.env.INBOX_MODEL_SEED ?? 20261222);

type Outcome = "goes" | "fails" | "away" | "unsure, went" | "unsure, lost" | "queued" | "slow";
const OPTIONS = { Port: ["80", "81"], Host: ["a", "b"], Disk: ["x", "y"] } as const;
type Q = keyof typeof OPTIONS;
const QS = Object.keys(OPTIONS) as Q[];
type Op =
  | { op: "send"; words: boolean; comments: boolean; picks: [Q, 0 | 1][]; on: 0 | 1 }
  | { op: "pick"; q: Q; pick: 0 | 1 }
  | { op: "line"; outcomes: Outcome[] }
  | { op: "take back" | "move"; nth: number }
  | { op: "read"; other: boolean }
  | { op: "turn" }
  | { op: "restart" }
  | { op: "wait"; ms: number };

const pickArb = fc.constantFrom<0 | 1>(0, 1);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      op: fc.constant("send" as const),
      words: fc.boolean(),
      comments: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
      picks: fc.uniqueArray(fc.tuple(fc.constantFrom(...QS), pickArb), { maxLength: 3, selector: ([q]) => q }),
      on: pickArb,
    }),
  },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("pick" as const), q: fc.constantFrom(...QS), pick: pickArb }) },
  {
    weight: 4,
    arbitrary: fc.record({
      op: fc.constant("line" as const),
      outcomes: fc.array(fc.constantFrom<Outcome>("goes", "goes", "fails", "fails", "fails", "away", "unsure, went", "unsure, lost", "queued", "slow"), { minLength: 1, maxLength: 4 }),
    }),
  },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("take back" as const), nth: fc.nat(5) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("move" as const), nth: fc.nat(5) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("read" as const), other: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ op: "turn" as const }) },
  { weight: 1, arbitrary: fc.constant({ op: "restart" as const }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("wait" as const), ms: fc.constantFrom(1_000, 31_000, 5 * 60_000, 16 * 60_000, 2 * 3_600_000) }) },
);

const root = realpathSync(mkdtempSync(join(tmpdir(), "earlier-reply-model-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let worlds = 0;

interface Sent {
  id: string;
  words: boolean;
  answers: Map<Q, string>;
  gone: boolean;
  /** The person sent it on to another agent themselves: it goes, whatever that one has. */
  moved: boolean;
}

/** The answers a reply's text gives, its own and those it repeats. */
const answersIn = (body: string) => new Map([...body.matchAll(/^#{3,4} Q\d+\. (\w+)\?.*\nAnswer: (\w+)$/gm)].map((m) => [m[1] as Q, m[2]!]));

async function play(ops: readonly Op[]): Promise<void> {
  const dir = join(root, String(++worlds));
  let clock = Date.parse("2026-12-22T09:00:00.000Z");
  const now = () => ++clock;
  const agents = [crypto.randomUUID(), crypto.randomUUID()] as const;
  let line: Outcome[] = ["goes"];
  let tries = 0;
  const sent: Sent[] = [];
  const arrived: { id: string; session: string; unsure: boolean }[] = [];
  const problems: string[] = [];
  let store!: InboxStore;

  const seqOf = (id: string) => sent.findIndex((s) => s.id === id);
  const live = () => sent.filter((s) => !s.gone);
  const reached = (id: string) => arrived.some((a) => a.id === id);
  /** The Inbox knows it: the wake said so, or the agent read it. */
  const known = (id: string, session: string) => arrived.some((a) => a.id === id && a.session === session && !a.unsure);
  const name = (id: string) => `reply ${seqOf(id) + 1}`;
  const arrives = (id: string, session: string, unsure = false) => void arrived.push({ id, session, unsure });
  /** Rule 2, as a send starts. */
  const maySend = (id: string, session: string) => {
    const reply = sent.find((s) => s.id === id)!;
    const later = live().filter((s) => seqOf(s.id) > seqOf(id));
    if (reply.gone) problems.push(`${name(id)} was taken back and went`);
    if (reached(id)) problems.push(`${name(id)} went twice`);
    const needed = ([q, value]: [Q, string]) =>
      !later.some((s) => s.answers.has(q)) && !later.some((s) => known(s.id, session) && answersIn(store.message(s.id)!.body).get(q) === value);
    if (!reply.words && !reply.moved && ![...reply.answers].some(needed)) problems.push(`${name(id)} went with nothing its agent still needs`);
  };
  /** Sends on their way while the next step happens. */
  let flights: { id: string; session: string; land: () => void }[] = [];

  const environment: AgentEnvironment = {
    platform: "linux",
    homeDir: dir,
    env: { PLANNOTATOR_TEST_SANDBOX: "1", CODEX_HOME: join(dir, "codex"), PATH: "/usr/bin:/bin" },
    which: () => null,
    run: async (argv) => ({ exitCode: 0, timedOut: false, stdout: argv[1] === "--version" ? "codex-cli 0.178.0\n" : argv[1] === "queue" ? `Queued message fq-${tries} for thread t.\n` : "", stderr: "" }),
  };
  const start = () => {
    store = InboxStore.open(dir, { now: () => new Date(now()) });
    const wake = createInboxCodexWake({
      store,
      now: () => clock,
      environment,
      commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "" }),
      deliver: async (session, _text, item) => {
        const outcome = line[tries++ % line.length]!;
        if (outcome === "fails") return { failed: "connection reset" };
        if (outcome === "away") return "hold";
        maySend(item!, session);
        if (outcome === "unsure, lost") return { uncertain: "no answer" };
        if (outcome === "slow") await new Promise<void>((land) => flights.push({ id: item!, session, land }));
        arrives(item!, session, outcome === "unsure, went");
        return outcome === "goes" || outcome === "slow" ? "delivered" : outcome === "queued" ? "queue" : { uncertain: "no answer" };
      },
      launched: () => true,
      // Only so that a queue exists; every call is `run` above.
      extraClis: [process.execPath],
      log: () => {},
    });
    store.setDeliveryPresence({ connection: () => null, askerLive: () => true, uncertain: (session, id) => wake.uncertain(session, id) });
    return wake;
  };
  let wake = start();
  /** One look, and the sends it leaves running (each agent has a chain of its own). */
  const settled = async () => {
    await wake.sweep();
    for (let before = -1; before !== tries; ) {
      before = tries;
      for (let i = 0; i < 6; i++) await new Promise((done) => setImmediate(done));
    }
  };
  const project = store.ensureProject({ name: "ledger", root: dir });
  const block = (q: Q) => `:::question\n${q}?\n${OPTIONS[q].map((o) => `- [ ] ${o}`).join("\n")}\n:::`;
  const says = (body: string, reply_to?: string) =>
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: agents[0], name: null }, body, wakes: true, ...(reply_to ? { reply_to } : {}) }).message;
  const first = says(`${block("Port")}\n\n${block("Host")}`);
  const asked = [first, says(block("Disk"), first.id)] as const;
  let owner: string = agents[0];

  const question = (q: Q) => asked.flatMap((m) => store.questionsOf(m.id)).find((x) => x.prompt.startsWith(q))!;
  const entry = (q: Q, pick: 0 | 1) => {
    const it = question(q);
    return { key: it.key, revision: it.revision, message_id: it.message_id, answer: { v: 1 as const, key: it.key, kind: it.kind as "single", prompt: it.prompt, selected: [OPTIONS[q][pick]] } };
  };
  /** Refused by the store: the person is told, and nothing changed. */
  const allowed = (act: () => void) => {
    try {
      act();
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
    }
  };
  const nth = (n: number) => live().at(-1 - (n % Math.max(1, live().length)));
  const owed = () => new Map<string, InboxMessage>(agents.flatMap((session) => store.pendingReplies(session).map((m) => [m.id, m] as const)));

  const check = (when: string) => {
    const waits = owed();
    const kept = (id: string) => waits.has(id) || reached(id);
    for (const reply of live()) if (reply.words && !kept(reply.id)) problems.push(`${name(reply.id)}'s words are lost`);
    for (const q of QS) {
      const now = live().findLast((s) => s.answers.has(q));
      if (!now) continue;
      const value = now.answers.get(q)!;
      const carried = live().some((s) => seqOf(s.id) >= seqOf(now.id) && kept(s.id) && answersIn(store.message(s.id)!.body).get(q) === value);
      if (!carried) problems.push(`the answer ${q}=${value} of ${name(now.id)} is lost`);
    }
    if (problems.length > 0) throw new Error(`after ${when}: ${problems.join("; ")}`);
  };
  const act = (op: Op) => {
    if (op.op === "send") {
      if (!op.words && !op.comments && op.picks.length === 0) return;
      const n = sent.length + 1;
      const { reply } = store.sendReply(asked[op.on].id, {
        words: op.words ? `words ${n}` : "",
        idempotency_key: `send-${n}`,
        ...(op.comments ? { feedback: `## Comments on plan.md\n\nLine ${n}: drop this step` } : {}),
        questions: op.picks.map(([q, pick]) => entry(q, pick)),
        ...(owner === agents[0] ? {} : { to: { host: "codex", session: owner } }),
      });
      sent.push({ id: reply.id, words: op.words || op.comments, answers: new Map(op.picks.map(([q, pick]) => [q, OPTIONS[q][pick]])), gone: false, moved: false });
    } else if (op.op === "pick") allowed(() => void store.savePicks(question(op.q).message_id, [entry(op.q, op.pick)]));
    else if (op.op === "line") line = op.outcomes;
    else if (op.op === "take back") {
      const reply = nth(op.nth);
      if (reply)
        allowed(() => {
          store.takeBack(reply.id);
          reply.gone = true;
          if (reached(reply.id)) problems.push(`${name(reply.id)} arrived and was taken back`);
        });
    } else if (op.op === "move") {
      const reply = nth(op.nth);
      const to = agents.find((session) => session !== owner)!;
      if (reply && !flights.some((flight) => flight.id === reply.id))
        allowed(() => {
          store.readdressMessage(reply.id, { host: "codex", session: to }, { askerEnded: true, tookOver: true, claimAbandoned: () => false });
          owner = to;
          reply.moved = true;
          // The person's own choice to send this one again, though the ended agent may have it (queued, or an unsure try).
          for (let i = arrived.length - 1; i >= 0; i--) if (arrived[i]!.id === reply.id && arrived[i]!.session !== to) arrived.splice(i, 1);
        });
    } else if (op.op === "read") {
      const session = op.other ? agents.find((one) => one !== owner)! : owner;
      const shown = store.thread(first.id)!.messages.filter((m) => m.author.kind === "person" && !m.taken_back_at);
      const its = shown.filter((m) => store.recipientOf(m)?.session === session);
      store.markAgentChecked(first.id, undefined, undefined, session);
      store.settleReadPast(first.id, session);
      store.recordOwnRead(first.id, session);
      store.recordAgentRead(shown.map((m) => m.id), session);
      for (const m of its) arrives(m.id, session);
    } else if (op.op === "turn") for (const session of agents) wake.noteToolCall(session, clock);
    else if (op.op === "restart") {
      wake.stop();
      // Cut mid-send: it may have gone. Its answer never comes to the next Inbox.
      for (const flight of flights) arrives(flight.id, flight.session, true);
      flights = [];
      wake = start();
    } else clock += op.ms;
  };
  try {
    for (const [i, op] of ops.entries()) {
      const before = flights;
      act(op);
      await settled();
      for (const flight of before.filter((one) => flights.includes(one))) flight.land();
      flights = flights.filter((one) => !before.includes(one));
      if (before.length > 0) await settled();
      check(`step ${i + 1} (${op.op})`);
    }
    line = ["goes"];
    for (const flight of flights) flight.land();
    flights = [];
    for (let i = 0; i < 6; i++) {
      clock += 16 * 60_000;
      for (const session of agents) wake.noteToolCall(session, clock);
      await settled();
      check("everything works again");
    }
    const left = [...owed().keys()].filter((id) => !agents.some((session) => wake.uncertain(session, id)));
    if (left.length > 0) throw new Error(`never went: ${left.map(name).join(", ")}`);
  } finally {
    wake.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("everything the person stands behind reaches an agent or stays owed, and nothing goes twice", async () => {
  await fc.assert(fc.asyncProperty(fc.array(opArb, { minLength: 4, maxLength: 24 }), play), { numRuns: RUNS, seed: SEED, endOnFailure: false });
  expect(worlds).toBeGreaterThanOrEqual(RUNS);
}, 3_600_000);

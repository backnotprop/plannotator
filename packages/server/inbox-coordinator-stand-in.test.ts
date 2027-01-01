/**
 * A coordinator's own question that stands for a worker's (inbox-coordinator-stand-in.ts), over a real Inbox store and a
 * real coordinator record in a temp data dir. What regresses if one fails: the person's answer waits on the coordinator
 * to carry it, reaches the agent as something else than they chose, wakes the coordinator for nothing, goes twice, or
 * leaves the two questions saying different things; or a link that cannot hold is sent as if it did.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxQuestion, InboxThread } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxUploadAttachments, receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { createCoordinatorItems } from "./inbox-coordinator-items";
import { standInClosedWords } from "@plannotator/shared/inbox/coordinator-stand-in";
import { createCoordinatorStandIn } from "./inbox-coordinator-stand-in";
import { createInboxCoordinators } from "./inbox-coordinators";
import type { OutboxEntry } from "./inbox-outbox";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0).reverse()) end();
});

const WORKER: InboxAuthor = { kind: "agent", host: "codex", session: "ses_w", name: "Codex" };
const COORD: InboxAuthor = { kind: "agent", host: "claude-code", session: "ses_coord", name: "Claude" };
const SINGLE = ":::question\nRound half up or half even?\n\n- [ ] Half up\n- [ ] Half even\n:::";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const settled = () => new Promise((resolve) => setTimeout(resolve, 25));

function setup(far?: { machine: string } & Pick<Parameters<typeof createCoordinatorStandIn>[0], "hold" | "held" | "linked">) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-stand-in-"));
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const send = (body: string, author: InboxAuthor, reply_to?: string, replaces?: string[]) =>
    store.sendMessage({ project_id: project.id, author, body, ...(replaces ? { supersedes: replaces } : {}), ...(reply_to ? { reply_to } : { subject: "Ledger" }) }).message;
  const asked = send(`One question.\n\n${SINGLE}`, WORKER);
  const chat = send("Ready.", COORD);
  const coordinators = createInboxCoordinators(dir);
  const c = coordinators.make({ thread_id: chat.thread_id, name: "Release week" });
  coordinators.add(c.id, { thread_id: asked.thread_id, how: "adopted", from_message_id: null, ...(far ? { machine: far.machine } : {}) });
  const lines: string[] = [];
  let onCopy: (() => void) | null = null;
  const items = createCoordinatorItems(dir);
  const make = () => createCoordinatorStandIn({
    store,
    coordinators,
    on: () => true,
    threadOwner: (id) => store.threadOwner(id),
    linked: far?.linked ?? (() => null),
    questionOf: (_c, id) => id,
    givenTo: () => null,
    hold: far?.hold ?? (() => null),
    held: far?.held ?? (() => null),
    cancel: () => {},
    // As inbox.ts does.
    tell: (one, thread, key, detail, said) => {
      if (!items.has(one.id, thread, "closed", key)) items.add(one.id, [{ kind: "closed", at: Date.now(), thread, key, name: "Ledger", project: null, agent: null, detail, ...(said ? { said } : {}) }]);
    },
    now: () => {
      // An answer's record is dated just before its files are copied: run then, once the copy has begun.
      const run = onCopy;
      onCopy = null;
      if (run) queueMicrotask(run);
      return Date.now();
    },
    log: (line) => void lines.push(line),
  });
  const standIn = make();
  ends.push(() => standIn.stop());
  const q = (messageId: string): InboxQuestion => store.windowThread(store.message(messageId)!.thread_id)!.messages.find((m) => m.id === messageId)!.questions![0]!;
  const id = (messageId: string) => `${messageId}/${q(messageId).key}`;
  /** As `send_message` does: checked, written, linked. */
  const ask = (body: string) => {
    const links = standIn.check({ body, session: "ses_coord", thread_id: chat.thread_id });
    const message = send(body, COORD, chat.id);
    standIn.link(message, links);
    return message;
  };
  const answer = async (messageId: string, given: Record<string, unknown>, key = `send-${messageId}-${q(messageId).revision}`) => {
    const x = q(messageId);
    const sent = store.sendReply(messageId, { idempotency_key: key, words: "", questions: [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, ...given } as never }] });
    await settled();
    return sent.reply;
  };
  const plain = (extra = "") =>
    `In plain words.\n\n:::question\nWhen a refund ends in half a cent, which way?\n\nFor: ${id(asked.id)}\n\n- [ ] Always up\n  For: Half up\n- [ ] To the nearest even cent\n  For: Half even\n- [ ] Ask the bank first\n${extra}:::`;
  const repliesTo = (messageId: string) => store.threadMessageIds(store.message(messageId)!.thread_id).map((m) => store.message(m)!).filter((m) => m.author.kind === "person");
  const entry = () => coordinators.get(c.id)!.managed[0]!;
  /** A restart: a new stand-in over the same store, record and items. */
  const again = () => {
    const next = make();
    ends.push(() => next.stop());
    return next;
  };
  const told = () => items.find(c.id).filter((item) => item.kind === "closed");
  return { store, send, asked, chat, coordinators, c, standIn, again, told, q, id, ask, answer, plain, repliesTo, entry, lines, copying: (run: () => void) => void (onCopy = run) };
}

describe("the person's answer", () => {
  test("goes to the worker's question as its own choice, with the note; the coordinator is not woken and it is one item", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    expect(w.entry().passed_up).toMatchObject([{ id: w.id(w.asked.id), as: w.id(mine.id) }]);
    const reply = await w.answer(mine.id, { selected: ["To the nearest even cent"], note: "Tell finance." });
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half even"], note: "Tell finance." } });
    expect(w.store.pendingReplies("ses_coord")).toEqual([]);
    expect(w.store.message(reply.id)!.passed_on).toBe(true);
    expect(w.store.pendingReplies("ses_w")).toHaveLength(1);
    expect(w.lines).toEqual([]);
  });

  test("a choice that is none of the worker's, and Other's words, go as text", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    await w.answer(mine.id, { selected: ["Ask the bank first"] });
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: [], other: "Ask the bank first" } });
  });

  test("looked at again and again, it goes once", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    await w.answer(mine.id, { selected: ["Always up"] });
    for (let i = 0; i < 3; i++) {
      w.standIn.changed();
      await settled();
    }
    expect(w.repliesTo(w.asked.id)).toHaveLength(1);
  });

  test("with words of their own beside it, the coordinator gets those as any message, and the answer still goes", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    const x = w.q(mine.id);
    const { reply } = w.store.sendReply(mine.id, { idempotency_key: "words", words: "Also: ship on Friday.", questions: [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, selected: ["Always up"] } as never }] });
    await settled();
    expect(reply.passed_on).toBeUndefined();
    expect(w.store.pendingReplies("ses_coord")).toHaveLength(1);
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
  });

  test("when the worker's question was replaced just before, the agent still gets it, in words", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    const x = w.q(mine.id);
    // Both in one go, before either side is looked at.
    w.store.sendReply(mine.id, { idempotency_key: "late", words: "", questions: [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, selected: ["Always up"] } as never }] });
    w.send("Never mind, a new one.\n\n:::question\nRound at all?\n\n- [ ] Yes\n- [ ] No\n:::", WORKER, w.asked.id, [w.asked.id]);
    await settled();
    expect(w.q(w.asked.id).state).toBe("superseded");
    expect(w.repliesTo(w.asked.id).map((m) => m.body).join("\n")).toContain("Half up");
    expect(w.lines).toEqual([]);
  });
});

describe("both sides in step", () => {
  test("answered in the worker's thread, the coordinator's card reads answered by the person, with its own label", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    await w.answer(w.asked.id, { selected: ["Half up"] });
    expect(w.q(mine.id)).toMatchObject({ state: "sent", answer: { selected: ["Always up"] }, stand_in: { settled: { state: "answered", by: "person" } } });
    expect(w.store.pendingReplies("ses_coord")).toEqual([]);
    expect(w.repliesTo(w.asked.id)).toHaveLength(1);
  });

  test("the worker replaces its question: the coordinator's card is no longer asked", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    w.send("A better one.\n\n:::question\nRound at all?\n\n- [ ] Yes\n- [ ] No\n:::", WORKER, w.asked.id, [w.asked.id]);
    await settled();
    expect(w.q(mine.id)).toMatchObject({ state: "closed", stand_in: { settled: { state: "replaced" } } });
  });

  for (const first of ["the Skip", "the answer there"])
    test(`${first} first: undoing the card's Skip never opens an answer its agent already has`, async () => {
      const w = setup();
      const mine = w.ask(w.plain());
      const pick = (message: string, answer: object | null, skipNow = false) => {
        const x = w.q(message);
        w.store.savePicks(message, [{ key: x.key, revision: x.revision, answer: answer && ({ v: 1, key: x.key, kind: x.kind, prompt: x.prompt, ...answer } as never) }], { skipNow });
      };
      const there = { selected: ["Half up"] };
      if (first === "the Skip") {
        pick(mine.id, { selected: [], skipped: true }, true);
        await settled();
        expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { skipped: true } });
        pick(w.asked.id, null);
        await w.answer(w.asked.id, there);
      } else {
        const answered = w.answer(w.asked.id, there);
        pick(mine.id, { selected: [], skipped: true }, true);
        await answered;
      }
      pick(mine.id, null);
      await settled();
      expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: there });
      expect(w.repliesTo(w.asked.id)).toHaveLength(1);
      expect(w.q(mine.id)).toMatchObject({ state: "sent", answer: { selected: ["Always up"] }, stand_in: { settled: { state: "answered" } } });
      expect(w.lines).toEqual([]);
    });

  test("taken back in the coordinator's chat, both are open again and the agent is told nothing; sent again, it goes again", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    const reply = await w.answer(mine.id, { selected: ["Always up"] });
    w.store.takeBack(reply.id);
    await settled();
    expect([w.q(mine.id).state, w.q(w.asked.id).state].every((s) => s === "open" || s === "picked")).toBe(true);
    expect(w.store.pendingReplies("ses_w")).toEqual([]);
    await w.answer(mine.id, { selected: ["To the nearest even cent"] });
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half even"] } });
    expect(w.lines).toEqual([]);
  });

  test("taken back while the answer's picture is still copied, it never reaches the agent; sent again, it does", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    const at = new Date().toISOString();
    const upload = await receiveInboxUpload(w.store.dir, "crop.png", new Blob([PNG]).stream(), { at });
    const x = w.q(mine.id);
    const given = (selected: string) => ({ key: x.key, revision: w.q(mine.id).revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, selected: [selected], images: [{ path: `${upload.upload_id}/crop.png`, name: "crop" }] } as never });
    w.store.savePicks(mine.id, [given("Always up")]);
    const attachments = await inboxUploadAttachments(w.store.dir, [upload.upload_id], at);
    const { reply } = w.store.sendReply(mine.id, { idempotency_key: "picture", words: "", questions: [given("Always up")], attachments });
    w.copying(() => w.store.takeBack(reply.id));
    await settled();
    expect([w.q(mine.id).state, w.q(w.asked.id).state]).toEqual(["picked", "open"]);
    expect(w.store.pendingReplies("ses_w")).toEqual([]);
    await w.answer(mine.id, { selected: ["To the nearest even cent"], images: [] });
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half even"] } });
    expect(w.lines).toEqual([]);
  });

  test("taken back in the worker's thread, the coordinator's card is open again", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    await w.answer(mine.id, { selected: ["Always up"] });
    w.store.takeBack(w.repliesTo(w.asked.id)[0]!.id);
    await settled();
    expect(["open", "picked"]).toContain(w.q(mine.id).state);
    expect(["open", "picked"]).toContain(w.q(w.asked.id).state);
  });

  test("the coordinator withdraws its question: the worker's is on the person's list by itself no more", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    w.send("Not needed.\n\n:::question\nSomething else?\n\n- [ ] Yes\n- [ ] No\n:::", COORD, w.chat.id, [mine.id]);
    await settled();
    expect(w.q(mine.id).state).toBe("superseded");
    expect(w.entry().passed_up ?? []).toEqual([]);
    expect(w.q(w.asked.id).state).toBe("open");
  });
});

test("taken back on a linked computer that answers too late: both are open once it has, and the next Send goes", async () => {
  // That computer's side: the same store, reached only through what is held for it.
  const held = new Map<string, OutboxEntry>();
  let reading: InboxThread | null = null;
  const w = setup({
    machine: "ibx_mini",
    linked: () => reading,
    held: (key) => held.get(key) ?? null,
    hold: async (_machine, route, body) => {
      const key = body.idempotency_key as string;
      const [, id, what] = route.split("/") as [string, string, string];
      const answer = what === "take-back" ? { message: w.store.takeBack(id) } : w.store.sendReply(id, body as never);
      held.set(key, { key, state: "delivered", left: true, answer } as unknown as OutboxEntry);
      // It is done there, and the press has stopped waiting for its answer.
      return what === "take-back" ? ({ key, state: "sending", left: true, answer: null } as unknown as OutboxEntry) : held.get(key)!;
    },
  });
  const read = async () => {
    reading = structuredClone(w.store.windowThread(w.asked.thread_id)!);
    w.standIn.changed();
    await settled();
  };
  await read();
  const mine = w.ask(w.plain());
  const x = w.q(mine.id);
  const { reply } = w.store.sendReply(mine.id, { idempotency_key: "up", words: "", questions: [{ key: x.key, revision: x.revision, answer: { v: 1, key: x.key, kind: x.kind, prompt: x.prompt, selected: ["Always up"] } as never }] });
  await settled();
  expect(w.q(w.asked.id).state).toBe("sent");
  await expect(w.standIn.beforeTakeBack(w.store.message(reply.id)!)).rejects.toThrow("did not answer");
  // Nothing read of that computer between the answer and its take-back.
  await read();
  expect([w.q(mine.id).state, w.q(w.asked.id).state]).toEqual(["picked", "picked"]);
  await w.answer(mine.id, { selected: ["To the nearest even cent"] });
  expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half even"] } });
  expect(w.lines).toEqual([]);
});

for (const seen of ["read before the undo", "read only after it", "sent straight from the skip, read only after it", "given before the Skip, read only after it", "given before the Skip, its choice read and its Send not"])
  test(`an agent on a linked computer, its answer ${seen}: undoing the card's Skip never opens it`, async () => {
    const held = new Map<string, OutboxEntry>();
    let reading: InboxThread | null = null;
    const w = setup({
      machine: "ibx_mini",
      linked: () => reading,
      held: (key) => held.get(key) ?? null,
      hold: async (_machine, route, body) => {
        const key = body.idempotency_key as string;
        const entry = { key, state: "delivered", left: true, answer: {} };
        try {
          w.store.savePicks(route.split("/")[1]!, body.questions as never, { skipNow: body.skip_now === true, unsentOnly: body.unsent_only === true });
        } catch {
          entry.state = "refused";
        }
        held.set(key, entry as unknown as OutboxEntry);
        return held.get(key)!;
      },
    });
    const read = async () => {
      reading = structuredClone(w.store.windowThread(w.asked.thread_id)!);
      w.standIn.changed();
      await settled();
    };
    const pick = async (message: string, answer: object | null, skipNow = false) => {
      const x = w.q(message);
      w.store.savePicks(message, [{ key: x.key, revision: x.revision, answer: answer && ({ v: 1, key: x.key, kind: x.kind, prompt: x.prompt, ...answer } as never) }], { skipNow });
      await settled();
    };
    await read();
    const mine = w.ask(w.plain());
    if (seen.startsWith("given before")) {
      if (seen.endsWith("its Send not")) {
        await pick(w.asked.id, { selected: ["Half up"] });
        await read();
        w.store.sendReply(w.asked.id, { idempotency_key: "there", words: "", questions: [{ key: w.q(w.asked.id).key, revision: w.q(w.asked.id).revision }] });
        await settled();
      } else await w.answer(w.asked.id, { selected: ["Half up"] });
      await pick(mine.id, { selected: [], skipped: true }, true);
      expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
      await read();
      await pick(mine.id, null);
      await read();
      expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
      expect(w.q(mine.id)).toMatchObject({ state: "sent", answer: { selected: ["Always up"] }, stand_in: { settled: { state: "answered" } } });
      return;
    }
    await pick(mine.id, { selected: [], skipped: true }, true);
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { skipped: true } });
    await read();
    if (!seen.startsWith("sent")) await pick(w.asked.id, null);
    await w.answer(w.asked.id, { selected: ["Half up"] });
    if (seen === "read before the undo") await read();
    await pick(mine.id, null);
    await read();
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
    expect(w.q(mine.id)).toMatchObject({ state: "sent", answer: { selected: ["Always up"] }, stand_in: { settled: { state: "answered" } } });
    expect([...held.values()].map((one) => one.state)).toEqual(seen === "read before the undo" ? ["delivered"] : ["delivered", "refused"]);
  });

test("asked again in better words, the new question stands for the worker's and the old one lets go", async () => {
  const w = setup();
  const first = w.ask(w.plain());
  const body = w.plain().replace("When a refund", "Once more: when a refund").replace("For: msg_", `Replaces: ${w.id(first.id)}\nFor: msg_`);
  const second = w.ask(body);
  await settled();
  expect(w.q(first.id).state).toBe("superseded");
  expect(w.entry().passed_up).toMatchObject([{ id: w.id(w.asked.id), as: w.id(second.id) }]);
  await w.answer(second.id, { selected: ["Always up"] });
  expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
});

describe("the worker's question closes unanswered: the coordinator's closes with it, says who and why, and the coordinator is told once", () => {
  const LONG = `${"Picked from the bill. ".repeat(10)}`;
  const cases = [
    { name: "taken back with a reason", reason: "  Picked a region\n from the bill.  ", kept: "Picked a region from the bill.", replace: false, words: "took back its question" },
    { name: "taken back without one", reason: null, kept: undefined, replace: false, words: "took back its question" },
    { name: "replaced with a reason", reason: "Asked in better words.", kept: "Asked in better words.", replace: true, words: "replaced its question" },
    { name: "taken back with a reason over the cap", reason: LONG, kept: `${LONG.slice(0, 159).trimEnd()}…`, replace: false, words: "took back its question" },
    { name: "its thread archived", reason: null, kept: undefined, replace: null, words: "its thread was archived with" },
  ] as const;
  for (const linked of [false, true]) {
    for (const one of cases) {
      test(`${one.name}${linked ? ", its thread on a linked computer" : ""}`, async () => {
        let reading: InboxThread | null = null;
        const sent: string[] = [];
        const w = setup(linked ? { machine: "ibx_mini", linked: () => reading, held: () => null, hold: (_m, route) => (sent.push(route), null) } : undefined);
        const read = async () => {
          reading = structuredClone(w.store.windowThread(w.asked.thread_id)!);
          w.standIn.changed();
          await settled();
        };
        if (linked) await read();
        const mine = w.ask(w.plain());
        const worker = w.id(w.asked.id);
        if (one.replace === null) w.store.resolveThread(w.asked.id, true, "person");
        else w.store.sendMessage({ project_id: w.store.message(w.asked.id)!.project_id, author: WORKER, reply_to: w.asked.id, body: one.replace ? "A better one.\n\n:::question\nRound at all?\n\n- [ ] Yes\n- [ ] No\n:::" : "Not needed now.", supersedes: [worker], ...(one.reason ? { reason: one.reason } : {}) });
        await settled();
        if (linked) await read();
        const by = one.replace === null ? undefined : "Codex";
        expect(w.q(w.asked.id).superseded_by?.reason).toBe(one.kept);
        expect(w.q(mine.id)).toMatchObject({ state: "closed", stand_in: { settled: { state: one.replace === null ? "closed" : "replaced" } } });
        expect(w.q(mine.id).stand_in!.settled!.reason).toBe(one.kept);
        expect(w.q(mine.id).stand_in!.settled!.closed_by).toBe(by);
        const told = w.told();
        expect(told).toHaveLength(1);
        expect(told[0]!.detail).toStartWith(one.words);
        expect(told[0]!.detail).toEndWith(`your question ${w.id(mine.id)} closed with it`);
        expect(told[0]!.said).toBe(one.kept);
        // Looked at again, and after a restart: told once, nothing sent, nobody woken.
        w.standIn.changed();
        if (linked) await read();
        w.again();
        await settled();
        expect(w.told()).toHaveLength(1);
        expect(sent).toEqual([]);
        expect(w.repliesTo(w.asked.id)).toEqual([]);
        expect(w.store.pendingReplies("ses_coord")).toEqual([]);
      });
    }
  }

  test("the exact words of each notice", () => {
    expect(standInClosedWords("taken back", "Round half up?", "msg_C/q-1")).toBe('took back its question "Round half up?" unanswered; your question msg_C/q-1 closed with it');
    expect(standInClosedWords("replaced", "Round half up?", "msg_C/q-1")).toBe('replaced its question "Round half up?" with a new one; your question msg_C/q-1 closed with it');
    expect(standInClosedWords("archived", "Round half up?", "msg_C/q-1")).toBe('its thread was archived with "Round half up?" unanswered; your question msg_C/q-1 closed with it');
    expect(standInClosedWords("gone", "Round half up?", "msg_C/q-1")).toBe('"Round half up?" is gone from its thread; your question msg_C/q-1 closed with it');
  });

  test("a linked computer too old to know the reason: the card still closes, by whom, without why", async () => {
    let reading: InboxThread | null = null;
    const w = setup({ machine: "ibx_mini", linked: () => reading, held: () => null, hold: () => null });
    const read = async () => {
      const thread = structuredClone(w.store.windowThread(w.asked.thread_id)!);
      for (const m of thread.messages) for (const q of m.questions ?? []) if (q.superseded_by) delete q.superseded_by.reason;
      reading = thread;
      w.standIn.changed();
      await settled();
    };
    await read();
    const mine = w.ask(w.plain());
    w.store.sendMessage({ project_id: w.store.message(w.asked.id)!.project_id, author: WORKER, reply_to: w.asked.id, body: "Not needed now.", supersedes: [w.id(w.asked.id)], reason: "Picked from the bill." });
    await read();
    expect(w.q(mine.id)).toMatchObject({ state: "closed", stand_in: { settled: { state: "replaced", closed_by: "Codex" } } });
    expect(w.q(mine.id).stand_in!.settled!.reason).toBeUndefined();
    expect(w.told().map((item) => item.said)).toEqual([undefined]);
  });

  test("the person's Mark read there closes it as before, and tells the coordinator nothing", async () => {
    const w = setup();
    const mine = w.ask(w.plain());
    w.store.markRead(w.asked.thread_id, true);
    await settled();
    expect(w.q(w.asked.id).set_aside_at).toBeTruthy();
    expect(w.q(mine.id).state).toBe("closed");
    expect(w.told()).toEqual([]);
    expect(w.q(mine.id).stand_in?.settled?.closed_by).toBeUndefined();
  });
});

describe("a link that cannot hold refuses the send", () => {
  const refusal = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as Error).message;
    }
    return null;
  };
  test("an unknown question, a closed one, a choice that is not there, one asked twice, and a sender that coordinates nothing", async () => {
    const w = setup();
    const body = (id: string, extra = "") => `:::question\nWhich way?\n\nFor: ${id}\n\n- [ ] Up\n${extra}- [ ] Even\n:::`;
    const id = w.id(w.asked.id);
    expect(refusal(() => w.ask(body("msg_nope/q-00000000")))).toContain("no such question");
    expect(refusal(() => w.ask(body(id, "  For: Half down\n")))).toContain("Its choices: Half up, Half even");
    expect(refusal(() => w.ask(`${body(id)}\n\n${body(id).replace("Which way", "Which other way")}`))).toContain("two of your questions");
    expect(refusal(() => w.standIn.check({ body: body(id), session: "ses_w", thread_id: w.asked.thread_id }))).toContain("a question a coordinator asks in its own chat");
    const mine = w.ask(w.plain());
    expect(refusal(() => w.ask(body(id)))).toContain(`Replaces: ${w.id(mine.id)}`);
    await w.answer(w.asked.id, { selected: ["Half up"] });
    expect(refusal(() => w.ask(body(id)))).toContain("not waiting for an answer");
  });

  test("one already sent without its line is linked by --as, and answers the same", async () => {
    const w = setup();
    const mine = w.ask(":::question\nWhich way?\n\n- [ ] Half up\n- [ ] Leave it\n:::");
    const made = w.standIn.linkSent(w.coordinators.get(w.c.id)!, w.id(w.asked.id), w.id(mine.id), null);
    expect(made.as_text).toEqual(["Leave it"]);
    // One stands for one: a second agent's question never takes the answer meant for the first.
    const other = w.send("Another.\n\n:::question\nKeep old invoices?\n\n- [ ] Keep\n- [ ] Drop\n:::", WORKER, w.asked.id);
    expect(refusal(() => w.standIn.linkSent(w.coordinators.get(w.c.id)!, w.id(other.id), w.id(mine.id), null))).toContain("already stands for");
    await w.answer(mine.id, { selected: ["Half up"] });
    expect(w.q(w.asked.id)).toMatchObject({ state: "sent", answer: { selected: ["Half up"] } });
  });
});

describe("a question sent without its link", () => {
  test("reminds only the coordinator asking a new question without its worker thread", () => {
    const w = setup();
    expect(w.standIn.threadContextHint(w.ask(SINGLE))).toBeTruthy();
    expect(w.standIn.threadContextHint(w.asked)).toBeNull();
    expect(w.standIn.threadContextHint(w.ask("I have the numbers."))).toBeNull();
    expect(w.standIn.threadContextHint(w.ask(`[Refunds](#thread=${w.asked.thread_id})\n\n${SINGLE}`))).toBeNull();
    expect(w.standIn.threadContextHint(w.ask(w.plain()))).toBeNull();
  });
  test("names the agents' questions that wait, the one that reads alike first; nothing once they are linked or answered", async () => {
    const w = setup();
    const other = w.send("Another.\n\n:::question\nShould the export keep old invoices?\n\n- [ ] Keep\n- [ ] Drop\n:::", WORKER, w.asked.id);
    const mine = w.ask(":::question\nWhen we round refunds: half up, or half even?\n\n- [ ] Half up\n- [ ] Half even\n:::");
    expect(w.standIn.forgotten(mine)).toEqual([
      { question: w.id(w.asked.id), prompt: "Round half up or half even?", yours: w.id(mine.id), alike: true },
      { question: w.id(other.id), prompt: "Should the export keep old invoices?", yours: w.id(mine.id) },
    ]);
    // Passed up as it is, the other is on the person's list already; the one that reads alike would be asked twice.
    for (const id of [w.id(w.asked.id), w.id(other.id)]) w.coordinators.passUp(w.c.id, w.asked.thread_id, [{ id, kind: "question", prompt: "x", why: null, from_message_id: null }], new Date());
    expect(w.standIn.forgotten(mine).map((one) => one.question)).toEqual([w.id(w.asked.id)]);
    w.standIn.linkSent(w.coordinators.get(w.c.id)!, w.id(w.asked.id), w.id(mine.id), null);
    expect(w.standIn.forgotten(mine)).toEqual([]);
  });

  test("a message with no question, and a question anyone else sends, name nothing", () => {
    const w = setup();
    expect(w.standIn.forgotten(w.ask("Two agents are at work."))).toEqual([]);
    expect(w.standIn.forgotten(w.asked)).toEqual([]);
  });
});

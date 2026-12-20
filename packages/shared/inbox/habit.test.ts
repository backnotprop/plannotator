/**
 * The person keeps answering the same kind of question the same way (habit.ts). What regresses: the wake pointing at a
 * habit that is not one (the other answer, a note, a skip, a question still in the draft, one thread asking twice, an
 * old answer, an unrelated question), or staying silent on a real one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_HABIT_DAYS, inboxHabitParagraph, inboxHabits } from "./habit";
import { InboxStore } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Say = { pick?: string; note?: string; skipped?: boolean; unsent?: boolean; thread?: string };

function world() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-habit-")));
  dirs.push(dir);
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const store = InboxStore.open(dir, { now: () => new Date((clock += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: join(dir, "harbor") });
  let n = 0;
  const ask = (prompt: string, say: Say = {}) => {
    n += 1;
    const body = `:::question\n${prompt}\n\n- [ ] Yes, merge it\n- [ ] Wait\n\nRecommended: Yes, merge it\n:::`;
    const sent = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: `ses-${n}`, name: null }, body, thread: say.thread ?? `t${n}`, idempotency_key: `k${n}` }).message;
    const q = store.questionsOf(sent.id)[0]!;
    const answer = { v: 1 as const, key: q.key, kind: "single" as const, prompt, selected: say.skipped ? [] : [say.pick ?? "Yes, merge it"], ...(say.note ? { note: say.note } : {}), ...(say.skipped ? { skipped: true as const } : {}) };
    store.savePicks(sent.id, [{ key: q.key, revision: q.revision, answer }]);
    if (!say.unsent) store.sendReply(sent.id, { questions: [{ key: q.key, revision: store.questionsOf(sent.id)[0]!.revision }], idempotency_key: `r${n}` });
    return store.questionRecord(`${sent.id}/${q.key}`)!;
  };
  // What the person is asked about besides: without it every word is in every question.
  for (const other of ["Which colour should the sidebar be?", "Where does a pinned card open?", "How long are old drafts kept?"]) ask(other, { pick: "Wait" });
  const habits = (now: ReturnType<typeof ask>, later = 0) => inboxHabits([now], store.allQuestionRecords(), (q) => store.message(q.message_id)?.thread_id ?? null, clock + later);
  return { ask, habits };
}

describe("inboxHabits", () => {
  test("the third time a kind of question is answered as recommended, in other threads, names the earlier ones", () => {
    const w = world();
    w.ask("Good to merge the picker once its review is clean?");
    expect(w.habits(w.ask("Good to merge the footer once its review is clean?"))).toEqual([]);
    const now = w.ask("Good to merge the search once its review is clean?");
    const found = w.habits(now);
    expect(found).toHaveLength(1);
    expect(found[0]!.earlier.map((q) => q.prompt).sort()).toEqual(["Good to merge the footer once its review is clean?", "Good to merge the picker once its review is clean?"]);
    const text = inboxHabitParagraph(found, "msg_reply");
    expect(text).toContain('reply_to: "msg_reply"');
    expect(text).toContain("Good to merge the picker once its review is clean?");
  });

  const others: [string, Say][] = [
    ["another choice", { pick: "Wait" }],
    ["a note beside the pick", { note: "only this one" }],
    ["a skip", { skipped: true }],
    ["an answer not sent yet", { unsent: true }],
  ];
  for (const [name, say] of others) {
    test(`${name}, now or before, is not the same answer`, () => {
      const before = world();
      before.ask("Good to merge the picker once its review is clean?", say);
      before.ask("Good to merge the footer once its review is clean?", say);
      expect(before.habits(before.ask("Good to merge the search once its review is clean?"))).toEqual([]);
      const now = world();
      now.ask("Good to merge the picker once its review is clean?");
      now.ask("Good to merge the footer once its review is clean?");
      expect(now.habits(now.ask("Good to merge the search once its review is clean?", say))).toEqual([]);
    });
  }

  test("one thread asking again and again, an unrelated question and answers from long ago are no habit", () => {
    const one = world();
    one.ask("Good to merge the picker once its review is clean?", { thread: "same" });
    one.ask("Good to merge the footer once its review is clean?", { thread: "same" });
    expect(one.habits(one.ask("Good to merge the search once its review is clean?", { thread: "same" }))).toEqual([]);
    const w = world();
    w.ask("Good to merge the picker once its review is clean?");
    w.ask("Good to merge the footer once its review is clean?");
    expect(w.habits(w.ask("Should deleted customers be kept in the archive?"))).toEqual([]);
    expect(w.habits(w.ask("Good to merge the search once its review is clean?"), (INBOX_HABIT_DAYS + 1) * 86_400_000)).toEqual([]);
  });
});

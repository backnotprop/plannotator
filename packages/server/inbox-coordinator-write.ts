/**
 * One coordinator writes to another, on this computer or a linked one (`plannotator inbox coordinator write`;
 * docs/agent-guides/inbox-coordinator.md, "Writing to another coordinator"). The person, 2026-12-15: "coordinators
 * should be able to chat with each other".
 *
 * - `news` takes no answer and waits for the other's next batch. `question` takes exactly one `answer`, and an answer
 *   takes none, so two coordinators cannot go round in circles.
 * - It is an event in the other's own inbox (`coordinator`, coordinator-items.ts), whatever agent runs it: no thread,
 *   no turn of its own, nothing that rings. Both sides' Recent activity say it, which is where the person reads along.
 * - The words are another agent's. Every line that shows them says so; they are never the person's approval.
 */
import { randomUUID } from "node:crypto";
import { COORDINATOR_ID_RE, isLiveCoordinator } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_ITEM_WORDS_MAX, COORDINATOR_LETTERS, itemNumber, type CoordinatorLetter } from "@plannotator/shared/inbox/coordinator-items";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { shellQuoted } from "@plannotator/shared/inbox/thread-agents";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";
import { namedCoordinator, type NamedCoordinator } from "./inbox-coordinator-named";
import type { InboxCoordinatorStore } from "./inbox-coordinators";

const LETTER_ID = /^let_[0-9a-f]{32}(_answer)?$/;
const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

/** What the command gives: `to` with `kind` news or question, or `item`, the question it answers. */
export interface CoordinatorWriteAsk {
  session: string;
  to?: string;
  item?: string;
  kind?: string;
  text?: string;
}
/** What reaches the other's Inbox, in fields every build that has `command` knows: an older one refuses the verb, not a field. */
interface Letter {
  id: string;
  kind: CoordinatorLetter;
  /** The coordinator that wrote it, and the name the other shows. */
  from: string;
  name: string;
  text: string;
}

export interface CoordinatorWriteDeps {
  coordinators: Pick<InboxCoordinatorStore, "list" | "get" | "log">;
  items: CoordinatorItemStore;
  nameOf: (c: InboxCoordinator) => string | null;
  /** Its chat's agent runs now, so it hears of this by itself. */
  running: (c: InboxCoordinator) => boolean;
  far?: {
    list: () => Promise<{ machine: { id: string; name: string }; coordinators: InboxCoordinator[] }[]>;
    ask: (machine: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  /** Something came into a coordinator's inbox: the watch looks. */
  changed: (coordinatorId: string) => void;
  now: () => number;
}

const SENT: Record<CoordinatorLetter, string> = { news: "Told", question: "Asked", answer: "Answered" };
const CAME: Record<CoordinatorLetter, string> = { news: "wrote", question: "asked", answer: "answered" };

export function createCoordinatorWrite(deps: CoordinatorWriteDeps) {
  /** Puts it into this computer's coordinator's inbox, once however often it arrives. */
  const put = (c: InboxCoordinator, letter: Letter): { running: boolean } => {
    if (!isLiveCoordinator(c)) throw new InboxError("coordinator_ended", "That coordinator has ended. Nothing was sent.");
    if (!deps.items.has(c.id, letter.id, "coordinator", letter.from)) {
      deps.items.add(c.id, [{ kind: "coordinator", letter: letter.kind, at: deps.now(), thread: letter.id, key: letter.from, name: letter.name, project: null, agent: null, detail: letter.text, words: letter.text }]);
      deps.coordinators.log(c.id, { kind: "note", thread_id: null, text: `${letter.name} (coordinator) ${CAME[letter.kind]}: ${letter.text}` }, new Date(deps.now()));
      deps.changed(c.id);
    }
    if (!deps.items.saved(c.id)) throw new InboxError("not_saved", "It could not be saved in that coordinator's inbox. Try again.");
    return { running: deps.running(c) };
  };

  return {
    /** A coordinator on this computer writes. */
    async send(ask: CoordinatorWriteAsk, me: InboxCoordinator): Promise<{ text: string; json: Record<string, unknown> }> {
      const text = ask.text?.trim() ?? "";
      if (!text) throw bad("text", "what you want to say.");
      if (text.length > COORDINATOR_ITEM_WORDS_MAX) throw bad("text", `at most ${COORDINATOR_ITEM_WORDS_MAX} characters. Put the rest in a file and name it.`);
      if ((ask.to === undefined) === (ask.item === undefined)) throw bad("to", "the other coordinator's name or id, or with --answer the id of its question.");
      if (ask.kind !== undefined && (ask.item !== undefined || (ask.kind !== "news" && ask.kind !== "question"))) throw bad("kind", '"news" or "question".');

      let answers: { n: number; thread: string; from: string } | null = null;
      if (ask.item !== undefined) {
        const n = itemNumber(ask.item);
        const item = n === null ? undefined : deps.items.find(me.id, { ns: [n] })[0];
        if (!item) throw new InboxError("item_not_found", `${ask.item} is not in your inbox. What other coordinators wrote: plannotator inbox coordinator inbox --kind coordinator.`);
        if (item.kind !== "coordinator" || item.letter !== "question") throw bad("item", `${ask.item} is not another coordinator's question, so it takes no answer.`);
        if (item.state === "handled") throw new InboxError("question_not_open", `${ask.item} is answered or marked handled already. A question takes one answer.`);
        answers = { n: item.n, thread: item.thread, from: item.key };
      }

      const own = deps.coordinators.list();
      const here: NamedCoordinator[] = own.filter(isLiveCoordinator).map((c) => ({ id: c.id, name: deps.nameOf(c) }));
      const far = ((await deps.far?.list()) ?? []).flatMap(({ machine, coordinators }) => coordinators.filter(isLiveCoordinator).map((c): NamedCoordinator => ({ id: c.id, name: c.name, machine })));
      // Itself is left out, so a name both have means the other one.
      const others = [...here, ...far.filter((one) => !own.some((c) => c.id === one.id))].filter((one) => one.id !== me.id);
      const to = namedCoordinator(answers?.from ?? ask.to!, others);

      const kind: CoordinatorLetter = answers ? "answer" : ask.kind === "question" ? "question" : "news";
      const letter: Letter = { id: answers ? `${answers.thread}_answer` : `let_${randomUUID().replaceAll("-", "")}`, kind, from: me.id, name: deps.nameOf(me) ?? "Coordinator", text };
      let got: { running?: unknown };
      if (to.machine) {
        try {
          const said = await deps.far!.ask(to.machine.id, { op: "command", acts: true, by: { session: ask.session, name: letter.name }, ask: { verb: "write", of: to.id, item: letter.id, kind, from: me.id, text } });
          got = (said.json as { running?: unknown } | undefined) ?? {};
        } catch (error) {
          // The line's own words are about a thread. An answer that arrived twice is one answer.
          if (error instanceof InboxError && error.code === "machine_offline") throw new InboxError("machine_offline", `${to.machine.name} did not answer, so ${shellQuoted(to.name ?? "Coordinator")} may not have it. ${kind === "answer" ? "Try again later: it is never given twice." : "It is not sent later by itself: try again once that computer is back."}`);
          throw error;
        }
      } else got = put(deps.coordinators.get(to.id)!, letter);

      const whom = `${shellQuoted(to.name ?? "Coordinator")}${to.machine ? ` on ${to.machine.name}` : ""}`;
      if (answers) deps.items.mark(me.id, [answers.n], "handled", deps.now());
      deps.coordinators.log(me.id, { kind: "note", thread_id: null, text: `${SENT[kind]} ${whom} (coordinator): ${text}` }, new Date(deps.now()));
      const next = kind === "question" ? " Its one answer comes to your inbox and wakes you. Go on meanwhile." : kind === "news" ? " It reads this with its next batch. No answer comes." : " That closes it: no answer comes back.";
      return { text: `${SENT[kind]} ${whom}.${next}${got.running === false ? " Its agent is not running now: it reads this once the person starts it again." : ""}`, json: { to: to.id, name: to.name, computer: to.machine?.name ?? null, kind, running: got.running !== false } };
    },

    /** A linked computer's coordinator writes to one here. `by`: what its own Inbox calls it, with that computer's name. */
    take(ask: { of?: string; item?: string; kind?: string; from?: string; text?: string }, by: string): { text: string; json: Record<string, unknown> } {
      const c = ask.of ? deps.coordinators.get(ask.of) : null;
      if (!c) throw new InboxError("coordinator_not_found", "That coordinator is not on this computer.");
      const kind = COORDINATOR_LETTERS.find((one) => one === ask.kind);
      if (!kind || !ask.item || !LETTER_ID.test(ask.item) || ask.item.endsWith("_answer") !== (kind === "answer")) throw bad("item", "a letter's id and kind.");
      if (!ask.from || !COORDINATOR_ID_RE.test(ask.from)) throw bad("from", "a coordinator's id.");
      if (!ask.text?.trim() || ask.text.length > COORDINATOR_ITEM_WORDS_MAX) throw bad("text", "its words.");
      return { text: "", json: put(c, { id: ask.item, kind, from: ask.from, name: by, text: ask.text }) };
    },
  };
}

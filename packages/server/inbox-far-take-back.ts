/**
 * Take back a reply here that went to an agent on another linked computer: that computer says yes first. It alone
 * knows whether the agent has the reply, so one taken back here before it answered could be delivered there as well.
 * What it is asked to give up is kept in `far-taking-back.json` first: this Inbox may end before the answer, and the
 * next start then finishes it (`atStart`), or the reply would be with nobody.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { writeWhole } from "@plannotator/shared/inbox/spaces/files";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_WAKE_ROUTE } from "./inbox-far-tags";
import type { OutboxEntry } from "./inbox-outbox";

/** A computer with it answers `ask`, counts its connections' claims, and gives the reply back to its agent (`restores`). */
export const TAKE_BACK_ASKS_MARK = "take-back-asks";
const ANSWER_WAIT_MS = 6_000;

export interface FarTakeBackDeps {
  store: Pick<InboxStore, "dir" | "farSessions" | "isFor" | "isOwner" | "message" | "takeBackable">;
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  marks: (machine: string) => readonly string[];
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  waitMs?: number;
}

/** The wake of `reply` for `session`, given up or asked for; `n`: its question's and its way back's number. `older`: that computer can't hand it out again. */
interface TakingBack {
  reply: string;
  session: string;
  n: number;
  asked: boolean;
  older: boolean;
}

const neverLanded = (entry: OutboxEntry) => entry.state === "cancelled" || entry.state === "refused" || (entry.state === "queued" && !entry.left);

export function createFarTakeBack(deps: FarTakeBackDeps) {
  const { store } = deps;
  const waitMs = deps.waitMs ?? ANSWER_WAIT_MS;
  const running = new Map<string, Promise<() => void>>();
  const file = join(store.dir, "far-taking-back.json");
  let taking: TakingBack[] = [];
  const keep = (next: TakingBack[]) => {
    writeWhole(file, JSON.stringify(next));
    taking = next;
  };
  try {
    taking = (JSON.parse(readFileSync(file, "utf8")) as (Partial<TakingBack> | null)[]).filter(
      (one): one is TakingBack => typeof one?.reply === "string" && typeof one.session === "string" && Number.isSafeInteger(one.n) && typeof one.asked === "boolean" && typeof one.older === "boolean",
    );
  } catch {
    // None kept, or not readable.
  }

  const wakeKeyOf = (one: Pick<TakingBack, "reply" | "session">) => `far-wake:${one.reply}:${one.session}`;
  const askKeyOf = (one: TakingBack) => `${wakeKeyOf(one)}:ask:${one.n}`;
  const nowOf = (message: InboxMessage, session: string) => (store.isOwner(message, session) ? message.deliver_now_at : message.tags?.find((t) => t.session === session)?.deliver_now_at) ?? null;
  const write = (message: InboxMessage, session: string, key: string, body: Record<string, unknown>, wait: number, own: { follows?: string; send_by?: string }) => {
    const member = store.farSessions(message.thread_id).get(session);
    return member ? deps.hold(member.machine, FAR_WAKE_ROUTE, { idempotency_key: key, reply_id: message.id, thread_id: message.thread_id, session, host: member.host, ...body }, message.thread_id, wait, own) : null;
  };

  /** Its agent gets it again; false: not now, so the next start tries. */
  const handedAgain = (message: InboxMessage, one: TakingBack): boolean => {
    const machine = store.farSessions(message.thread_id).get(one.session)?.machine;
    if (!machine || deps.online(machine) === null) return true;
    try {
      const body = { replaces: true, restores: true, written_at: message.created_at, command: deps.commandFor(message, one.session, !!nowOf(message, one.session)) };
      return write(message, one.session, `${wakeKeyOf(one)}:back:${one.n}`, body, 0, one.asked ? { follows: askKeyOf(one) } : {}) !== null;
    } catch (error) {
      process.stderr.write(`Inbox: ${message.id} is not handed to its agent again yet: ${error instanceof Error ? error.message : String(error)}\n`);
      return false;
    }
  };

  /** Taken back here, or not and then its agents get it again: either way nothing is under way any more. */
  const settle = (reply: string) => {
    const mine = taking.filter((one) => one.reply === reply);
    if (mine.length === 0) return;
    const message = store.message(reply);
    const left = !message || message.taken_back_at ? [] : mine.filter((one) => !handedAgain(message, one));
    try {
      keep([...taking.filter((one) => one.reply !== reply), ...left]);
    } catch (error) {
      // Finished again at the next start: under the same keys, so its agents get it once.
      process.stderr.write(`Inbox: a finished take-back stays in ${file}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };

  const ask = async (message: InboxMessage): Promise<void> => {
    // Refused here anyway, in its own words.
    if (message.taken_back_at || !store.takeBackable(message.id)) return;
    const asks = (machine: string) => deps.marks(machine).includes(TAKE_BACK_ASKS_MARK);
    const members = [...store.farSessions(message.thread_id)].filter(([session]) => store.isFor(message, session)).sort(([, a], [, b]) => Number(asks(b.machine)) - Number(asks(a.machine)));
    let olderAgreed = false;
    for (const [session, { machine, host }] of members) {
      const wakeKey = wakeKeyOf({ reply: message.id, session });
      const sentKeys = [wakeKey];
      let n = 1;
      for (; deps.held(`${wakeKey}:ask:${n}`) || deps.held(`${wakeKey}:back:${n}`); n++) sentKeys.push(`${wakeKey}:back:${n}`);
      const now = nowOf(message, session);
      if (now) sentKeys.push(`${wakeKey}:now:${now}`);
      const sent = sentKeys.flatMap((key) => deps.held(key) ?? []);
      // Unlinked since: nobody there is asked, and nothing there is told.
      if (sent.length === 0 || deps.online(machine) === null) continue;
      const one: TakingBack = { reply: message.id, session, n, asked: false, older: false };
      if (sent.every(neverLanded)) {
        const waiting = sent.filter((entry) => entry.state === "queued");
        if (waiting.length > 0) keep([...taking, one]);
        if (waiting.filter((entry) => deps.cancel(entry.key)?.state === "cancelled").length === waiting.length) continue;
      }
      const away = () => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`);
      if (!deps.online(machine)) throw away();
      // What an older computer gave up it cannot hand its agent again: asked last, once nothing else refuses.
      const older = !asks(machine);
      if (older && !store.takeBackable(message.id)) return;
      const question: TakingBack = { ...one, asked: true, older };
      keep([...taking.filter((t) => t.reply !== message.id || t.session !== session), question]);
      const entry = await write(message, session, askKeyOf(question), { withdrawn: true, ask: true }, waitMs, { send_by: new Date(Date.now() + waitMs).toISOString() });
      if (!entry) continue;
      const answer = entry.state === "delivered" ? (entry.answer as { had?: unknown; by?: unknown } | null) : null;
      if (answer?.had === true) {
        if (older && olderAgreed) continue;
        // It gave nothing up.
        if (!older) keep(taking.filter((t) => t !== question));
        throw new InboxError("agent_has_it", "The agent already has this message.", { by: answer.by === "handing" ? "handing" : "handed", session, host });
      }
      if (older && (answer || entry.left)) olderAgreed = true;
      else if (!answer) throw away();
    }
  };

  const run = async (message: InboxMessage): Promise<() => void> => {
    try {
      await ask(message);
    } catch (error) {
      settle(message.id);
      throw error;
    }
    return () => settle(message.id);
  };

  /**
   * Before `message` is taken back here: every linked computer it went to gives it up, or this throws. Call what it
   * answers once the take-back is written or refused here: refused, the reply goes to its agents again.
   */
  const before = async (message: InboxMessage): Promise<() => void> => {
    // One at a time: a second press's yes could be undone by the first one's.
    while (running.has(message.id)) {
      await running.get(message.id)!.catch(() => {});
      await Bun.sleep(0);
    }
    const one = run(store.message(message.id) ?? message);
    running.set(message.id, one);
    try {
      return await one;
    } finally {
      running.delete(message.id);
    }
  };

  /**
   * A take-back this Inbox ended in the middle of: its agents get the reply again. One an older computer gave up, or may
   * have, goes back to the person (`takeBack`).
   */
  const atStart = async (takeBack: (message: InboxMessage) => Promise<unknown>): Promise<void> => {
    for (const reply of new Set(taking.map((one) => one.reply))) {
      const message = store.message(reply);
      const gone = taking.some((one) => {
        const asked = one.reply === reply && one.older ? deps.held(askKeyOf(one)) : null;
        return !!asked?.left && (asked.answer as { had?: unknown } | null)?.had !== true;
      });
      try {
        if (message && gone && !message.taken_back_at && store.takeBackable(reply)) await takeBack(message);
      } catch (error) {
        process.stderr.write(`Inbox: ${reply} was not taken back at the start: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      settle(reply);
    }
  };

  return { before, atStart };
}
